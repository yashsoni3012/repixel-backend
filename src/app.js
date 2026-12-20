import env, { getEnvDiagnostics } from './config/env.js';
import crypto from 'crypto';
import express from 'express';
import helmet from 'helmet';
import cookieParser from 'cookie-parser';
import mongoose from 'mongoose';
import corsMiddleware from './config/cors.js';
import { isTransactionSupported } from './config/db.js';
import logger from './utils/logger.js';
import ApiResponse from './utils/ApiResponse.js';
import { buildApiCatalog } from './utils/apiCatalog.js';
import { sanitizeRequest } from './middleware/validateMiddleware.js';
import { globalRateLimiter } from './middleware/rateLimitMiddleware.js';
import { errorHandler, notFoundHandler } from './middleware/errorMiddleware.js';
import { getQueueName, getRedisStatus, isQueueReady } from './jobs/processingQueue.js';

import authRoutes from './routes/authRoutes.js';
import adminAuthRoutes from './routes/adminAuthRoutes.js';
import userRoutes from './routes/userRoutes.js';
import imageRoutes from './routes/imageRoutes.js';
import processingRoutes from './routes/processingRoutes.js';
import subscriptionRoutes from './routes/subscriptionRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import creditRoutes from './routes/creditRoutes.js';
import complaintRoutes from './routes/complaintRoutes.js';
import ratingRoutes from './routes/ratingRoutes.js';
import adminRoutes from './routes/adminRoutes.js';

import * as processingController from './controllers/processingController.js';
import * as subscriptionController from './controllers/subscriptionController.js';

const app = express();

app.set('trust proxy', 1);
app.disable('x-powered-by');

app.use(
  helmet({
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    crossOriginOpenerPolicy: { policy: 'same-origin-allow-popups' },
    hsts: env.isProduction,
  })
);
app.use((req, res, next) => {
  if (req.headers['access-control-request-private-network'] === 'true') {
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
  }
  next();
});
app.use(corsMiddleware);
app.options('*', corsMiddleware);
app.use(cookieParser());
app.use(
  express.json({
    limit: '2mb',
    verify: (req, _res, buf) => {
      req.rawBody = buf;
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: '2mb' }));
app.use(sanitizeRequest);

app.use((req, res, next) => {
  req.id = crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  const start = Date.now();
  res.on('finish', () => {
    logger.info('HTTP Request', {
      requestId: req.id,
      method: req.method,
      path: req.originalUrl,
      statusCode: res.statusCode,
      durationMs: Date.now() - start,
    });
  });
  next();
});

const apiBase = `/api/${env.apiVersion}`;

const sendApiCatalog = (req, res) =>
  ApiResponse.ok(res, 'RePixel API routes catalog fetched successfully', buildApiCatalog(req));

app.get('/', sendApiCatalog);
app.get(apiBase, sendApiCatalog);
app.get(`${apiBase}/routes`, sendApiCatalog);

app.use(apiBase, globalRateLimiter);

app.get(`${apiBase}/health`, (_req, res) => {
  const dbReady = mongoose.connection.readyState === 1;
  const diag = getEnvDiagnostics();
  return ApiResponse.ok(res, 'RePixel API is healthy', {
    status: 'ok',
    environment: env.nodeEnv,
    uptimeSeconds: Math.floor(process.uptime()),
    database: dbReady ? 'connected' : 'disconnected',
    transactionsSupported: isTransactionSupported(),
    queue: isQueueReady() ? 'bullmq' : 'async_fallback',
    queueName: getQueueName(),
    redis: getRedisStatus(),
    services: {
      googleOAuthConfigured:
        diag.googleClientIdConfigured && diag.googleClientSecretConfigured,
      cloudinaryConfigured: diag.cloudinaryConfigured,
      razorpayConfigured: diag.razorpayConfigured,
      aiServiceConfigured: diag.aiServiceConfigured,
    },
    timestamp: new Date().toISOString(),
  });
});

app.get(`${apiBase}/tools`, processingController.listAvailableTools);
app.get(`${apiBase}/plans`, subscriptionController.listPlans);

app.use(`${apiBase}/auth`, authRoutes);
app.use(`${apiBase}/admin/auth`, adminAuthRoutes);
app.use(`${apiBase}/user`, userRoutes);
app.use(`${apiBase}/users`, userRoutes);
app.use(`${apiBase}/images`, imageRoutes);
app.use(`${apiBase}/processing`, processingRoutes);
app.use(`${apiBase}/subscriptions`, subscriptionRoutes);
app.use(`${apiBase}/payments`, paymentRoutes);
app.use(`${apiBase}/credits`, creditRoutes);
app.use(`${apiBase}/complaints`, complaintRoutes);
app.use(`${apiBase}/ratings`, ratingRoutes);
app.use(`${apiBase}/admin`, adminRoutes);

app.use(notFoundHandler);
app.use(errorHandler);

export default app;
