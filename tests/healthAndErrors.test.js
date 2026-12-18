import { describe, it, expect, vi } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import AIModel from '../src/models/AIModel.js';
import SubscriptionPlan from '../src/models/SubscriptionPlan.js';
import SystemSetting from '../src/models/SystemSetting.js';
import { sanitizeMongoUri, withTransaction } from '../src/config/db.js';
import { getRedisStatus, initProcessingQueue } from '../src/jobs/processingQueue.js';
import {
  buildPaginatedResult,
  parsePagination,
} from '../src/utils/pagination.js';

describe('Health, Security & Error Handling', () => {
  it('GET /api/v1/health returns standard success payload with capability flags', async () => {
    const res = await request(app).get('/api/v1/health');

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe('RePixel API is healthy');
    expect(res.body.data).toMatchObject({
      status: 'ok',
      environment: 'test',
      transactionsSupported: false,
      queue: 'async_fallback',
      redis: 'disabled',
    });
    expect(typeof res.body.data.services.googleOAuthConfigured).toBe('boolean');
    expect(res.headers['x-request-id']).toBeTruthy();
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('allows configured frontend origin and preflight OPTIONS via CORS', async () => {
    const res = await request(app)
      .options('/api/v1/auth/login')
      .set('Origin', 'http://localhost:5173')
      .set('Access-Control-Request-Method', 'POST');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
    expect(res.headers['access-control-allow-credentials']).toBe('true');

    const pnaPreflight = await request(app)
      .options('/api/v1/plans')
      .set('Origin', 'https://repixel-frontend.vercel.app')
      .set('Access-Control-Request-Method', 'GET')
      .set('Access-Control-Request-Private-Network', 'true');

    expect(pnaPreflight.status).toBe(204);
    expect(pnaPreflight.headers['access-control-allow-origin']).toBe(
      'https://repixel-frontend.vercel.app'
    );
    expect(pnaPreflight.headers['access-control-allow-private-network']).toBe('true');

    const vercelRes = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://repixel-frontend.vercel.app');

    expect(vercelRes.status).toBe(200);
    expect(vercelRes.headers['access-control-allow-origin']).toBe(
      'https://repixel-frontend.vercel.app'
    );
    expect(vercelRes.headers['access-control-allow-credentials']).toBe('true');
  });

  it('falls back gracefully in withTransaction and processingQueue when standalone/disabled', async () => {
    const txResult = await withTransaction(async (session) => {
      expect(session).toBeNull();
      return 'ok';
    });
    expect(txResult).toBe('ok');

    const queueReady = await initProcessingQueue();
    expect(queueReady).toBe(false);
    expect(getRedisStatus()).toBe('disabled');
  });

  it('returns standardized 404 JSON for unknown routes', async () => {
    const res = await request(app).get('/api/v1/does-not-exist');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({
      success: false,
      message: 'Route not found: GET /api/v1/does-not-exist',
      errors: [],
    });
  });

  it('blocks disallowed CORS origins', async () => {
    const res = await request(app)
      .get('/api/v1/health')
      .set('Origin', 'https://evil-attacker.example.com');

    expect(res.status).toBe(403);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('not allowed by CORS policy');
  });

  it('strips MongoDB $ query operators in request body before validation', async () => {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({
        email: { $gt: '' },
        password: 'Password123',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Validation failed');
    expect(Array.isArray(res.body.errors)).toBe(true);
  });

  it('GET / and GET /api/v1 return categorized API routes with full host base URL', async () => {
    const rootRes = await request(app).get('/').set('Host', 'localhost:5000');
    expect(rootRes.status).toBe(200);
    expect(rootRes.body.success).toBe(true);
    expect(rootRes.body.data.baseUrl).toBe('http://localhost:5000/api/v1');
    expect(rootRes.body.data.authApis).toMatchObject({
      register: 'POST http://localhost:5000/api/v1/auth/register',
      login: 'POST http://localhost:5000/api/v1/auth/login',
      me: 'GET http://localhost:5000/api/v1/auth/me',
      logout: 'POST http://localhost:5000/api/v1/auth/logout',
    });
    expect(rootRes.body.data.userApis.dashboard).toBe(
      'GET http://localhost:5000/api/v1/user/dashboard'
    );
    expect(rootRes.body.data.imageApis.processUpscale).toBe(
      'POST http://localhost:5000/api/v1/images/process/upscale'
    );
    expect(rootRes.body.data.imageApis.processColorEnhance).toBe(
      'POST http://localhost:5000/api/v1/images/process/color-enhance'
    );
    expect(rootRes.body.data.imageApis.processRestore).toBe(
      'POST http://localhost:5000/api/v1/images/process/restore'
    );
    expect(rootRes.body.data.imageApis.processEnhance).toBeUndefined();
    expect(rootRes.body.data.imageApis.processFace).toBeUndefined();
    expect(rootRes.body.data.imageApis.processRemoveBg).toBeUndefined();
    expect(rootRes.body.data.adminAuthApis.login).toBe(
      'POST http://localhost:5000/api/v1/admin/auth/login'
    );
    expect(rootRes.body.data.adminDashboardApis.stats).toBe(
      'GET http://localhost:5000/api/v1/admin/dashboard/stats'
    );

    const apiIndexRes = await request(app).get('/api/v1').set('Host', 'localhost:5000');
    expect(apiIndexRes.status).toBe(200);
    expect(apiIndexRes.body.data.paymentApis.webhook).toBe(
      'POST http://localhost:5000/api/v1/payments/webhook'
    );
  });

  it('defaults pagination to 20 items per page sorted newest-first with sequential 1..N ids', () => {
    const p1 = parsePagination({});
    expect(p1).toEqual({
      page: 1,
      limit: 20,
      skip: 0,
      sort: { createdAt: -1, _id: -1 },
    });

    const page1 = buildPaginatedResult(
      Array.from({ length: 20 }, (_, i) => ({ _id: `oid_${i}`, name: `Item ${i}` })),
      45,
      1,
      20
    );
    expect(page1.items[0].id).toBe(1);
    expect(page1.items[19].id).toBe(20);
    expect(page1.pagination).toEqual({
      total: 45,
      page: 1,
      limit: 20,
      totalPages: 3,
      hasNextPage: true,
      hasPrevPage: false,
    });

    const page2 = buildPaginatedResult(
      Array.from({ length: 20 }, (_, i) => ({ _id: `oid_${20 + i}`, name: `Item ${20 + i}` })),
      45,
      2,
      20
    );
    expect(page2.items[0].id).toBe(21);
    expect(page2.items[19].id).toBe(40);
  });

  it('GET /api/v1/plans returns paginated items without duplicating a second plans array', async () => {
    vi.spyOn(SubscriptionPlan, 'updateOne').mockResolvedValue({});
    vi.spyOn(SubscriptionPlan, 'find').mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue([
              { _id: 3, slug: 'premium', name: 'Premium', isActive: true },
              { _id: 2, slug: 'pro', name: 'Pro', isActive: true },
              { _id: 1, slug: 'free', name: 'Free', isActive: true },
            ]),
          }),
        }),
      }),
    });
    vi.spyOn(SubscriptionPlan, 'countDocuments').mockResolvedValue(3);

    const res = await request(app).get('/api/v1/plans');
    vi.restoreAllMocks();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(3);
    expect(res.body.data.items.map((p) => p.id)).toEqual([3, 2, 1]);
    expect(res.body.data.plans).toBeUndefined();
    expect(res.body.data.pagination).toMatchObject({ total: 3, page: 1, limit: 20 });
  });

  it('GET /api/v1/tools returns paginated items without duplicating a second tools array', async () => {
    vi.spyOn(AIModel, 'updateOne').mockResolvedValue({});
    vi.spyOn(AIModel, 'updateMany').mockResolvedValue({});
    vi.spyOn(AIModel, 'countDocuments').mockResolvedValue(3);
    vi.spyOn(AIModel, 'find').mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue([
              {
                _id: 3,
                modelId: 'repixel-restore-scratch-v1',
                tool: 'old_photo_restoration',
                name: 'Old Photo Restoration',
                version: '1.2.0',
                enabled: true,
                maxResolution: { width: 4096, height: 4096 },
                defaultSettings: { scratchRemoval: true, strength: 75, colorize: false },
              },
              {
                _id: 2,
                modelId: 'repixel-color-enhance-v1',
                tool: 'color_enhancement',
                name: 'Color Enhancement',
                version: '1.0.0',
                enabled: true,
                maxResolution: { width: 4096, height: 4096 },
                defaultSettings: { profile: 'natural', strength: 65, autoWhiteBalance: true },
              },
              {
                _id: 1,
                modelId: 'repixel-upscale-realesrgan',
                tool: 'image_upscaling',
                name: 'Image Upscaler',
                version: '1.4.0',
                enabled: true,
                maxResolution: { width: 4096, height: 4096 },
                defaultSettings: { scale: 2, preserveGrain: false },
              },
            ]),
          }),
        }),
      }),
    });
    vi.spyOn(SystemSetting, 'findOne').mockReturnValue({
      lean: vi.fn().mockResolvedValue(null),
    });

    const res = await request(app).get('/api/v1/tools');
    vi.restoreAllMocks();

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.items).toHaveLength(3);
    expect(res.body.data.items.map((t) => t.id)).toEqual([3, 2, 1]);
    expect(res.body.data.items.map((t) => t.tool)).toEqual([
      'old_photo_restoration',
      'color_enhancement',
      'image_upscaling',
    ]);
    expect(res.body.data.tools).toBeUndefined();
    expect(res.body.data.pagination).toMatchObject({ total: 3, page: 1, limit: 20 });
  });

  it('sanitizeMongoUri encodes unescaped @ characters inside MongoDB password', () => {
    const broken = 'mongodb+srv://yash:pass@1976@cluster0.abc.mongodb.net/repixel?retryWrites=true';
    expect(sanitizeMongoUri(broken)).toBe(
      'mongodb+srv://yash:pass%401976@cluster0.abc.mongodb.net/repixel?retryWrites=true'
    );
    const valid = 'mongodb+srv://yash:pass%401976@cluster0.abc.mongodb.net/repixel';
    expect(sanitizeMongoUri(valid)).toBe(valid);
  });
});
