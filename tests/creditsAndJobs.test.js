import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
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

  it('computes server-side credit costs for tools and upscale factors', () => {
    expect(resolveToolCreditCost(IMAGE_TOOLS.IMAGE_ENHANCEMENT)).toBe(1);
    expect(resolveToolCreditCost(IMAGE_TOOLS.IMAGE_UPSCALING, { scale: 2 })).toBe(2);
    expect(resolveToolCreditCost(IMAGE_TOOLS.IMAGE_UPSCALING, { scale: 4 })).toBe(4);
    expect(resolveToolCreditCost(IMAGE_TOOLS.OLD_PHOTO_RESTORATION)).toBe(3);
    expect(resolveToolCreditCost(IMAGE_TOOLS.FACE_RESTORATION)).toBe(2);
    expect(resolveToolCreditCost(IMAGE_TOOLS.BACKGROUND_REMOVAL)).toBe(1);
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
          toolName: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
          settings: {},
        },
        inputImageUrl: 'https://example.com/input.png',
        modelConfig: {
          modelId: 'repixel-enhance-v2',
          endpointPath: '/api/ai/enhance',
          timeoutMs: 1000,
          defaultSettings: {},
        },
      })
    ).rejects.toThrow(/AI service/i);
  });

  it('normalizes all 5 frontend AI tool route slugs and rejects invalid tool names', () => {
    expect(normalizeToolName('enhance')).toBe(IMAGE_TOOLS.IMAGE_ENHANCEMENT);
    expect(normalizeToolName('upscale')).toBe(IMAGE_TOOLS.IMAGE_UPSCALING);
    expect(normalizeToolName('restore')).toBe(IMAGE_TOOLS.OLD_PHOTO_RESTORATION);
    expect(normalizeToolName('face')).toBe(IMAGE_TOOLS.FACE_RESTORATION);
    expect(normalizeToolName('remove-bg')).toBe(IMAGE_TOOLS.BACKGROUND_REMOVAL);
    expect(normalizeToolName('unknown-tool')).toBeNull();
  });

  it('supports POST /api/v1/images/process/enhance (JSON & multipart) and GET /api/v1/user/images', async () => {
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
        modelId: 'repixel-enhance-v2',
        name: 'RePixel Enhance v2',
        tool: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
        enabled: true,
        maxResolution: { width: 4096, height: 4096 },
        defaultSettings: { denoiseStrength: 0.4 },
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
      toolName: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
      modelName: 'repixel-enhance-v2',
      status: JOB_STATUS.QUEUED,
      creditsReserved: 1,
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([createdJobDoc]);
    vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });

    const enhanceRes = await request(app)
      .post('/api/v1/images/process/enhance')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        imageId: String(imageId),
        mode: 'studio_ultra',
        noiseReduction: 45,
        hdrColorEnhancement: false,
      });

    expect(enhanceRes.status).toBe(201);
    expect(enhanceRes.body.success).toBe(true);
    expect(enhanceRes.body.data.job.toolName).toBe(IMAGE_TOOLS.IMAGE_ENHANCEMENT);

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
      .post('/api/v1/images/process/enhance?wait=true')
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
        modelId: 'repixel-enhance-v2',
        name: 'RePixel Enhance v2',
        tool: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
        enabled: true,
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
        _id: jobId,
        user: userId,
        originalImage: imageId,
        toolName: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
        status: JOB_STATUS.QUEUED,
        creditsReserved: 1,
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
      .post('/api/v1/images/process/enhance?wait=true')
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

  it('returns user-friendly credit message when user lacks credits on POST /api/v1/images/process/enhance', async () => {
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
        modelId: 'repixel-enhance-v2',
        name: 'RePixel Enhance v2',
        tool: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
        enabled: true,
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
        toolName: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
        status: JOB_STATUS.QUEUED,
        creditsReserved: 1,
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
      .post('/api/v1/images/process/enhance')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: String(imageId) });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe(
      'You do not have enough credits to process this image (requires 1 credit, available 0). Please purchase more credits or upgrade your plan.'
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

  it('supports processing custom DB-defined AI tools with custom creditCost via /images/process/:tool', async () => {
    const customModel = {
      _id: 6,
      modelId: 'repixel-hdr-pro',
      name: 'HDR Pro Boost',
      tool: 'hdr_enhancement',
      endpointPath: '/api/ai/hdr',
      enabled: true,
      creditCost: 2,
      maxResolution: { width: 4096, height: 4096 },
      defaultSettings: { hdrStrength: 0.75 },
    };

    vi.spyOn(AIModel, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(customModel),
    });
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: 21,
      user: userId,
      status: IMAGE_STATUS.ACTIVE,
      metadata: { width: 800, height: 600, format: 'png' },
      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
    });
    vi.spyOn(Subscription, 'findOne').mockReturnValue({
      populate: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue(null) }),
    });
    vi.spyOn(ProcessingJob, 'create').mockResolvedValue([
      {
        _id: 801,
        user: userId,
        originalImage: 21,
        toolName: 'hdr_enhancement',
        modelName: 'repixel-hdr-pro',
        status: JOB_STATUS.QUEUED,
        creditsReserved: 2,
        save: vi.fn().mockResolvedValue(true),
      },
    ]);
    const reserveSpy = vi.spyOn(creditService, 'reserveCredits').mockResolvedValue({
      user: activeUser,
      transaction: {},
    });

    const res = await request(app)
      .post('/api/v1/images/process/hdr-enhancement')
      .set('Authorization', `Bearer ${authToken}`)
      .send({ imageId: 21 });

    expect(res.status).toBe(201);
    expect(res.body.data.job.toolName).toBe('hdr_enhancement');
    expect(reserveSpy).toHaveBeenCalledWith(expect.objectContaining({ amount: 2 }));
  });
});
