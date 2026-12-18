import User from '../models/User.js';
import Image from '../models/Image.js';
import ProcessingJob from '../models/ProcessingJob.js';
import CreditTransaction from '../models/CreditTransaction.js';
import SubscriptionPlan from '../models/SubscriptionPlan.js';
import Subscription from '../models/Subscription.js';
import Payment from '../models/Payment.js';
import Complaint from '../models/Complaint.js';
import Coupon from '../models/Coupon.js';
import ActivityLog from '../models/ActivityLog.js';
import AIModel from '../models/AIModel.js';
import SystemSetting from '../models/SystemSetting.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';
import { IMAGE_STATUS, JOB_STATUS, USER_STATUS } from '../constants/jobStatus.js';
import {
  IMAGE_TOOL_LIST,
  inferToolBlueprintFromName,
  isAllowedTool,
  isRemovedTool,
  normalizeModelSlug,
  normalizeToolIdentifier,
} from '../constants/imageTools.js';
import { withTransaction } from '../config/db.js';
import * as analyticsService from '../services/analyticsService.js';
import * as creditService from '../services/creditService.js';
import * as paymentService from '../services/paymentService.js';
import * as subscriptionService from '../services/subscriptionService.js';
import {
  assertSupportedAIEndpoint,
  ensureDefaultAIModels,
  getAvailableAIEndpoints,
} from '../services/aiService.js';
import { deleteImageAsset, generateSignedImageUrl } from '../services/storageService.js';
import {
  cancelQueuedBullJob,
  enqueueProcessingJob,
} from '../jobs/processingQueue.js';

async function logAdminAction(req, action, resourceType, resourceId = null, details = {}) {
  await ActivityLog.create({
    actorType: 'admin',
    actorId: req.admin._id,
    action,
    resourceType,
    resourceId: resourceId ? String(resourceId) : null,
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
    details,
  });
}

// ==================== DASHBOARD ====================

export const getDashboardStats = asyncHandler(async (_req, res) => {
  const stats = await analyticsService.getDashboardStats();
  return ApiResponse.ok(res, 'Dashboard stats fetched successfully', stats);
});

export const getDashboardCharts = asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const charts = await analyticsService.getDashboardCharts(days);
  return ApiResponse.ok(res, 'Dashboard charts fetched successfully', charts);
});

export const getRecentActivity = asyncHandler(async (req, res) => {
  const limit = Math.min(50, Math.max(1, parseInt(req.query.limit, 10) || 20));
  const activity = await analyticsService.getRecentDashboardActivity(limit);
  return ApiResponse.ok(res, 'Recent activity fetched successfully', activity);
});

// ==================== USER MANAGEMENT ====================

export const listUsers = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.status) {
    filter.status = req.query.status;
  } else {
    filter.status = { $ne: USER_STATUS.DELETED };
  }
  if (req.query.search) {
    const regex = new RegExp(req.query.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [{ fullName: regex }, { email: regex }];
  }

  const [items, total] = await Promise.all([
    User.find(filter).populate('subscription').sort(sort).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Users fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getUserById = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.id).populate({
    path: 'subscription',
    populate: { path: 'plan' },
  });
  if (!user) {
    throw ApiError.notFound('User not found');
  }
  return ApiResponse.ok(res, 'User details fetched successfully', { user });
});

export const updateUserStatus = asyncHandler(async (req, res) => {
  const user = await User.findByIdAndUpdate(
    req.params.id,
    { $set: { status: req.body.status } },
    { new: true }
  );
  if (!user) {
    throw ApiError.notFound('User not found');
  }

  await logAdminAction(req, 'admin.user.status_updated', 'User', user._id, {
    status: req.body.status,
    reason: req.body.reason || null,
  });

  return ApiResponse.ok(res, 'User status updated successfully', { user });
});

export const adjustUserCredits = asyncHandler(async (req, res) => {
  const result = await creditService.adjustCreditsByAdmin({
    userId: req.params.id,
    amount: req.body.amount,
    reason: req.body.reason,
    adminId: req.admin._id,
    expiresAt: req.body.expiresAt || null,
  });

  await logAdminAction(req, 'admin.user.credits_adjusted', 'User', req.params.id, {
    amount: req.body.amount,
    reason: req.body.reason,
  });

  return ApiResponse.ok(res, 'User credits adjusted successfully', result);
});

export const getUserImages = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { user: req.params.id, status: { $ne: IMAGE_STATUS.DELETED } };

  const [items, total] = await Promise.all([
    Image.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Image.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'User images fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getUserTransactions = asyncHandler(async (req, res) => {
  const result = await creditService.getUserCreditTransactions(req.params.id, req.query);
  return ApiResponse.ok(res, 'User credit transactions fetched successfully', result);
});

export const getUserSubscriptions = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { user: req.params.id };
  const [items, total] = await Promise.all([
    Subscription.find(filter).populate('plan').sort(sort).skip(skip).limit(limit).lean(),
    Subscription.countDocuments(filter),
  ]);

  const paginated = buildPaginatedResult(items, total, page, limit);
  return ApiResponse.ok(res, 'User subscriptions fetched successfully', paginated);
});

// ==================== IMAGE MANAGEMENT ====================

export const listImages = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { status: { $ne: IMAGE_STATUS.DELETED } };
  if (req.query.status) filter.status = req.query.status;
  if (req.query.kind) filter.kind = req.query.kind;
  if (req.query.userId) filter.user = req.query.userId;

  const [items, total] = await Promise.all([
    Image.find(filter)
      .populate('user', 'fullName email')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    Image.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Images fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getImageById = asyncHandler(async (req, res) => {
  const image = await Image.findById(req.params.id)
    .populate('user', 'fullName email')
    .lean();
  if (!image) {
    throw ApiError.notFound('Image not found');
  }
  image.signedUrl =
    generateSignedImageUrl(image.storageKey, {
      format: image.metadata?.format || 'png',
      accessType: image.accessType || 'authenticated',
    }) || image.secureUrl;

  return ApiResponse.ok(res, 'Image fetched successfully', { image });
});

export const updateImageStatus = asyncHandler(async (req, res) => {
  const image = await Image.findByIdAndUpdate(
    req.params.id,
    {
      $set: {
        status: req.body.status,
        moderationReason: req.body.moderationReason || null,
      },
    },
    { new: true }
  );
  if (!image) {
    throw ApiError.notFound('Image not found');
  }

  await logAdminAction(req, 'admin.image.status_updated', 'Image', image._id, {
    status: req.body.status,
  });

  return ApiResponse.ok(res, 'Image status updated successfully', { image });
});

export const deleteImage = asyncHandler(async (req, res) => {
  const image = await Image.findById(req.params.id);
  if (!image) {
    throw ApiError.notFound('Image not found');
  }

  await deleteImageAsset(
    image.publicId || image.storageKey,
    image.accessType,
    image.thumbnailPublicId
  );
  image.status = IMAGE_STATUS.DELETED;
  image.deletedAt = new Date();
  await image.save();

  await logAdminAction(req, 'admin.image.deleted', 'Image', image._id);
  return ApiResponse.ok(res, 'Image deleted successfully', { imageId: image._id });
});

// ==================== AI PROCESSING & MODELS ====================

export const listProcessingJobs = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.toolName) filter.toolName = req.query.toolName;
  if (req.query.userId) filter.user = req.query.userId;

  const [items, total] = await Promise.all([
    ProcessingJob.find(filter)
      .populate('user', 'fullName email')
      .populate('originalImage', 'originalFileName metadata')
      .populate('outputImage', 'originalFileName metadata')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    ProcessingJob.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Processing jobs fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getProcessingJobById = asyncHandler(async (req, res) => {
  const job = await ProcessingJob.findById(req.params.id)
    .populate('user', 'fullName email')
    .populate('originalImage')
    .populate('outputImage');
  if (!job) {
    throw ApiError.notFound('Processing job not found');
  }
  return ApiResponse.ok(res, 'Processing job fetched successfully', { job });
});

export const getProcessingStats = asyncHandler(async (_req, res) => {
  const stats = await analyticsService.getProcessingAnalytics(30);
  return ApiResponse.ok(res, 'Processing stats fetched successfully', stats);
});

export const getProcessingLogs = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {
    $or: [{ status: JOB_STATUS.FAILED }, { 'error.code': { $ne: null } }],
  };

  const [items, total] = await Promise.all([
    ProcessingJob.find(filter)
      .select('user toolName modelName status error attempts createdAt completedAt')
      .populate('user', 'fullName email')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    ProcessingJob.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Processing error logs fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const adminRetryJob = asyncHandler(async (req, res) => {
  const oldJob = await ProcessingJob.findById(req.params.id);
  if (!oldJob) {
    throw ApiError.notFound('Processing job not found');
  }
  if (oldJob.status !== JOB_STATUS.FAILED) {
    throw ApiError.badRequest('Only failed jobs can be retried');
  }
  if (isRemovedTool(oldJob.toolName) || !isAllowedTool(oldJob.toolName)) {
    throw ApiError.badRequest(
      `Cannot retry job for removed or unavailable AI tool "${oldJob.toolName}".`
    );
  }

  const creditCost = await creditService.getToolCreditCost(oldJob.toolName, oldJob.settings);

  const newJob = await withTransaction(async (session) => {
    const [created] = await ProcessingJob.create(
      [
        {
          user: oldJob.user,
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

    await creditService.reserveCredits({
      userId: oldJob.user,
      amount: creditCost,
      jobId: created._id,
      description: `Admin retry for ${oldJob.toolName} job`,
      idempotencyKey: `job-reserve-${created._id}`,
      session,
    });

    return created;
  });

  const queueInfo = await enqueueProcessingJob(newJob);
  newJob.queueJobId = queueInfo.queueJobId;
  newJob.queuePosition = queueInfo.queuePosition;
  await newJob.save();

  await logAdminAction(req, 'admin.processing.job_retried', 'ProcessingJob', newJob._id, {
    originalJobId: oldJob._id,
  });

  return ApiResponse.created(res, 'Job retried successfully', { job: newJob });
});

export const adminCancelJob = asyncHandler(async (req, res) => {
  const job = await ProcessingJob.findById(req.params.id);
  if (!job) {
    throw ApiError.notFound('Processing job not found');
  }
  if (job.status !== JOB_STATUS.QUEUED) {
    throw ApiError.badRequest('Only queued jobs can be cancelled');
  }

  await cancelQueuedBullJob(job.queueJobId);

  job.status = JOB_STATUS.CANCELLED;
  job.completedAt = new Date();
  job.cancelledBy = 'admin';

  if (job.creditsReserved > 0 && job.creditsRefunded === 0) {
    await creditService.refundReservedCredits({
      userId: job.user,
      amount: job.creditsReserved,
      jobId: job._id,
      description: `Credits refunded after admin cancellation of ${job.toolName} job`,
    });
    job.creditsRefunded = job.creditsReserved;
  }

  await job.save();
  await logAdminAction(req, 'admin.processing.job_cancelled', 'ProcessingJob', job._id);

  return ApiResponse.ok(res, 'Job cancelled and credits refunded', { job });
});

function buildAIModelLookup(rawParam) {
  const value = String(rawParam || '').trim();
  if (/^\d+$/.test(value)) {
    const numericId = Number(value);
    if (Number.isInteger(numericId) && numericId > 0) {
      return { _id: numericId };
    }
  }
  return { modelId: value };
}

async function resolveAndValidatePlanAllowedTools(allowedTools) {
  await ensureDefaultAIModels();
  const validToolSet = new Set(IMAGE_TOOL_LIST);

  if (!Array.isArray(allowedTools)) {
    return [...IMAGE_TOOL_LIST];
  }

  const normalized = [...new Set(allowedTools.map((t) => normalizeToolIdentifier(t)).filter(Boolean))];
  const removed = normalized.filter((t) => isRemovedTool(t));
  if (removed.length > 0) {
    throw ApiError.badRequest(
      `Removed AI tools cannot be assigned to plans: ${removed.join(', ')}`
    );
  }
  const invalid = normalized.filter((t) => !validToolSet.has(t));
  if (invalid.length > 0) {
    throw ApiError.badRequest(
      `Unknown AI tools in allowedTools: ${invalid.join(', ')}`
    );
  }
  return normalized;
}

export const listAIModels = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { tool: { $in: IMAGE_TOOL_LIST } };
  if (req.query.enabled === 'true') filter.enabled = true;
  if (req.query.enabled === 'false') filter.enabled = false;
  if (req.query.tool) {
    const requestedTool = normalizeToolIdentifier(req.query.tool);
    filter.tool = isAllowedTool(requestedTool) ? requestedTool : { $in: [] };
  }
  if (req.query.search) {
    const regex = new RegExp(String(req.query.search).trim(), 'i');
    filter.$or = [
      { name: regex },
      { modelId: regex },
      { tool: regex },
      { endpointPath: regex },
    ];
  }

  const [items, total] = await Promise.all([
    AIModel.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    AIModel.countDocuments(filter),
  ]);
  const paginated = buildPaginatedResult(items, total, page, limit);
  return ApiResponse.ok(res, 'AI models fetched successfully', paginated);
});

export const listAvailableAIEndpoints = asyncHandler(async (_req, res) => {
  const result = await getAvailableAIEndpoints();
  return ApiResponse.ok(res, 'Available AI endpoints fetched successfully', result);
});

export const getAIModelById = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();
  const model = await AIModel.findOne(buildAIModelLookup(req.params.id)).lean();
  if (!model) {
    throw ApiError.notFound('AI model not found');
  }
  const obj = { ...model, id: model._id };
  delete obj._id;
  delete obj.__v;
  return ApiResponse.ok(res, 'AI model fetched successfully', { model: obj });
});

export const createAIModel = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();

  const blueprint = inferToolBlueprintFromName(req.body.name);
  const explicitEndpoint = String(req.body.endpointPath || '').trim();
  const endpointPath = await assertSupportedAIEndpoint(
    explicitEndpoint || blueprint.endpointPath
  );

  const explicitTool = String(req.body.tool || '').trim();
  if (isRemovedTool(explicitTool) || isRemovedTool(req.body.name) || isRemovedTool(req.body.modelId)) {
    throw ApiError.badRequest(
      'Removed AI tools cannot be created or reactivated.'
    );
  }
  const baseTool = normalizeToolIdentifier(explicitTool || blueprint.tool);
  if (!baseTool || !/^[a-z][a-z0-9_]{1,63}$/.test(baseTool)) {
    throw ApiError.badRequest(
      'Invalid tool identifier. Use lowercase letters, numbers, and underscores.'
    );
  }
  if (!isAllowedTool(baseTool)) {
    throw ApiError.badRequest(
      `Only the supported AI tools are allowed: ${IMAGE_TOOL_LIST.join(', ')}`
    );
  }

  const explicitModelId = String(req.body.modelId || '').trim();
  let modelId = normalizeModelSlug(explicitModelId || blueprint.modelId);
  if (explicitModelId) {
    const existingModelId = await AIModel.findOne({ modelId }).lean();
    if (existingModelId) {
      throw ApiError.conflict(`AI model with modelId "${modelId}" already exists`);
    }
  } else {
    let suffix = 2;
    while (await AIModel.findOne({ modelId }).lean()) {
      modelId = `${blueprint.modelId}-${suffix}`;
      suffix += 1;
    }
  }

  const tool = baseTool;
  const hyphenAlias = tool.replace(/_/g, '-');
  const titleSlug = normalizeModelSlug(req.body.name);
  const aliases = [
    ...new Set(
      [...(req.body.aliases || []), tool, hyphenAlias, titleSlug]
        .map((a) => String(a).trim().toLowerCase())
        .filter(Boolean)
    ),
  ];

  const version = String(req.body.version || '').trim() || blueprint.version;
  const timeoutMs = req.body.timeoutMs || blueprint.timeoutMs;
  const maxResolution = req.body.maxResolution || blueprint.maxResolution;
  const defaultSettings = req.body.defaultSettings || blueprint.defaultSettings;

  const model = await AIModel.create({
    modelId,
    name: req.body.name,
    tool,
    description: req.body.description || '',
    aliases,
    version,
    enabled: req.body.enabled !== undefined ? Boolean(req.body.enabled) : true,
    endpointPath,
    creditCost: req.body.creditCost !== undefined ? req.body.creditCost : 1,
    timeoutMs,
    maxResolution,
    defaultSettings,
    updatedBy: req.admin._id,
  });

  await logAdminAction(req, 'admin.model.created', 'AIModel', model._id, {
    modelId: model.modelId,
    tool: model.tool,
    endpointPath: model.endpointPath,
  });

  return ApiResponse.created(res, 'AI tool model created successfully', { model });
});

async function applyModelUpdates(req, actionName) {
  await ensureDefaultAIModels();
  const allowlist = [
    'name',
    'tool',
    'description',
    'aliases',
    'version',
    'enabled',
    'endpointPath',
    'creditCost',
    'timeoutMs',
    'maxResolution',
    'defaultSettings',
  ];
  const allowedUpdates = {};
  for (const key of allowlist) {
    if (req.body[key] !== undefined) {
      allowedUpdates[key] = req.body[key];
    }
  }

  if (allowedUpdates.tool !== undefined) {
    allowedUpdates.tool = normalizeToolIdentifier(allowedUpdates.tool);
    if (isRemovedTool(allowedUpdates.tool) || !isAllowedTool(allowedUpdates.tool)) {
      throw ApiError.badRequest(
        `Tool "${allowedUpdates.tool}" is removed or unsupported. Allowed tools: ${IMAGE_TOOL_LIST.join(', ')}`
      );
    }
  }
  if (allowedUpdates.endpointPath !== undefined) {
    allowedUpdates.endpointPath = await assertSupportedAIEndpoint(allowedUpdates.endpointPath);
  }
  allowedUpdates.updatedBy = req.admin._id;

  const existing = await AIModel.findOne(buildAIModelLookup(req.params.id)).lean();
  if (!existing) {
    throw ApiError.notFound('AI model not found');
  }
  if (
    allowedUpdates.enabled === true &&
    (isRemovedTool(existing.tool) || isRemovedTool(existing.modelId) || !isAllowedTool(existing.tool))
  ) {
    throw ApiError.badRequest(
      `Cannot reactivate removed AI tool "${existing.tool || existing.modelId}".`
    );
  }

  const model = await AIModel.findOneAndUpdate(
    buildAIModelLookup(req.params.id),
    { $set: allowedUpdates },
    { new: true, runValidators: true }
  );

  if (!model) {
    throw ApiError.notFound('AI model not found');
  }

  await logAdminAction(req, actionName, 'AIModel', model._id, {
    modelId: model.modelId,
    updatedFields: Object.keys(allowedUpdates),
  });

  return model;
}

export const updateAIModel = asyncHandler(async (req, res) => {
  const model = await applyModelUpdates(req, 'admin.model.updated');
  return ApiResponse.ok(res, 'AI tool model updated successfully', { model });
});

export const updateAIModelConfig = asyncHandler(async (req, res) => {
  const model = await applyModelUpdates(req, 'admin.model.config_updated');
  return ApiResponse.ok(res, 'AI model configuration updated', { model });
});

export const updateAIModelStatus = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();
  const nextEnabled = Boolean(req.body.enabled);
  const existing = await AIModel.findOne(buildAIModelLookup(req.params.id)).lean();
  if (!existing) {
    throw ApiError.notFound('AI model not found');
  }
  if (
    nextEnabled &&
    (isRemovedTool(existing.tool) || isRemovedTool(existing.modelId) || !isAllowedTool(existing.tool))
  ) {
    throw ApiError.badRequest(
      `Cannot reactivate removed AI tool "${existing.tool || existing.modelId}".`
    );
  }

  const model = await AIModel.findOneAndUpdate(
    buildAIModelLookup(req.params.id),
    { $set: { enabled: nextEnabled, updatedBy: req.admin._id } },
    { new: true }
  );
  if (!model) {
    throw ApiError.notFound('AI model not found');
  }
  await logAdminAction(req, 'admin.model.status_updated', 'AIModel', model._id, {
    modelId: model.modelId,
    enabled: model.enabled,
  });
  return ApiResponse.ok(res, 'AI tool model status updated', { model });
});

export const deleteAIModel = asyncHandler(async (req, res) => {
  await ensureDefaultAIModels();
  const model = await AIModel.findOneAndDelete(buildAIModelLookup(req.params.id));
  if (!model) {
    throw ApiError.notFound('AI model not found');
  }

  const remainingForTool = await AIModel.exists({ tool: model.tool });
  if (!remainingForTool) {
    await SubscriptionPlan.updateMany(
      { allowedTools: model.tool },
      { $pull: { allowedTools: model.tool } }
    );
  }

  await logAdminAction(req, 'admin.model.deleted', 'AIModel', model._id, {
    modelId: model.modelId,
    tool: model.tool,
  });

  return ApiResponse.ok(res, 'AI tool model deleted successfully', {
    deleted: true,
    id: model._id,
    modelId: model.modelId,
  });
});

// ==================== SUBSCRIPTIONS & PLANS ====================

export const listSubscriptions = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;

  const [items, total] = await Promise.all([
    Subscription.find(filter)
      .populate('user', 'fullName email')
      .populate('plan', 'name slug price')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    Subscription.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Subscriptions fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getSubscriptionById = asyncHandler(async (req, res) => {
  const subscription = await Subscription.findById(req.params.id)
    .populate('user', 'fullName email')
    .populate('plan')
    .populate('lastPayment');
  if (!subscription) {
    throw ApiError.notFound('Subscription not found');
  }
  return ApiResponse.ok(res, 'Subscription fetched successfully', { subscription });
});

export const listAllPlans = asyncHandler(async (req, res) => {
  await subscriptionService.ensureDefaultPlans();
  const { page, limit, skip, sort } = parsePagination(req.query);
  const [items, total] = await Promise.all([
    SubscriptionPlan.find().sort(sort).skip(skip).limit(limit).lean(),
    SubscriptionPlan.countDocuments(),
  ]);
  const paginated = buildPaginatedResult(items, total, page, limit);
  return ApiResponse.ok(res, 'Subscription plans fetched successfully', paginated);
});

export const createPlan = asyncHandler(async (req, res) => {
  const allowedTools = await resolveAndValidatePlanAllowedTools(req.body.allowedTools);
  const plan = await SubscriptionPlan.create({
    ...req.body,
    allowedTools,
  });
  await logAdminAction(req, 'admin.plan.created', 'SubscriptionPlan', plan._id, {
    slug: plan.slug,
  });
  return ApiResponse.created(res, 'Subscription plan created', { plan });
});

export const updatePlan = asyncHandler(async (req, res) => {
  const payload = { ...req.body };
  if (payload.allowedTools !== undefined) {
    payload.allowedTools = await resolveAndValidatePlanAllowedTools(payload.allowedTools);
  }
  const plan = await SubscriptionPlan.findByIdAndUpdate(
    req.params.id,
    { $set: payload },
    { new: true, runValidators: true }
  );
  if (!plan) {
    throw ApiError.notFound('Subscription plan not found');
  }
  await logAdminAction(req, 'admin.plan.updated', 'SubscriptionPlan', plan._id);
  return ApiResponse.ok(res, 'Subscription plan updated', { plan });
});

export const updatePlanStatus = asyncHandler(async (req, res) => {
  const plan = await SubscriptionPlan.findByIdAndUpdate(
    req.params.id,
    { $set: { isActive: req.body.isActive } },
    { new: true }
  );
  if (!plan) {
    throw ApiError.notFound('Subscription plan not found');
  }
  await logAdminAction(req, 'admin.plan.status_updated', 'SubscriptionPlan', plan._id, {
    isActive: req.body.isActive,
  });
  return ApiResponse.ok(res, 'Subscription plan status updated', { plan });
});

export const deletePlan = asyncHandler(async (req, res) => {
  const plan = await SubscriptionPlan.findById(req.params.id);
  if (!plan) {
    throw ApiError.notFound('Subscription plan not found');
  }

  const activeSubsCount = await Subscription.countDocuments({
    plan: plan._id,
    status: 'active',
  });
  if (activeSubsCount > 0) {
    throw ApiError.conflict(
      'Cannot delete plan with active subscriptions. Deactivate it instead.'
    );
  }

  await SubscriptionPlan.findByIdAndDelete(plan._id);
  await logAdminAction(req, 'admin.plan.deleted', 'SubscriptionPlan', plan._id, {
    slug: plan.slug,
  });

  return ApiResponse.ok(res, 'Subscription plan permanently deleted', {
    deleted: true,
    id: plan._id,
  });
});

// ==================== PAYMENTS & CREDITS ====================

export const listPayments = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.purpose) filter.purpose = req.query.purpose;

  const [items, total] = await Promise.all([
    Payment.find(filter)
      .populate('user', 'fullName email')
      .populate('plan', 'name slug')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    Payment.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Payments fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getPaymentById = asyncHandler(async (req, res) => {
  const payment = await Payment.findById(req.params.id)
    .populate('user', 'fullName email')
    .populate('plan');
  if (!payment) {
    throw ApiError.notFound('Payment not found');
  }
  return ApiResponse.ok(res, 'Payment fetched successfully', { payment });
});

export const getPaymentRevenue = asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const revenue = await analyticsService.getRevenueAnalytics(days);
  return ApiResponse.ok(res, 'Payment revenue fetched successfully', revenue);
});

export const refundPayment = asyncHandler(async (req, res) => {
  const payment = await paymentService.initiateRefund(
    req.params.id,
    req.body,
    req.admin._id
  );
  await logAdminAction(req, 'admin.payment.refunded', 'Payment', payment._id, {
    amount: payment.refund.amount,
    reason: req.body.reason,
  });
  return ApiResponse.ok(res, 'Refund initiated successfully', { payment });
});

export const listCreditTransactions = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query, { defaultLimit: 10 });
  const filter = {};
  if (req.query.type) filter.type = req.query.type;
  if (req.query.userId) filter.user = req.query.userId;
  if (req.query.clean === 'true' && !req.query.type) {
    filter.$nor = [{ type: 'deduction', amount: 0, referenceType: 'ProcessingJob' }];
  }

  const [items, total] = await Promise.all([
    CreditTransaction.find(filter)
      .populate('user', 'fullName email')
      .populate('performedByAdmin', 'fullName email')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    CreditTransaction.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Credit transactions fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getCreditStats = asyncHandler(async (_req, res) => {
  const [byType, totalBalances] = await Promise.all([
    CreditTransaction.aggregate([
      {
        $group: {
          _id: '$type',
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    User.aggregate([
      { $match: { status: { $ne: USER_STATUS.DELETED } } },
      {
        $group: {
          _id: null,
          totalAvailableCredits: { $sum: '$credits' },
          totalReservedCredits: { $sum: '$reservedCredits' },
        },
      },
    ]),
  ]);

  return ApiResponse.ok(res, 'Credit stats fetched successfully', {
    byType,
    balances: totalBalances[0] || { totalAvailableCredits: 0, totalReservedCredits: 0 },
  });
});

export const adjustCredits = asyncHandler(async (req, res) => {
  const result = await creditService.adjustCreditsByAdmin({
    userId: req.body.userId,
    amount: req.body.amount,
    reason: req.body.reason,
    adminId: req.admin._id,
    expiresAt: req.body.expiresAt || null,
  });

  await logAdminAction(req, 'admin.credits.adjusted', 'User', req.body.userId, {
    amount: req.body.amount,
    reason: req.body.reason,
  });

  return ApiResponse.ok(res, 'Credits adjusted successfully', result);
});

// ==================== ANALYTICS ====================

export const getUsersAnalytics = asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const data = await analyticsService.getUserAnalytics(days);
  return ApiResponse.ok(res, 'User analytics fetched successfully', data);
});

export const getRevenueAnalytics = asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const data = await analyticsService.getRevenueAnalytics(days);
  return ApiResponse.ok(res, 'Revenue analytics fetched successfully', data);
});

export const getProcessingAnalytics = asyncHandler(async (req, res) => {
  const days = Math.min(365, Math.max(1, parseInt(req.query.days, 10) || 30));
  const data = await analyticsService.getProcessingAnalytics(days);
  return ApiResponse.ok(res, 'Processing analytics fetched successfully', data);
});

export const getToolsAnalytics = asyncHandler(async (_req, res) => {
  const data = await analyticsService.getToolAnalytics();
  return ApiResponse.ok(res, 'Tool usage analytics fetched successfully', { tools: data });
});

export const getConversionAnalytics = asyncHandler(async (_req, res) => {
  const data = await analyticsService.getConversionAnalytics();
  return ApiResponse.ok(res, 'Conversion analytics fetched successfully', data);
});

// ==================== COMPLAINTS ====================

export const listComplaints = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.status) filter.status = req.query.status;
  if (req.query.priority) filter.priority = req.query.priority;

  const [items, total] = await Promise.all([
    Complaint.find(filter)
      .populate('user', 'fullName email')
      .populate('assignedAdmin', 'fullName email role')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    Complaint.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Complaints fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getComplaintById = asyncHandler(async (req, res) => {
  const complaint = await Complaint.findById(req.params.id)
    .populate('user', 'fullName email')
    .populate('assignedAdmin', 'fullName email role');
  if (!complaint) {
    throw ApiError.notFound('Complaint not found');
  }
  return ApiResponse.ok(res, 'Complaint fetched successfully', { complaint });
});

export const updateComplaintStatus = asyncHandler(async (req, res) => {
  const updates = { status: req.body.status };
  if (req.body.priority) updates.priority = req.body.priority;
  if (req.body.assignedAdmin !== undefined) updates.assignedAdmin = req.body.assignedAdmin;
  if (req.body.status === 'resolved' || req.body.status === 'closed') {
    updates.resolvedAt = new Date();
  }

  const complaint = await Complaint.findByIdAndUpdate(
    req.params.id,
    { $set: updates },
    { new: true }
  );
  if (!complaint) {
    throw ApiError.notFound('Complaint not found');
  }

  await logAdminAction(req, 'admin.complaint.status_updated', 'Complaint', complaint._id, {
    status: req.body.status,
  });

  return ApiResponse.ok(res, 'Complaint status updated', { complaint });
});

export const replyToComplaint = asyncHandler(async (req, res) => {
  const complaint = await Complaint.findById(req.params.id);
  if (!complaint) {
    throw ApiError.notFound('Complaint not found');
  }

  complaint.replies.push({
    senderType: 'admin',
    senderId: req.admin._id,
    senderName: req.admin.fullName,
    message: req.body.message,
  });
  if (complaint.status === 'open') {
    complaint.status = 'in_progress';
  }
  await complaint.save();

  await logAdminAction(req, 'admin.complaint.replied', 'Complaint', complaint._id);
  return ApiResponse.ok(res, 'Reply sent successfully', { complaint });
});

// ==================== PROMOTIONS / COUPONS ====================

export const listPromotions = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const [items, total] = await Promise.all([
    Coupon.find().sort(sort).skip(skip).limit(limit).lean(),
    Coupon.countDocuments(),
  ]);
  return ApiResponse.ok(
    res,
    'Promotions fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const createPromotion = asyncHandler(async (req, res) => {
  const coupon = await Coupon.create({
    ...req.body,
    createdBy: req.admin._id,
  });
  await logAdminAction(req, 'admin.promotion.created', 'Coupon', coupon._id, {
    code: coupon.code,
  });
  return ApiResponse.created(res, 'Promotion created successfully', { promotion: coupon });
});

export const updatePromotion = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findByIdAndUpdate(
    req.params.id,
    { $set: req.body },
    { new: true, runValidators: true }
  );
  if (!coupon) {
    throw ApiError.notFound('Promotion not found');
  }
  await logAdminAction(req, 'admin.promotion.updated', 'Coupon', coupon._id);
  return ApiResponse.ok(res, 'Promotion updated successfully', { promotion: coupon });
});

export const deletePromotion = asyncHandler(async (req, res) => {
  const coupon = await Coupon.findByIdAndDelete(req.params.id);
  if (!coupon) {
    throw ApiError.notFound('Promotion not found');
  }
  await logAdminAction(req, 'admin.promotion.deleted', 'Coupon', req.params.id);
  return ApiResponse.ok(res, 'Promotion deleted successfully', { deletedId: req.params.id });
});

// ==================== ACTIVITY LOGS & SETTINGS ====================

export const listActivityLogs = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = {};
  if (req.query.actorType) filter.actorType = req.query.actorType;
  if (req.query.action) filter.action = req.query.action;

  const [items, total] = await Promise.all([
    ActivityLog.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    ActivityLog.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Activity logs fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getActivityLogById = asyncHandler(async (req, res) => {
  const log = await ActivityLog.findById(req.params.id).lean();
  if (!log) {
    throw ApiError.notFound('Activity log not found');
  }
  return ApiResponse.ok(res, 'Activity log fetched successfully', { log });
});

export const getSettings = asyncHandler(async (_req, res) => {
  const docs = await SystemSetting.find().lean();
  const settings = {};
  for (const doc of docs) {
    settings[doc.key] = doc.value;
  }
  return ApiResponse.ok(res, 'System settings fetched successfully', { settings });
});

export const updateSettings = asyncHandler(async (req, res) => {
  const entries = Object.entries(req.body.settings);
  for (const [key, value] of entries) {
    await SystemSetting.findOneAndUpdate(
      { key },
      { $set: { value, updatedBy: req.admin._id } },
      { upsert: true, new: true }
    );
  }

  await logAdminAction(req, 'admin.settings.updated', 'SystemSetting', null, {
    keys: entries.map(([k]) => k),
  });

  const docs = await SystemSetting.find().lean();
  const settings = {};
  for (const doc of docs) {
    settings[doc.key] = doc.value;
  }

  return ApiResponse.ok(res, 'System settings updated successfully', { settings });
});
