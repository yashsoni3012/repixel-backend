import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import { Job } from 'bullmq';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Image from '../src/models/Image.js';
import AIModel from '../src/models/AIModel.js';
import Subscription from '../src/models/Subscription.js';
import SystemSetting from '../src/models/SystemSetting.js';
import CreditTransaction from '../src/models/CreditTransaction.js';
import ProcessingJob from '../src/models/ProcessingJob.js';
import { resolveToolCreditCost } from '../src/constants/creditRules.js';
import { IMAGE_TOOLS, normalizeToolName } from '../src/constants/imageTools.js';
import { IMAGE_STATUS, JOB_STATUS, USER_STATUS } from '../src/constants/jobStatus.js';
import * as creditService from '../src/services/creditService.js';
import * as storageService from '../src/services/storageService.js';
import * as aiService from '../src/services/aiService.js';
import * as processingQueue from '../src/jobs/processingQueue.js';
import { invokePythonAIService } from '../src/services/aiService.js';
import { generateUserAccessToken } from '../src/utils/generateToken.js';

describe('Credit Rules, Deduction Safety & AI Processing Jobs', () => {
  const userId = 1;
  const otherUserId = 2;
  const activeUser = {
    _id: userId,
    email: 'creator@repixel.ai',
    fullName: 'Creator User',
    status: USER_STATUS.ACTIVE,
    credits: 10,
    reservedCredits: 0,
    tokenVersion: 0,
  };

  let authToken;

  beforeEach(() => {
    vi.restoreAllMocks();
    authToken = generateUserAccessToken(activeUser);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(activeUser),
    });
  });

  it('computes server-side credit costs for retained tools and upscale factors', () => {
    expect(resolveToolCreditCost(IMAGE_TOOLS.IMAGE_UPSCALING, { scale: 2 })).toBe(2);
    expect(resolveToolCreditCost(IMAGE_TOOLS.IMAGE_UPSCALING, { scale: 4 })).toBe(4);
    expect(resolveToolCreditCost(IMAGE_TOOLS.COLOR_ENHANCEMENT)).toBe(2);
    expect(resolveToolCreditCost(IMAGE_TOOLS.OLD_PHOTO_RESTORATION)).toBe(3);
  });

  it('prevents negative balances when reserving credits', async () => {
    vi.spyOn(User, 'findById').mockReturnValue({
      session: vi.fn().mockResolvedValue({ ...activeUser, credits: 1 }),
    });
    vi.spyOn(CreditTransaction, 'findOne').mockReturnValue({
      session: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue(null);

    await expect(
      creditService.reserveCredits({
        userId,
        amount: 4,
        jobId: 101,
        description: '4x upscale reservation',
        idempotencyKey: 'reserve-test-1',
      })
    ).rejects.toThrow(/do not have enough credits.*requires 4 credits, available 1/i);
  });

  it('deduplicates credit reservation when idempotencyKey already exists', async () => {
    const existingTx = { _id: 501, idempotencyKey: 'reserve-dup' };
    vi.spyOn(User, 'findById').mockReturnValue({
      session: vi.fn().mockResolvedValue(activeUser),
    });
    vi.spyOn(CreditTransaction, 'findOne').mockReturnValue({
      session: vi.fn().mockResolvedValue(existingTx),
    });
    const updateSpy = vi.spyOn(User, 'findOneAndUpdate');

    const result = await creditService.reserveCredits({
      userId,
      amount: 2,
      jobId: 101,
      description: 'Duplicate check',
      idempotencyKey: 'reserve-dup',
    });

    expect(result.deduplicated).toBe(true);
    expect(updateSpy).not.toHaveBeenCalled();
  });

  it('enforces job ownership and status checks on GET /processing/jobs/:id and POST /cancel', async () => {
    const jobId = 102;

    // Foreign job access -> 403
    vi.spyOn(ProcessingJob, 'findById').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: jobId,
            user: otherUserId,
            status: JOB_STATUS.QUEUED,
          }),
        }),
      }),
    });

    const getRes = await request(app)
      .get(`/api/v1/processing/jobs/${jobId}`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(getRes.status).toBe(403);

    // Completed job cannot be cancelled -> 400
    vi.spyOn(ProcessingJob, 'findById').mockResolvedValue({
      _id: jobId,
      user: userId,
      status: JOB_STATUS.COMPLETED,
    });

    const cancelRes = await request(app)
      .post(`/api/v1/processing/jobs/${jobId}/cancel`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(cancelRes.status).toBe(400);
    expect(cancelRes.body.message).toContain('Only queued jobs can be cancelled');
  });

  it('never simulates AI output when Python AI service is unreachable', async () => {
    await expect(
      invokePythonAIService({
        job: {
          _id: 103,
          user: userId,
          toolName: IMAGE_TOOLS.COLOR_ENHANCEMENT,
          settings: {},
        },
        inputImageUrl: 'https://example.com/input.png',
        modelConfig: {
          modelId: 'repixel-color-enhance-v1',
          endpointPath: '/api/ai/color-enhance',
          timeoutMs: 1000,
          defaultSettings: {},
        },
      })
    ).rejects.toThrow(/AI service/i);
  });

  it('normalizes only the 3 retained AI tool route slugs and rejects removed/invalid tool names', () => {
    expect(normalizeToolName('upscale')).toBe(IMAGE_TOOLS.IMAGE_UPSCALING);
    expect(normalizeToolName('color-enhance')).toBe(IMAGE_TOOLS.COLOR_ENHANCEMENT);
    expect(normalizeToolName('restore')).toBe(IMAGE_TOOLS.OLD_PHOTO_RESTORATION);
    expect(normalizeToolName('enhance')).toBeNull();
    expect(normalizeToolName('face')).toBeNull();
    expect(normalizeToolName('remove-bg')).toBeNull();
    expect(normalizeToolName('unknown-tool')).toBeNull();
  });

  it('supports POST /api/v1/images/process/color-enhance (JSON) and rejects removed tools', async () => {
    const imageId = 10;
    const jobId = 104;

    const origImage = {
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'png' },
      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
    };

    vi.spyOn(Image, 'findOne').mockResolvedValue(origImage);
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-color-enhance-v1',
        name: 'Color Enhancement',
        tool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
        enabled: true,
        maxResolution: { width: 4096, height: 4096 },
        defaultSettings: { profile: 'natural', strength: 65, autoWhiteBalance: true },
      }),
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(null),
      }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });

    const createdJobDoc = {
      _id: jobId,
      user: userId,
      originalImage: imageId,
      toolName: IMAGE_TOOLS.COLOR_ENHANCEMENT,
      modelName: 'repixel-color-enhance-v1',
      status: JOB_STATUS.QUEUED,
      creditsReserved: 2,
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([createdJobDoc]);
    vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });

    const colorRes = await request(app)
      .post('/api/v1/images/process/color-enhance')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        imageId: String(imageId),
        profile: 'natural',
        strength: 65,
      });

    expect(colorRes.status).toBe(201);
    expect(colorRes.body.success).toBe(true);
    expect(colorRes.body.data.job.toolName).toBe(IMAGE_TOOLS.COLOR_ENHANCEMENT);

    // Removed tools must be rejected -> 400
    for (const removedSlug of ['enhance', 'face-restore', 'remove-bg']) {
      const removedRes = await request(app)
        .post(`/api/v1/images/process/${removedSlug}`)
        .set('Authorization', `Bearer ${authToken}`)
        .send({ imageId: String(imageId) });
      expect(removedRes.status).toBe(400);
    }

    const removedJobRes = await request(app)
      .post('/api/v1/processing/jobs')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId, toolName: 'face_restoration' });
    expect(removedJobRes.status).toBe(400);

    // Invalid tool slug -> 400
    vi.spyOn(AIModel, 'findOne').mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue(null),
    });
    const badToolRes = await request(app)
      .post('/api/v1/images/process/not-a-tool')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId) });
    expect(badToolRes.status).toBe(400);

    // GET /api/v1/user/images -> 200
    vi.spyOn(Image, 'find').mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue([origImage]),
          }),
        }),
      }),
    });
    vi.spyOn(Image, 'countDocuments').mockResolvedValue(1);
    vi.spyOn(storageService, 'generateSignedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/signed-orig.png'
    );

    const userImagesRes = await request(app)
      .get('/api/v1/user/images')
      .set('Authorization', `Bearer ${authToken}`);

    expect(userImagesRes.status).toBe(200);
    expect(userImagesRes.body.success).toBe(true);
    expect(userImagesRes.body.data.items).toHaveLength(1);
  });

  it('returns 503 when AI service is unreachable in sync tool processing, and returns processedImageUrl/outputUrl when completed', async () => {
    const imageId = 11;
    const jobId = 105;
    const outId = 12;

    // 1. Unreachable AI service -> 503 (never returns 201 with outputImage: null)
    const downRes = await request(app)
      .post('/api/v1/images/process/upscale?wait=true')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId) });

    expect(downRes.status).toBe(503);
    expect(downRes.body.success).toBe(false);
    expect(downRes.body.message).toMatch(/unreachable|unavailable/i);

    // 2. When AI service is available and completes, returns processedImageUrl + outputUrl + outputImage
    vi.spyOn(aiService, 'assertAIServiceAvailable').mockResolvedValue({ available: true });
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'png' },
      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-upscale-realesrgan',
        name: 'Image Upscaler',
        tool: IMAGE_TOOLS.IMAGE_UPSCALING,
        enabled: true,
        maxResolution: { width: 4096, height: 4096 },
        defaultSettings: { scale: 2 },
      }),
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([
      {
        _id: jobId,
        user: userId,
        originalImage: imageId,
        toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
        status: JOB_STATUS.QUEUED,
        creditsReserved: 2,
        save: vi.fn().mockResolvedValue(true),
      },
    ]);
    vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });
    vi.spyOn(processingQueue, 'executeProcessingJob').mockResolvedValue({
      _id: jobId,
      status: JOB_STATUS.COMPLETED,
    });
    vi.spyOn(ProcessingJob, 'findById').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: jobId,
            status: JOB_STATUS.COMPLETED,
            originalImage: { _id: imageId, secureUrl: 'https://res.cloudinary.com/demo/orig.png' },
            outputImage: {
              _id: outId,
              publicId: 'repixel/processed/out_1',
              storageKey: 'repixel/processed/out_1',
              accessType: 'authenticated',
              secureUrl: 'https://res.cloudinary.com/demo/out.png',
              optimizedUrl: 'https://res.cloudinary.com/demo/f_auto,q_auto/out.png',
            },
          }),
        }),
      }),
    });
    vi.spyOn(storageService, 'generateOptimizedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/f_auto,q_auto/out.png'
    );

    const okRes = await request(app)
      .post('/api/v1/images/process/upscale?wait=true')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId) });

    expect(okRes.status).toBe(201);
    expect(okRes.body.success).toBe(true);
    expect(okRes.body.data.processedImageUrl).toBe(
      'https://res.cloudinary.com/demo/f_auto,q_auto/out.png'
    );
    expect(okRes.body.data.outputUrl).toBe(
      'https://res.cloudinary.com/demo/f_auto,q_auto/out.png'
    );
    expect(okRes.body.data.outputImage._id).toBe(outId);
  });

  it('returns user-friendly credit message when user lacks credits on POST /api/v1/images/process/color-enhance', async () => {
    const imageId = 13;
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'png' },
      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-color-enhance-v1',
        name: 'Color Enhancement',
        tool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
        enabled: true,
        creditCost: 2,
        maxResolution: { width: 4096, height: 4096 },
        defaultSettings: {},
      }),
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([
      {
        _id: 106,
        user: userId,
        originalImage: imageId,
        toolName: IMAGE_TOOLS.COLOR_ENHANCEMENT,
        status: JOB_STATUS.QUEUED,
        creditsReserved: 2,
      },
    ]);
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(activeUser) }) // auth
      .mockReturnValueOnce({
        session: vi.fn().mockResolvedValue({ ...activeUser, credits: 0 }),
      });
    vi.spyOn(CreditTransaction, 'findOne').mockReturnValue({
      session: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(User, 'findOneAndUpdate').mockResolvedValue(null);

    const res = await request(app)
      .post('/api/v1/images/process/color-enhance')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId) });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe(
      'You do not have enough credits to process this image (requires 2 credits, available 0). Please purchase more credits or upgrade your plan.'
    );
    expect(res.body.errors).toEqual([
      {
        field: 'credits',
        message: res.body.message,
      },
    ]);
  });

  it('executeProcessingJob sets job.outputImage from outputImage.id when uploadProcessedImage omits _id', async () => {
    const jobDoc = {
      _id: 701,
      user: userId,
      originalImage: 700,
      toolName: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
      status: JOB_STATUS.QUEUED,
      attempts: 0,
      maxAttempts: 3,
      creditsReserved: 3,
      creditsConsumed: 0,
      creditsRefunded: 0,
      settings: {},
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(ProcessingJob, 'findById').mockResolvedValue(jobDoc);
    vi.spyOn(Image, 'findById').mockResolvedValue({
      _id: 700,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      storageKey: 'repixel/originals/700',
      secureUrl: 'https://res.cloudinary.com/demo/orig-700.png',
      accessType: 'authenticated',
      metadata: { format: 'png' },
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-restore-scratch-v1',
        tool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
        endpointPath: '/api/ai/restore-photo',
        enabled: true,
        timeoutMs: 30000,
        defaultSettings: {},
      }),
    });
    vi.spyOn(storageService, 'generateSignedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/signed-700.png'
    );
    process.env.AI_SERVICE_URL = 'http://localhost:8000';
    process.env.AI_SERVICE_SECRET = 'test-ai-secret-value';
    const pngBuf = Buffer.alloc(33);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(pngBuf, 0);
    pngBuf.writeUInt32BE(13, 8);
    pngBuf.write('IHDR', 12, 'ascii');
    pngBuf.writeUInt32BE(64, 16);
    pngBuf.writeUInt32BE(64, 20);
    pngBuf[24] = 8;
    pngBuf[25] = 2;
    vi.spyOn(global, 'fetch').mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => ({ outputBase64: pngBuf.toString('base64') }),
    });
    vi.spyOn(storageService, 'uploadImageBuffer').mockResolvedValue({
      storageProvider: 'cloudinary',
      publicId: 'repixel/processed/out-702',
      storageKey: 'repixel/processed/out-702',
      secureUrl: 'https://res.cloudinary.com/demo/out-702.png',
      resourceType: 'image',
      accessType: 'authenticated',
      format: 'png',
      width: 100,
      height: 100,
      bytes: 1024,
    });
    vi.spyOn(Image, 'findOne').mockResolvedValue(null);
    vi.spyOn(Image, 'create').mockResolvedValue({
      _id: 702,
      toJSON() {
        return {
          _id: 702,
          publicId: 'repixel/processed/out-702',
          storageKey: 'repixel/processed/out-702',
          secureUrl: 'https://res.cloudinary.com/demo/out-702.png',
          accessType: 'authenticated',
          metadata: { format: 'png' },
        };
      },
    });
    vi.spyOn(creditService, 'finalizeReservedCredits').mockResolvedValue({});

    const result = await processingQueue.executeProcessingJob(701);
    expect(result.status).toBe(JOB_STATUS.COMPLETED);
    expect(result.outputImage).toBe(702);
  });

  it('rejects processing removed/unsupported tools via /images/process/:tool', async () => {
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });

    const res = await request(app)
      .post('/api/v1/images/process/background-removal')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: 21 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/removed/i);
  });

  it('rejects invalid upscale factor (anything other than 2 or 4)', async () => {
    const res = await request(app)
      .post('/api/v1/images/process/upscale')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: 21, scale: 3 });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/upscale factor/i);
  });

  it('returns upscale dimensions, factor, and duration metadata on sync upscale completion', async () => {
    const imageId = 31;
    const jobId = 301;
    const outId = 32;

    vi.spyOn(aiService, 'assertAIServiceAvailable').mockResolvedValue({ available: true });
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 320, height: 240, format: 'png' },
      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-upscale-realesrgan',
        name: 'Image Upscaler',
        tool: IMAGE_TOOLS.IMAGE_UPSCALING,
        enabled: true,
        creditCost: 2,
        maxResolution: { width: 4096, height: 4096 },
        defaultSettings: { scale: 2 },
      }),
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([
      {
        _id: jobId,
        user: userId,
        originalImage: imageId,
        toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
        status: JOB_STATUS.QUEUED,
        creditsReserved: 4,
        save: vi.fn().mockResolvedValue(true),
      },
    ]);
    vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });
    vi.spyOn(processingQueue, 'executeProcessingJob').mockResolvedValue({
      _id: jobId,
      status: JOB_STATUS.COMPLETED,
    });
    vi.spyOn(ProcessingJob, 'findById').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: jobId,
            status: JOB_STATUS.COMPLETED,
            upscaleFactor: 4,
            processingDurationMs: 1420,
            originalDimensions: { width: 320, height: 240 },
            enhancedDimensions: { width: 1280, height: 960 },
            originalImage: { _id: imageId, secureUrl: 'https://res.cloudinary.com/demo/orig.png' },
            outputImage: {
              _id: outId,
              publicId: 'repixel/processed/out_32',
              storageKey: 'repixel/processed/out_32',
              accessType: 'authenticated',
              secureUrl: 'https://res.cloudinary.com/demo/out_32.png',
              optimizedUrl: 'https://res.cloudinary.com/demo/f_auto,q_auto/out_32.png',
              metadata: { width: 1280, height: 960, format: 'png' },
            },
          }),
        }),
      }),
    });
    vi.spyOn(storageService, 'generateOptimizedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/f_auto,q_auto/out_32.png'
    );

    const res = await request(app)
      .post('/api/v1/images/process/upscale?wait=true')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId), scale: 4 });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('completed');
    expect(res.body.data.upscaleFactor).toBe(4);
    expect(res.body.data.originalDimensions).toEqual({ width: 320, height: 240 });
    expect(res.body.data.enhancedDimensions).toEqual({ width: 1280, height: 960 });
    expect(res.body.data.processingDurationMs).toBe(1420);
    expect(res.body.data.resolution).toBe('1280 × 960');
  });

  it('prevents duplicate execution of a job already marked processing', async () => {
    const findSpy = vi.spyOn(ProcessingJob, 'findById').mockResolvedValue({
      _id: 999,
      status: JOB_STATUS.PROCESSING,
    });
    const imgSpy = vi.spyOn(Image, 'findById');

    const res = await processingQueue.executeProcessingJob(999);
    expect(res.status).toBe(JOB_STATUS.PROCESSING);
    expect(findSpy).toHaveBeenCalledWith(999);
    expect(imgSpy).not.toHaveBeenCalled();
  });

  it('rejects invalid color enhancement mode (only natural, vibrant, auto allowed)', async () => {
    const res = await request(app)
      .post('/api/v1/images/process/color-enhance')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: 21, mode: 'neon_filter' });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toMatch(/enhancement mode/i);
  });

  it('returns enhancementMode, original/output dimensions, and duration on sync color enhancement', async () => {
    const imageId = 41;
    const jobId = 401;
    const outId = 42;

    vi.spyOn(aiService, 'assertAIServiceAvailable').mockResolvedValue({ available: true });
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'jpeg' },
      secureUrl: 'https://res.cloudinary.com/demo/orig_41.jpg',
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-color-enhance-v1',
        name: 'Color Enhancement',
        tool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
        enabled: true,
        creditCost: 2,
        maxResolution: { width: 6000, height: 6000 },
        defaultSettings: { mode: 'auto', strength: 100 },
      }),
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([
      {
        _id: jobId,
        user: userId,
        originalImage: imageId,
        toolName: IMAGE_TOOLS.COLOR_ENHANCEMENT,
        enhancementMode: 'vibrant',
        status: JOB_STATUS.QUEUED,
        creditsReserved: 2,
        save: vi.fn().mockResolvedValue(true),
      },
    ]);
    vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });
    vi.spyOn(processingQueue, 'executeProcessingJob').mockResolvedValue({
      _id: jobId,
      status: JOB_STATUS.COMPLETED,
    });
    vi.spyOn(ProcessingJob, 'findById').mockReturnValue({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: jobId,
            status: JOB_STATUS.COMPLETED,
            enhancementMode: 'vibrant',
            processingDurationMs: 42,
            originalDimensions: { width: 800, height: 600 },
            enhancedDimensions: { width: 800, height: 600 },
            originalImage: { _id: imageId, secureUrl: 'https://res.cloudinary.com/demo/orig_41.jpg' },
            outputImage: {
              _id: outId,
              publicId: 'repixel/processed/out_42',
              storageKey: 'repixel/processed/out_42',
              accessType: 'authenticated',
              secureUrl: 'https://res.cloudinary.com/demo/out_42.jpg',
              optimizedUrl: 'https://res.cloudinary.com/demo/f_auto,q_auto/out_42.jpg',
              metadata: { width: 800, height: 600, format: 'jpeg' },
            },
          }),
        }),
      }),
    });
    vi.spyOn(storageService, 'generateOptimizedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/f_auto,q_auto/out_42.jpg'
    );

    const res = await request(app)
      .post('/api/v1/images/process/color-enhance?wait=true')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId), mode: 'vibrant' });

    expect(res.status).toBe(201);
    expect(res.body.data.status).toBe('completed');
    expect(res.body.data.enhancementMode).toBe('vibrant');
    expect(res.body.data.originalDimensions).toEqual({ width: 800, height: 600 });
    expect(res.body.data.enhancedDimensions).toEqual({ width: 800, height: 600 });
    expect(res.body.data.processingDurationMs).toBe(42);
  });

  it('builds non-integer BullMQ custom jobIds that pass BullMQ validateOptions', () => {
    const numericId = 6;
    const objectId = new mongoose.Types.ObjectId();

    const oldJob = {
      name: 'process-image',
      opts: { jobId: String(numericId) },
    };
    expect(() =>
      Job.prototype.validateOptions.call(oldJob, { data: JSON.stringify({ processingJobId: String(numericId) }) })
    ).toThrow(/Custom Id cannot be integers/i);

    const bullJobId = processingQueue.buildBullJobId(numericId);
    expect(bullJobId).toBe('job-6');
    expect(bullJobId.includes(':')).toBe(false);

    const validJob = {
      name: 'process-image',
      opts: { jobId: bullJobId },
    };
    expect(() =>
      Job.prototype.validateOptions.call(validJob, { data: JSON.stringify({ processingJobId: String(numericId) }) })
    ).not.toThrow();

    expect(processingQueue.buildBullJobId('42')).toBe('job-42');
    expect(processingQueue.buildBullJobId(objectId)).toBe(`job-${objectId.toString()}`);
    expect(() => processingQueue.buildBullJobId('')).toThrow(/Processing job ID is required/i);
    expect(() => processingQueue.buildBullJobId(null)).toThrow(/Processing job ID is required/i);
  });

  it('returns local fallback queueJobId when Redis queue is not initialized', async () => {
    const result = await processingQueue.enqueueProcessingJob({ _id: 6 });
    expect(result).toEqual({
      queueJobId: 'local-6',
      queuePosition: 1,
      mode: 'async',
    });
  });

  it('allows queue capacity checks cleanly when Redis is disabled and recovers stale jobs safely', async () => {
    const capacity = await processingQueue.assertQueueCapacity();
    expect(capacity.waitingCount).toBe(0);
    expect(capacity.maxWaitingJobs).toBeGreaterThanOrEqual(1);

    const expiredJob = {
      _id: 901,
      user: userId,
      originalImage: 902,
      toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
      status: JOB_STATUS.PROCESSING,
      attempts: 3,
      maxAttempts: 3,
      creditsReserved: 2,
      creditsRefunded: 0,
      creditsConsumed: 0,
      startedAt: new Date(Date.now() - 10 * 60 * 1000),
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(ProcessingJob, 'find').mockReturnValue({
      limit: vi.fn().mockResolvedValue([expiredJob]),
    });
    vi.spyOn(Image, 'findById').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue({ status: IMAGE_STATUS.ACTIVE }),
      }),
    });
    const refundSpy = vi.spyOn(creditService, 'refundReservedCredits').mockResolvedValue({});

    const recovery = await processingQueue.recoverStaleProcessingJobs();
    expect(recovery).toEqual({ recovered: 0, failed: 1 });
    expect(expiredJob.status).toBe(JOB_STATUS.FAILED);
    expect(expiredJob.processingStage).toBe('failed');
    expect(refundSpy).toHaveBeenCalledTimes(1);
  });

  it('classifies HTML 502 gateway errors clearly and respects explicit retryable=false on 503 responses', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    fetchSpy.mockResolvedValueOnce(
      new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 502,
        headers: { 'content-type': 'text/html' },
      })
    );

    await expect(
      invokePythonAIService({
        job: { _id: 903, user: userId, toolName: IMAGE_TOOLS.IMAGE_UPSCALING, settings: { scale: 2 } },
        inputImageUrl: 'https://example.com/in.jpg',
        modelConfig: {
          modelId: 'repixel-upscale-v1',
          endpointPath: '/api/ai/upscale',
          timeoutMs: 5000,
          defaultSettings: {},
        },
      })
    ).rejects.toMatchObject({
      code: 'AI_SERVICE_BAD_GATEWAY',
      upstreamStatus: 502,
      retryable: true,
    });

    fetchSpy.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          code: 'INSUFFICIENT_MEMORY',
          message: 'Not enough RAM to load Real-ESRGAN safely on CPU.',
          retryable: false,
        }),
        {
          status: 503,
          headers: { 'content-type': 'application/json' },
        }
      )
    );

    await expect(
      invokePythonAIService({
        job: { _id: 904, user: userId, toolName: IMAGE_TOOLS.IMAGE_UPSCALING, settings: { scale: 2 } },
        inputImageUrl: 'https://example.com/in.jpg',
        modelConfig: {
          modelId: 'repixel-upscale-v1',
          endpointPath: '/api/ai/upscale',
          timeoutMs: 5000,
          defaultSettings: {},
        },
      })
    ).rejects.toMatchObject({
      code: 'INSUFFICIENT_MEMORY',
      upstreamStatus: 503,
      retryable: false,
    });
  });

  it('validates old photo restoration mode and rejects unsupported restoration modes', async () => {
    const imageId = 51;
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: imageId,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'jpeg' },
      secureUrl: 'https://res.cloudinary.com/demo/vintage.jpg',
    });
    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue({
        modelId: 'repixel-restore-scratch-v1',
        name: 'Old Photo Restoration',
        tool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
        enabled: true,
        maxResolution: { width: 2048, height: 2048 },
        defaultSettings: { scratchRemoval: true, strength: 65, colorize: false },
      }),
    });

    const badRes = await request(app)
      .post('/api/v1/images/process/restore-photo')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId), mode: 'ai_hallucinate' });
    expect(badRes.status).toBe(400);
    expect(badRes.body.message).toMatch(/Invalid restoration mode/i);
  });
});
