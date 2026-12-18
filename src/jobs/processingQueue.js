import { Queue, Worker } from 'bullmq';
import IORedis from 'ioredis';
import env from '../config/env.js';
import logger from '../utils/logger.js';
import ProcessingJob from '../models/ProcessingJob.js';
import Image from '../models/Image.js';
import { JOB_STATUS, IMAGE_STATUS } from '../constants/jobStatus.js';
import { getModelForTool, invokePythonAIService } from '../services/aiService.js';
import { generateSignedImageUrl } from '../services/storageService.js';
import { deleteTemporaryOriginalImage, uploadProcessedImage } from '../services/imageService.js';
import { finalizeReservedCredits, refundReservedCredits } from '../services/creditService.js';

const QUEUE_NAME = 'repixel-ai-processing';
const activeJobsInProcess = new Set();

function sanitizeErrorMessage(message) {
  return String(message || 'AI processing failed')
    .replace(/[A-Za-z]:\\[^\s'"]+/g, '[path]')
    .replace(/\/(?:home|usr|var|tmp|opt|root|Users)\/[^\s'"]+/g, '[path]')
    .trim();
}

let redisConnection = null;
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
    job.status = JOB_STATUS.PROCESSING;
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

      const aiResult = await invokePythonAIService({
        job,
        inputImageUrl: signedInputUrl,
        modelConfig,
      });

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

      const outputImage = await uploadProcessedImage({
        userId: job.user,
        originalImage,
        processingJob: job,
        buffer: outputBuffer,
      });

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
      job.status = JOB_STATUS.COMPLETED;
      job.outputImage = outputImageId;
      job.completedAt = completedAt;
      job.processingDurationMs =
        typeof aiResult.processingDurationMs === 'number'
          ? Math.round(aiResult.processingDurationMs)
          : completedAt.getTime() - startedAt.getTime();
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

    processingWorker = new Worker(
      QUEUE_NAME,
      async (bullJob) => {
        await executeProcessingJob(bullJob.data.processingJobId);
      },
      {
        connection: redisConnection,
        concurrency: 1,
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
    logger.info('BullMQ Redis processing queue initialized');
    return true;
  } catch (error) {
    queueReady = false;
    logger.warn('Redis connection failed; falling back to non-blocking async job dispatch', {
      message: error.message,
    });
    if (redisConnection) {
      redisConnection.disconnect();
      redisConnection = null;
    }
    return false;
  }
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
  if (redisConnection) {
    await redisConnection.quit();
    redisConnection = null;
  }
}
