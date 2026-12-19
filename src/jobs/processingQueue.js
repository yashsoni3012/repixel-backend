import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import env from '../config/env.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';
import ProcessingJob from '../models/ProcessingJob.js';
import Image from '../models/Image.js';
import { JOB_STATUS, IMAGE_STATUS } from '../constants/jobStatus.js';
import { getModelForTool, invokePythonAIService } from '../services/aiService.js';
import { generateSignedImageUrl } from '../services/storageService.js';
import { deleteTemporaryOriginalImage, uploadProcessedImage } from '../services/imageService.js';
import { finalizeReservedCredits, refundReservedCredits } from '../services/creditService.js';

const QUEUE_NAME = env.queue.name;
const activeJobsInProcess = new Set();

export function getQueueName() {
  return QUEUE_NAME;
}

function sanitizeErrorMessage(message) {
  return String(message || 'AI processing failed')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '[path]')
    .replace(/\/(?:home|usr|var|tmp|opt|root|Users)\/[^\s'"]+/g, '[path]')
    .trim();
}

let redisConnection = null;
let workerRedisConnection = null;
let processingQueue = null;
let processingWorker = null;
let queueReady = false;

export function isQueueReady() {
  return queueReady && Boolean(processingQueue);
}

export function getRedisStatus() {
  if (!env.redis.url || env.isTest) {
    return 'disabled';
  }
  return queueReady && redisConnection?.status === 'ready' ? 'connected' : 'disconnected';
}

export async function executeProcessingJob(jobId) {
  const jobKey = String(jobId);
  if (activeJobsInProcess.has(jobKey)) {
    logger.warn('Duplicate job execution prevented', { jobId: jobKey });
    return ProcessingJob.findById(jobId);
  }
  activeJobsInProcess.add(jobKey);

  try {
    const job = await ProcessingJob.findById(jobId);
    if (!job) {
      logger.warn('Queued processing job not found in MongoDB (check queue isolation across environments)', {
        jobId: jobKey,
        queueName: QUEUE_NAME,
      });
      return null;
    }

    if (
      job.status === JOB_STATUS.CANCELLED ||
      job.status === JOB_STATUS.COMPLETED ||
      job.status === JOB_STATUS.PROCESSING
    ) {
      return job;
    }

    const originalImage = await Image.findById(job.originalImage);
    if (!originalImage || originalImage.status !== IMAGE_STATUS.ACTIVE) {
      await markJobFailedAndRefund(job, {
        code: 'ORIGINAL_IMAGE_UNAVAILABLE',
        message: 'Original image is no longer active or available',
        retryable: false,
      });
      return ProcessingJob.findById(job._id);
    }

    const startedAt = new Date();
    const queueWaitMs = job.createdAt ? Math.max(0, startedAt.getTime() - new Date(job.createdAt).getTime()) : null;
    job.status = JOB_STATUS.PROCESSING;
    job.processingStage = 'upscaling';
    job.startedAt = startedAt;
    job.attempts += 1;
    await job.save();

    try {
      const modelConfig = await getModelForTool(job.toolName);
      const signedInputUrl =
        generateSignedImageUrl(originalImage.storageKey, {
          format: originalImage.metadata?.format || 'png',
          accessType: originalImage.accessType || 'authenticated',
          ttlSeconds: 600,
        }) || originalImage.secureUrl;

      const aiStartMs = Date.now();
      const aiResult = await invokePythonAIService({
        job,
        inputImageUrl: signedInputUrl,
        modelConfig,
      });
      const aiRequestMs = Date.now() - aiStartMs;

      const decodeStartMs = Date.now();
      let outputBuffer;
      if (aiResult.outputBase64) {
        outputBuffer = Buffer.from(aiResult.outputBase64, 'base64');
      } else {
        const downloadRes = await fetch(aiResult.outputUrl, {
          signal: AbortSignal.timeout(30000),
        });
        if (!downloadRes.ok) {
          const err = new Error('Failed to fetch AI output image from result URL');
          err.code = 'AI_OUTPUT_FETCH_FAILED';
          err.retryable = true;
          throw err;
        }
        outputBuffer = Buffer.from(await downloadRes.arrayBuffer());
      }
      const outputDecodeMs = Date.now() - decodeStartMs;

      job.processingStage = 'uploading';
      await job.save();

      const uploadStartMs = Date.now();
      const outputImage = await uploadProcessedImage({
        userId: job.user,
        originalImage,
        processingJob: job,
        buffer: outputBuffer,
      });
      const cloudinaryUploadMs = Date.now() - uploadStartMs;

      const outputImageId = outputImage?._id ?? outputImage?.id;

      if (!outputImageId) {
        const err = new Error('Processed image saved without a valid image ID');
        err.code = 'OUTPUT_IMAGE_ID_MISSING';
        err.retryable = false;
        throw err;
      }

      await finalizeReservedCredits({
        userId: job.user,
        amount: job.creditsReserved,
        jobId: job._id,
        description: `Credits consumed for ${job.toolName} job`,
      });

      const completedAt = new Date();
      const totalEndToEndMs = completedAt.getTime() - startedAt.getTime();
      job.status = JOB_STATUS.COMPLETED;
      job.processingStage = 'completed';
      job.outputImage = outputImageId;
      job.completedAt = completedAt;
      job.processingDurationMs =
        typeof aiResult.processingDurationMs === 'number'
          ? Math.round(aiResult.processingDurationMs)
          : totalEndToEndMs;
      job.timings = {
        queueWaitMs,
        aiRequestMs,
        outputDecodeMs,
        cloudinaryUploadMs,
        totalEndToEndMs,
        aiBreakdown: aiResult.timings || null,
      };
      logger.info('Processing job timings recorded', {
        jobId: jobKey,
        toolName: job.toolName,
        engine: aiResult.engine ?? null,
        processingMethod: aiResult.processingMethod ?? null,
        isAIEnhanced: typeof aiResult.isAIEnhanced === 'boolean' ? aiResult.isAIEnhanced : null,
        inputSize: aiResult.originalDimensions ?? null,
        outputSize: aiResult.enhancedDimensions ?? null,
        queueWaitMs,
        aiRequestMs,
        outputDecodeMs,
        cloudinaryUploadMs,
        totalEndToEndMs,
        tileCount: aiResult.tileCount ?? null,
        tileSize: aiResult.tileSize ?? null,
        rssBeforeMb: aiResult.resources?.rssBeforeMb ?? null,
        rssAfterMb: aiResult.resources?.rssAfterMb ?? null,
      });
      if (aiResult.originalDimensions?.width && aiResult.originalDimensions?.height) {
        job.originalDimensions = {
          width: Number(aiResult.originalDimensions.width),
          height: Number(aiResult.originalDimensions.height),
        };
      }
      if (aiResult.enhancedDimensions?.width && aiResult.enhancedDimensions?.height) {
        job.enhancedDimensions = {
          width: Number(aiResult.enhancedDimensions.width),
          height: Number(aiResult.enhancedDimensions.height),
        };
      }
      if (aiResult.upscaleFactor) {
        job.upscaleFactor = Number(aiResult.upscaleFactor);
      }
      if (aiResult.enhancementMode) {
        job.enhancementMode = String(aiResult.enhancementMode);
      }
      if (aiResult.processingMethod) {
        job.processingMethod = String(aiResult.processingMethod);
      }
      if (aiResult.engine) {
        job.engine = String(aiResult.engine);
      }
      if (typeof aiResult.isAIEnhanced === 'boolean') {
        job.isAIEnhanced = aiResult.isAIEnhanced;
      }
      if (aiResult.engineNotice || aiResult.fallbackReason) {
        job.engineNotice = String(aiResult.engineNotice || aiResult.fallbackReason);
      }
      job.creditsConsumed = job.creditsReserved;
      job.error = { code: null, message: null, retryable: false };
      await job.save();

      if (originalImage.isTemporary) {
        await deleteTemporaryOriginalImage(originalImage._id).catch((cleanupErr) => {
          logger.warn('Failed to delete temporary original image after completion', {
            jobId: jobKey,
            message: cleanupErr.message,
          });
        });
      }

      return job;
    } catch (err) {
      const safeMessage = sanitizeErrorMessage(err.message);
      const canRetry = Boolean(err.retryable) && job.attempts < job.maxAttempts && isQueueReady();
      if (canRetry) {
        job.status = JOB_STATUS.QUEUED;
        job.processingStage = 'queued';
        job.error = {
          code: err.code || 'AI_PROCESSING_ERROR',
          message: safeMessage,
          retryable: true,
        };
        await job.save();
        throw err;
      }

      await markJobFailedAndRefund(job, {
        code: err.code || 'AI_PROCESSING_ERROR',
        message: safeMessage,
        retryable: Boolean(err.retryable),
      });

      if (originalImage.isTemporary) {
        await deleteTemporaryOriginalImage(originalImage._id).catch((cleanupErr) => {
          logger.warn('Failed to delete temporary original image after failure', {
            jobId: jobKey,
            message: cleanupErr.message,
          });
        });
      }

      return ProcessingJob.findById(job._id);
    }
  } finally {
    activeJobsInProcess.delete(jobKey);
  }
}

// export async function markJobFailedAndRefund(job, errorInfo) {
//   const completedAt = new Date();
//   job.status = JOB_STATUS.FAILED;
//   job.completedAt = completedAt;
//   if (job.startedAt) {
//     job.processingDurationMs = completedAt.getTime() - job.startedAt.getTime();
//   }
//   job.error = {
//     code: errorInfo.code || 'PROCESSING_FAILED',
//     message: errorInfo.message || 'Processing failed',
//     retryable: Boolean(errorInfo.retryable),
//   };

//   if (job.creditsReserved > 0 && job.creditsRefunded === 0 && job.creditsConsumed === 0) {
//     try {
//       await refundReservedCredits({
//         userId: job.user,
//         amount: job.creditsReserved,
//         jobId: job._id,
//         description: `Automatic credit refund for failed ${job.toolName} job`,
//       });
//       job.creditsRefunded = job.creditsReserved;
//     } catch (refundErr) {
//       logger.error('Failed to refund credits after job failure', {
//         jobId: String(job._id),
//         message: refundErr.message,
//       });
//     }
//   }

//   await job.save();
// }

export async function markJobFailedAndRefund(job, errorInfo) {
  const completedAt = new Date();

  job.status = JOB_STATUS.FAILED;
  job.processingStage = 'failed';
  job.completedAt = completedAt;

  if (job.startedAt) {
    job.processingDurationMs =
      completedAt.getTime() - job.startedAt.getTime();
  }

  job.error = {
    code: errorInfo.code || 'PROCESSING_FAILED',
    message: errorInfo.message || 'Processing failed',
    retryable: Boolean(errorInfo.retryable),
  };

  if (
    job.creditsReserved > 0 &&
    job.creditsRefunded === 0 &&
    job.creditsConsumed === 0
  ) {
    await refundReservedCredits({
      userId: job.user,
      amount: job.creditsReserved,
      jobId: job._id,
      description: `Automatic credit refund for failed ${job.toolName} job`,
    });

    job.creditsRefunded = job.creditsReserved;
  }

  await job.save();
}

export async function initProcessingQueue() {
  if (!env.redis.url || env.isTest) {
    logger.info('Redis/BullMQ disabled or not configured; using non-blocking in-process dispatcher');
    return false;
  }

  try {
    redisConnection = new IORedis(env.redis.url, {
      maxRetriesPerRequest: null,
      enableReadyCheck: true,
      lazyConnect: true,
      connectTimeout: 3000,
      retryStrategy(times) {
        if (!queueReady && times > 1) {
          return null;
        }
        return Math.min(times * 500, 3000);
      },
    });

    // Attach error listener before connect() so ioredis never emits unhandled error events
    redisConnection.on('error', (err) => {
      if (queueReady) {
        logger.warn('Redis connection error', { message: err?.message });
      }
    });

    redisConnection.on('close', () => {
      if (queueReady) {
        queueReady = false;
        logger.warn('Redis connection closed');
      }
    });

    await redisConnection.connect();

    processingQueue = new Queue(QUEUE_NAME, {
      connection: redisConnection,
      defaultJobOptions: {
        attempts: 3,
        backoff: {
          type: 'exponential',
          delay: 3000,
        },
        removeOnComplete: 500,
        removeOnFail: 500,
      },
    });

    processingQueue.on('error', (err) => {
      logger.warn('BullMQ queue error', { message: err?.message });
    });

    // Separate connection for blocking Worker commands so Queue operations never stall.
    workerRedisConnection = redisConnection.duplicate();
    workerRedisConnection.on('error', (err) => {
      if (queueReady) {
        logger.warn('BullMQ worker Redis error', { message: err?.message });
      }
    });
    await workerRedisConnection.connect();

    processingWorker = new Worker(
      QUEUE_NAME,
      async (bullJob) => {
        await executeProcessingJob(bullJob.data.processingJobId);
      },
      {
        connection: workerRedisConnection,
        concurrency: env.queue.workerConcurrency,
        // Generous lock/stall window for CPU Real-ESRGAN jobs so BullMQ does not duplicate-deliver.
        lockDuration: 120000,
        stalledInterval: 60000,
        maxStalledCount: 2,
      }
    );

    processingWorker.on('error', (err) => {
      logger.warn('BullMQ worker error', { message: err?.message });
    });

    processingWorker.on('failed', (bullJob, err) => {
      logger.warn('BullMQ job execution failed', {
        bullJobId: bullJob?.id,
        processingJobId: bullJob?.data?.processingJobId,
        message: err?.message,
      });
    });

    queueReady = true;
    logger.info('BullMQ Redis processing queue initialized', { queueName: QUEUE_NAME });
    return true;
  } catch (error) {
    queueReady = false;
    logger.warn('Redis connection failed; falling back to non-blocking async job dispatch', {
      message: error.message,
    });
    if (workerRedisConnection) {
      workerRedisConnection.disconnect();
      workerRedisConnection = null;
    }
    if (redisConnection) {
      redisConnection.disconnect();
      redisConnection = null;
    }
    return false;
  }
}

export async function assertQueueCapacity() {
  if (!isQueueReady()) {
    return { waitingCount: 0, maxWaitingJobs: env.queue.maxWaitingJobs };
  }
  const waitingCount = await processingQueue.getWaitingCount();
  if (waitingCount >= env.queue.maxWaitingJobs) {
    const err = ApiError.serviceUnavailable(
      'The processing queue is currently at capacity. Please try again in a moment.',
      [{ field: 'queue', message: `Queue limit reached (${waitingCount}/${env.queue.maxWaitingJobs})` }]
    );
    err.code = 'QUEUE_OVERLOADED';
    throw err;
  }
  return { waitingCount, maxWaitingJobs: env.queue.maxWaitingJobs };
}

export async function recoverStaleProcessingJobs() {
  const cutoff = new Date(Date.now() - env.queue.staleJobTimeoutMs);
  let recovered = 0;
  let failed = 0;

  try {
    const staleJobs = await ProcessingJob.find({
      status: JOB_STATUS.PROCESSING,
      startedAt: { $lt: cutoff },
    }).limit(25);

    for (const job of staleJobs) {
      const originalImage = await Image.findById(job.originalImage).select('status').lean();
      if (!originalImage || originalImage.status !== IMAGE_STATUS.ACTIVE) {
        await markJobFailedAndRefund(job, {
          code: 'WORKER_RESTART_EXPIRED',
          message: 'Processing was interrupted and the original image is no longer available. Reserved credits have been refunded.',
          retryable: false,
        });
        failed += 1;
        continue;
      }

      if (job.attempts < job.maxAttempts) {
        job.status = JOB_STATUS.QUEUED;
        job.processingStage = 'queued';
        await job.save();
        await enqueueProcessingJob(job, 0);
        recovered += 1;
      } else {
        await markJobFailedAndRefund(job, {
          code: 'WORKER_RESTART_MAX_ATTEMPTS',
          message: 'Processing was interrupted repeatedly after a server restart. Reserved credits have been refunded.',
          retryable: false,
        });
        failed += 1;
      }
    }

    if (recovered > 0 || failed > 0) {
      logger.warn('Recovered stale processing jobs after startup', { recovered, failed });
    }
  } catch (err) {
    logger.warn('Stale job recovery skipped due to error', { message: err?.message });
  }

  return { recovered, failed };
}

export function buildBullJobId(processingJobId) {
  const raw = String(processingJobId ?? '').trim();
  if (!raw) {
    throw new Error('Processing job ID is required to build a queue job ID');
  }
  return `job-${raw}`;
}

export async function enqueueProcessingJob(processingJob, priority = 0) {
  if (isQueueReady()) {
    const bullJob = await processingQueue.add(
      'process-image',
      { processingJobId: String(processingJob._id) },
      {
        jobId: buildBullJobId(processingJob._id),
        priority: priority > 0 ? priority : undefined,
      }
    );

    const waitingCount = await processingQueue.getWaitingCount();
    return {
      queueJobId: bullJob.id,
      queuePosition: waitingCount,
      mode: 'bullmq',
    };
  }

  // Non-blocking background dispatch when Redis is not connected
  if (!env.isTest) {
    setImmediate(() => {
      executeProcessingJob(processingJob._id).catch((err) => {
        logger.error('Async processing job runner error', {
          jobId: String(processingJob._id),
          message: err.message,
        });
      });
    });
  }

  return {
    queueJobId: `local-${processingJob._id}`,
    queuePosition: 1,
    mode: 'async',
  };
}

export async function cancelQueuedBullJob(queueJobId) {
  if (!isQueueReady() || !queueJobId) {
    return false;
  }

  try {
    const bullJob = await processingQueue.getJob(queueJobId);
    if (!bullJob) return false;
    const state = await bullJob.getState();
    if (state === 'waiting' || state === 'delayed') {
      await bullJob.remove();
      return true;
    }
    return false;
  } catch {
    return false;
  }
}

export async function shutdownProcessingQueue() {
  queueReady = false;
  if (processingWorker) {
    await processingWorker.close();
    processingWorker = null;
  }
  if (processingQueue) {
    await processingQueue.close();
    processingQueue = null;
  }
  if (workerRedisConnection) {
    await workerRedisConnection.quit().catch(() => workerRedisConnection.disconnect());
    workerRedisConnection = null;
  }
  if (redisConnection) {
    await redisConnection.quit();
    redisConnection = null;
  }
}
