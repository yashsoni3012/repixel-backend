import mongoose from 'mongoose';
import env from '../config/env.js';
import Image from '../models/Image.js';
import ProcessingJob from '../models/ProcessingJob.js';
import Subscription from '../models/Subscription.js';
import AIModel from '../models/AIModel.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import { IMAGE_STATUS, JOB_STATUS } from '../constants/jobStatus.js';
import { IMAGE_TOOLS, IMAGE_TOOL_LIST, isRemovedTool } from '../constants/imageTools.js';
import { withTransaction } from '../config/db.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';
import {
  assertAIServiceAvailable,
  ensureDefaultAIModels,
  getModelForTool,
  resolveToolNameFromDB,
} from '../services/aiService.js';
import {
  buildInsufficientCreditsError,
  getToolCreditCost,
  getUserCreditSummary,
  refundReservedCredits,
  reserveCredits,
} from '../services/creditService.js';
import * as imageService from '../services/imageService.js';
import {
  assertQueueCapacity,
  cancelQueuedBullJob,
  enqueueProcessingJob,
  executeProcessingJob,
} from '../jobs/processingQueue.js';
import {
  generateOptimizedImageUrl,
  generateSignedImageUrl,
} from '../services/storageService.js';

function parseToolSettings(body = {}) {
  let base = {};
  if (typeof body.settings === 'string') {
    try {
      const parsed = JSON.parse(body.settings);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        base = parsed;
      }
    } catch {
      throw ApiError.badRequest('Invalid JSON in settings field');
    }
  } else if (body.settings && typeof body.settings === 'object' && !Array.isArray(body.settings)) {
    base = { ...body.settings };
  }

  const reservedKeys = new Set(['imageId', 'tool', 'toolName', 'settings', 'image', 'file']);
  for (const [key, value] of Object.entries(body)) {
    if (reservedKeys.has(key) || key.startsWith('$') || key.includes('.')) {
      continue;
    }
    if (value === 'true') base[key] = true;
    else if (value === 'false') base[key] = false;
    else if (typeof value === 'string' && value !== '' && !Number.isNaN(Number(value))) {
      base[key] = Number(value);
    } else if (value !== undefined) {
      base[key] = value;
    }
  }

  if (base.scale === undefined && base.upscaleFactor !== undefined) {
    base.scale = Number(base.upscaleFactor);
  }
  return base;
}

function validateUpscaleSettings(toolName, settings = {}) {
  if (toolName !== IMAGE_TOOLS.IMAGE_UPSCALING) {
    return settings;
  }
  const rawScale = settings.scale ?? settings.upscaleFactor ?? 2;
  const parsedScale = Number(rawScale);
  if (parsedScale !== 2 && parsedScale !== 4) {
    throw ApiError.badRequest('Invalid upscale factor. Supported values are 2 and 4.');
  }
  return {
    ...settings,
    scale: parsedScale,
    upscaleFactor: parsedScale,
  };
}

const COLOR_ENHANCE_MODES = new Set(['natural', 'vibrant', 'auto']);

function validateColorEnhanceSettings(toolName, settings = {}) {
  if (toolName !== IMAGE_TOOLS.COLOR_ENHANCEMENT) {
    return settings;
  }
  const rawMode = settings.mode ?? settings.enhancementMode ?? settings.profile ?? 'auto';
  const mode = String(rawMode).trim().toLowerCase();
  if (!COLOR_ENHANCE_MODES.has(mode)) {
    throw ApiError.badRequest(
      'Invalid enhancement mode. Supported values are: natural, vibrant, auto.'
    );
  }
  return {
    ...settings,
    mode,
    enhancementMode: mode,
  };
}

const RESTORATION_MODES = new Set(['general', 'conservative']);

function validateRestoreSettings(toolName, settings = {}) {
  if (toolName !== IMAGE_TOOLS.OLD_PHOTO_RESTORATION) {
    return settings;
  }
  const rawMode = settings.mode ?? 'general';
  const mode = String(rawMode).trim().toLowerCase();
  if (!RESTORATION_MODES.has(mode)) {
    throw ApiError.badRequest(
      'Invalid restoration mode. Supported values are: general, conservative.'
    );
  }
  let strength = settings.strength ?? 65;
  strength = Number(strength);
  if (!Number.isFinite(strength)) {
    throw ApiError.badRequest('Invalid restoration strength. Expected a number between 10 and 100.');
  }
  if (strength > 0 && strength <= 1) {
    strength = Math.round(strength * 100);
  }
  strength = Math.max(10, Math.min(100, Math.round(strength)));

  return {
    ...settings,
    mode,
    strength,
    scratchRemoval: settings.scratchRemoval !== false,
    fadingCorrection: settings.fadingCorrection !== false,
    mildSharpen: settings.mildSharpen !== false,
    colorize: false,
  };
}

function validateToolSettings(toolName, settings = {}) {
  return validateRestoreSettings(
    toolName,
    validateColorEnhanceSettings(toolName, validateUpscaleSettings(toolName, settings))
  );
}

async function startProcessingJobForUser(
  { userId, imageId, toolName, settings },
  { enqueue = true } = {}
) {
  const originalImage = await Image.findOne({
    _id: imageId,
    status: IMAGE_STATUS.ACTIVE,
  });

  if (!originalImage) {
    throw ApiError.notFound('Original image not found');
  }

  if (String(originalImage.user) !== String(userId)) {
    throw ApiError.forbidden('You do not own this image');
  }

  const modelConfig = await getModelForTool(toolName);
  const validatedSettings = validateToolSettings(toolName, settings);

  const maxAllowedWidth =
    toolName === IMAGE_TOOLS.IMAGE_UPSCALING
      ? Math.min(modelConfig.maxResolution?.width || env.upload.maxUpscaleWidth, env.upload.maxUpscaleWidth)
      : modelConfig.maxResolution?.width || 8000;
  const maxAllowedHeight =
    toolName === IMAGE_TOOLS.IMAGE_UPSCALING
      ? Math.min(modelConfig.maxResolution?.height || env.upload.maxUpscaleHeight, env.upload.maxUpscaleHeight)
      : modelConfig.maxResolution?.height || 8000;

  if (
    originalImage.metadata.width > maxAllowedWidth ||
    originalImage.metadata.height > maxAllowedHeight
  ) {
    throw ApiError.badRequest(
      `Image resolution (${originalImage.metadata.width}x${originalImage.metadata.height}) exceeds limit (${maxAllowedWidth}x${maxAllowedHeight}) for ${modelConfig.name}`
    );
  }

  const activeSub = await Subscription.findOne({
    user: userId,
    status: 'active',
  })
    .populate('plan')
    .lean();

  if (
    activeSub?.plan?.allowedTools?.length > 0 &&
    !activeSub.plan.allowedTools.includes(toolName)
  ) {
    throw ApiError.forbidden(
      `Your current subscription plan does not include the ${toolName} tool`
    );
  }

  const creditCost = await getToolCreditCost(toolName, validatedSettings, modelConfig);

  if (enqueue) {
    await assertQueueCapacity();
  }

  const job = await withTransaction(async (session) => {
    const [createdJob] = await ProcessingJob.create(
      [
        {
          user: userId,
          originalImage: originalImage._id,
          toolName,
          modelName: modelConfig.modelId,
          settings: {
            ...(modelConfig.defaultSettings || {}),
            ...(validatedSettings || {}),
          },
          originalDimensions:
            originalImage.metadata?.width && originalImage.metadata?.height
              ? {
                  width: originalImage.metadata.width,
                  height: originalImage.metadata.height,
                }
              : undefined,
          upscaleFactor:
            toolName === IMAGE_TOOLS.IMAGE_UPSCALING ? validatedSettings.scale : null,
          enhancementMode:
            toolName === IMAGE_TOOLS.COLOR_ENHANCEMENT ? validatedSettings.mode : null,
          status: JOB_STATUS.QUEUED,
          creditsReserved: creditCost,
        },
      ],
      session ? { session } : {}
    );

    await reserveCredits({
      userId,
      amount: creditCost,
      jobId: createdJob._id,
      description: `Credits reserved for ${toolName} job`,
      idempotencyKey: `job-reserve-${createdJob._id}`,
      session,
    });

    return createdJob;
  });

  let queueMode = 'sync';
  if (enqueue) {
    const priority = activeSub?.plan?.priorityQueue ? 1 : 0;
    const queueInfo = await enqueueProcessingJob(job, priority);
    job.queueJobId = queueInfo.queueJobId;
    job.queuePosition = queueInfo.queuePosition;
    queueMode = queueInfo.mode;
    await job.save();
  }

  return {
    job,
    originalImage,
    queueMode,
  };
}

export const listAvailableTools = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { enabled: true, tool: { $in: IMAGE_TOOL_LIST } };
  const [models, total] = await Promise.all([
    AIModel.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    AIModel.countDocuments(filter),
  ]);

  const rawTools = await Promise.all(
    models.map(async (model) => ({
      ...model,
      tool: model.tool,
      modelId: model.modelId,
      name: model.name,
      version: model.version,
      maxResolution: model.maxResolution,
      defaultSettings: model.defaultSettings,
      creditCost: await getToolCreditCost(model.tool, model.defaultSettings, model),
    }))
  );

  const paginated = buildPaginatedResult(rawTools, total, page, limit);
  return ApiResponse.ok(res, 'AI processing tools fetched successfully', paginated);
});

export const createProcessingJob = asyncHandler(async (req, res) => {
  const { imageId, toolName: rawToolName, settings } = req.body;
  if (isRemovedTool(rawToolName)) {
    throw ApiError.badRequest(`AI tool "${rawToolName}" has been removed and is no longer available.`);
  }
  const toolName = await resolveToolNameFromDB(rawToolName);
  if (!toolName) {
    throw ApiError.badRequest(`Unsupported AI tool: ${rawToolName}`);
  }
  const { job, queueMode } = await startProcessingJobForUser({
    userId: req.user._id,
    imageId,
    toolName,
    settings,
  });

  return ApiResponse.created(res, 'Processing job queued successfully', {
    job,
    queueMode,
  });
});

export const processImageWithTool = asyncHandler(async (req, res) => {
  if (isRemovedTool(req.params.tool)) {
    throw ApiError.badRequest(`AI tool "${req.params.tool}" has been removed and is no longer available.`);
  }
  const toolName = await resolveToolNameFromDB(req.params.tool);
  if (!toolName) {
    throw ApiError.badRequest(`Unsupported AI tool: ${req.params.tool}`);
  }

  const settings = validateToolSettings(toolName, parseToolSettings(req.body));
  const shouldRunSync = env.isTest
    ? req.query.wait === 'true'
    : req.query.async !== 'true';

  if (shouldRunSync) {
    await assertAIServiceAvailable();
  }

  let targetImageId = req.body?.imageId ? String(req.body.imageId).trim() : null;
  let uploadedImage = null;

  if (req.file) {
    // Check model availability and user credit balance before uploading to temporary cloud storage
    const modelConfig = await getModelForTool(toolName);
    const creditCost = await getToolCreditCost(toolName, settings, modelConfig);
    const summary = await getUserCreditSummary(req.user._id);
    if (summary.availableCredits < creditCost) {
      throw buildInsufficientCreditsError(creditCost, summary.availableCredits);
    }

    uploadedImage = await imageService.uploadOriginalImage(req.user._id, req.file, {
      temporary: true,
    });
    targetImageId = uploadedImage._id ?? uploadedImage.id;
  } else {
    const parsedImageId = Number(targetImageId);
    if (!targetImageId || !Number.isInteger(parsedImageId) || parsedImageId < 1) {
      throw ApiError.badRequest('Provide either an uploaded image file or a valid imageId');
    }
    targetImageId = parsedImageId;
  }

  const { job, originalImage, queueMode } = await startProcessingJobForUser(
    {
      userId: req.user._id,
      imageId: targetImageId,
      toolName,
      settings,
    },
    { enqueue: !shouldRunSync }
  );

  if (!shouldRunSync) {
    return ApiResponse.created(res, 'Processing job queued successfully', {
      job,
      image: uploadedImage || originalImage,
      queueMode,
    });
  }

  const executedJob = await executeProcessingJob(job._id);
  if (!executedJob || executedJob.status !== JOB_STATUS.COMPLETED) {
    const errMsg =
      executedJob?.error?.message ||
      'AI processing service failed to process the image. Reserved credits have been refunded.';
    throw ApiError.serviceUnavailable(errMsg, [
      { field: 'aiService', message: errMsg },
    ]);
  }

  const populatedJob = await ProcessingJob.findById(executedJob._id)
    .populate('originalImage')
    .populate('outputImage')
    .lean();

  const outputImg = populatedJob?.outputImage || null;
  const processedImageUrl = outputImg
    ? generateOptimizedImageUrl(outputImg.publicId || outputImg.storageKey, {
        accessType: outputImg.accessType || 'authenticated',
      }) ||
      outputImg.optimizedUrl ||
      outputImg.secureUrl
    : null;

  if (!processedImageUrl) {
    throw ApiError.serviceUnavailable(
      'AI processing completed without a deliverable output URL'
    );
  }

  const originalDimensions =
    populatedJob?.originalDimensions?.width && populatedJob?.originalDimensions?.height
      ? populatedJob.originalDimensions
      : originalImage?.metadata?.width && originalImage?.metadata?.height
        ? { width: originalImage.metadata.width, height: originalImage.metadata.height }
        : null;
  const enhancedDimensions =
    populatedJob?.enhancedDimensions?.width && populatedJob?.enhancedDimensions?.height
      ? populatedJob.enhancedDimensions
      : outputImg?.metadata?.width && outputImg?.metadata?.height
        ? { width: outputImg.metadata.width, height: outputImg.metadata.height }
        : null;
  const upscaleFactor =
    populatedJob?.upscaleFactor ??
    (toolName === IMAGE_TOOLS.IMAGE_UPSCALING ? settings.scale : null);
  const enhancementMode =
    populatedJob?.enhancementMode ??
    (toolName === IMAGE_TOOLS.COLOR_ENHANCEMENT ? settings.mode : null);
  const processingDurationMs = populatedJob?.processingDurationMs ?? null;

  return ApiResponse.created(res, 'Image processed successfully', {
    job: populatedJob,
    status: populatedJob?.status || JOB_STATUS.COMPLETED,
    image: uploadedImage || populatedJob?.originalImage || originalImage,
    outputImage: outputImg,
    processedImageUrl,
    outputUrl: processedImageUrl,
    resultUrl: processedImageUrl,
    originalDimensions,
    enhancedDimensions,
    upscaleFactor,
    enhancementMode,
    processingMethod: populatedJob?.processingMethod ?? null,
    engine: populatedJob?.engine ?? null,
    isAIEnhanced: populatedJob?.isAIEnhanced ?? null,
    engineNotice: populatedJob?.engineNotice ?? null,
    processingDurationMs,
    durationMs: processingDurationMs,
    processingStage: populatedJob?.processingStage || 'completed',
    timings: populatedJob?.timings || null,
    resolution:
      enhancedDimensions?.width && enhancedDimensions?.height
        ? `${enhancedDimensions.width} × ${enhancedDimensions.height}`
        : null,
    queueMode: 'sync',
  });
});

export const listUserJobs = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { user: req.user._id };
  if (req.query.status) filter.status = req.query.status;
  if (req.query.toolName) filter.toolName = req.query.toolName;

  if (req.query.includeDeleted !== 'true') {
    const activeImages = await Image.find({
      user: req.user._id,
      status: { $ne: IMAGE_STATUS.DELETED },
    })
      .select('_id')
      .lean();
    const activeImageIds = (activeImages || []).map((img) => img._id);

    if (activeImageIds.length === 0) {
      return ApiResponse.ok(
        res,
        'Processing jobs fetched successfully',
        buildPaginatedResult([], 0, page, limit)
      );
    }

    filter.$or = [
      { status: JOB_STATUS.COMPLETED, outputImage: { $in: activeImageIds } },
      {
        status: { $ne: JOB_STATUS.COMPLETED },
        $or: [
          { outputImage: { $in: activeImageIds } },
          { originalImage: { $in: activeImageIds } },
        ],
      },
    ];
  }

  const [items, total] = await Promise.all([
    ProcessingJob.find(filter)
      .populate('originalImage', 'originalFileName metadata secureUrl optimizedUrl status')
      .populate(
        'outputImage',
        'originalFileName metadata secureUrl optimizedUrl publicId storageKey accessType status'
      )
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    ProcessingJob.countDocuments(filter),
  ]);

  const sanitizedItems = items.map((job) => {
    const cleanJob = { ...job };
    if (cleanJob.originalImage?.status === IMAGE_STATUS.DELETED) {
      cleanJob.originalImage = null;
    }
    if (cleanJob.outputImage?.status === IMAGE_STATUS.DELETED) {
      cleanJob.outputImage = null;
    }
    return cleanJob;
  });

  return ApiResponse.ok(
    res,
    'Processing jobs fetched successfully',
    buildPaginatedResult(sanitizedItems, total, page, limit)
  );
});

export const getJobById = asyncHandler(async (req, res) => {
  const job = await ProcessingJob.findById(req.params.id)
    .populate('originalImage')
    .populate('outputImage')
    .lean();

  if (!job) {
    throw ApiError.notFound('Processing job not found');
  }

  if (String(job.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have access to this processing job');
  }

  if (job.originalImage?.status === IMAGE_STATUS.DELETED) {
    job.originalImage = null;
  }
  if (job.outputImage?.status === IMAGE_STATUS.DELETED) {
    job.outputImage = null;
  }

  let processedImageUrl = null;
  if (job.outputImage?.storageKey) {
    const key = job.outputImage.publicId || job.outputImage.storageKey;
    const accessType = job.outputImage.accessType || 'authenticated';
    const optimizedUrl =
      generateOptimizedImageUrl(key, { accessType }) ||
      job.outputImage.optimizedUrl ||
      job.outputImage.secureUrl;
    job.outputImage.optimizedUrl = optimizedUrl;
    job.outputImage.signedUrl =
      generateSignedImageUrl(key, {
        format: job.outputImage.metadata?.format || 'png',
        accessType,
      }) || optimizedUrl;
    processedImageUrl = optimizedUrl;
  }

  return ApiResponse.ok(res, 'Processing job fetched successfully', {
    job,
    status: job.status,
    processingStage: job.processingStage || job.status,
    queuePosition: job.queuePosition ?? null,
    processedImageUrl,
    outputUrl: processedImageUrl,
    originalDimensions: job.originalDimensions || null,
    enhancedDimensions: job.enhancedDimensions || null,
    upscaleFactor: job.upscaleFactor ?? null,
    enhancementMode: job.enhancementMode ?? null,
    processingMethod: job.processingMethod ?? null,
    engine: job.engine ?? null,
    isAIEnhanced: job.isAIEnhanced ?? null,
    engineNotice: job.engineNotice ?? null,
    processingDurationMs: job.processingDurationMs ?? null,
    durationMs: job.processingDurationMs ?? null,
    timings: job.timings || null,
    error: job.error?.code ? job.error : null,
  });
});

export const cancelJob = asyncHandler(async (req, res) => {
  const job = await ProcessingJob.findById(req.params.id);
  if (!job) {
    throw ApiError.notFound('Processing job not found');
  }

  if (String(job.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have permission to cancel this job');
  }

  if (job.status !== JOB_STATUS.QUEUED) {
    throw ApiError.badRequest(
      `Cannot cancel job in "${job.status}" status. Only queued jobs can be cancelled.`
    );
  }

  await cancelQueuedBullJob(job.queueJobId);

  job.status = JOB_STATUS.CANCELLED;
  job.completedAt = new Date();
  job.cancelledBy = 'user';

  if (job.creditsReserved > 0 && job.creditsRefunded === 0) {
    await refundReservedCredits({
      userId: job.user,
      amount: job.creditsReserved,
      jobId: job._id,
      description: `Credits refunded for user-cancelled ${job.toolName} job`,
    });
    job.creditsRefunded = job.creditsReserved;
  }

  await job.save();
  await imageService.deleteTemporaryOriginalImage?.(job.originalImage).catch(() => {});
  return ApiResponse.ok(res, 'Processing job cancelled and credits refunded', { job });
});

export const retryJob = asyncHandler(async (req, res) => {
  const oldJob = await ProcessingJob.findById(req.params.id);
  if (!oldJob) {
    throw ApiError.notFound('Processing job not found');
  }

  if (String(oldJob.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have permission to retry this job');
  }

  if (oldJob.status !== JOB_STATUS.FAILED) {
    throw ApiError.badRequest('Only failed jobs can be retried');
  }

  if (isRemovedTool(oldJob.toolName) || !IMAGE_TOOL_LIST.includes(oldJob.toolName)) {
    throw ApiError.badRequest(
      `Cannot retry job for removed or unavailable AI tool "${oldJob.toolName}".`
    );
  }

  const creditCost = await getToolCreditCost(oldJob.toolName, oldJob.settings);

  const newJob = await withTransaction(async (session) => {
    const [created] = await ProcessingJob.create(
      [
        {
          user: req.user._id,
          originalImage: oldJob.originalImage,
          toolName: oldJob.toolName,
          modelName: oldJob.modelName,
          settings: oldJob.settings,
          status: JOB_STATUS.QUEUED,
          creditsReserved: creditCost,
        },
      ],
      session ? { session } : {}
    );

    await reserveCredits({
      userId: req.user._id,
      amount: creditCost,
      jobId: created._id,
      description: `Credits reserved for retried ${oldJob.toolName} job`,
      idempotencyKey: `job-reserve-${created._id}`,
      session,
    });

    return created;
  });

  const queueInfo = await enqueueProcessingJob(newJob);
  newJob.queueJobId = queueInfo.queueJobId;
  newJob.queuePosition = queueInfo.queuePosition;
  await newJob.save();

  return ApiResponse.created(res, 'Processing job retried successfully', { job: newJob });
});
