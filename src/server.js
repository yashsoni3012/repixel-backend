import env, { getEnvDiagnostics, validateEnv } from './config/env.js';
import app from './app.js';
import { connectDatabase, disconnectDatabase } from './config/db.js';
import logger from './utils/logger.js';
import Admin from './models/Admin.js';
import User from './models/User.js';
import Image from './models/Image.js';
import ProcessingJob from './models/ProcessingJob.js';
import CreditTransaction from './models/CreditTransaction.js';
import SubscriptionPlan from './models/SubscriptionPlan.js';
import Subscription from './models/Subscription.js';
import Payment from './models/Payment.js';
import Complaint from './models/Complaint.js';
import Rating from './models/Rating.js';
import Coupon from './models/Coupon.js';
import ActivityLog from './models/ActivityLog.js';
import AIModel from './models/AIModel.js';
import RefreshToken from './models/RefreshToken.js';
import SystemSetting from './models/SystemSetting.js';
import { syncNumericCounters } from './utils/seqIdPlugin.js';
import { ADMIN_ROLES } from './constants/roles.js';
import { ensureDefaultPlans } from './services/subscriptionService.js';
import { ensureDefaultAIModels } from './services/aiService.js';
import {
  initProcessingQueue,
  recoverStaleProcessingJobs,
  shutdownProcessingQueue,
} from './jobs/processingQueue.js';
import {
  startSubscriptionExpiryJob,
  stopSubscriptionExpiryJob,
} from './jobs/subscriptionExpiry.js';
import {
  startTempCleanupJob,
  stopTempCleanupJob,
} from './jobs/tempCleanup.js';

let server = null;

async function bootstrapInitialSuperAdminIfConfigured() {
  if (!env.superAdmin.email || !env.superAdmin.password) {
    return;
  }

  const existing = await Admin.exists({ role: ADMIN_ROLES.SUPER_ADMIN });
  if (existing) {
    return;
  }

  const passwordHash = await Admin.hashPassword(env.superAdmin.password);
  await Admin.create({
    fullName: env.superAdmin.name,
    email: env.superAdmin.email.toLowerCase(),
    passwordHash,
    role: ADMIN_ROLES.SUPER_ADMIN,
    isActive: true,
  });

  logger.info('Initial Super Admin seeded from environment configuration');
}

async function startServer() {
  validateEnv();
  const diagnostics = getEnvDiagnostics();
  logger.info('Environment configuration diagnostics', diagnostics);
  if (diagnostics.viteGoogleClientIdDetected && !diagnostics.googleClientIdConfigured) {
    logger.warn(
      'VITE_GOOGLE_CLIENT_ID is set but GOOGLE_CLIENT_ID is missing; backend requires GOOGLE_CLIENT_ID'
    );
  }
  await connectDatabase();
  await Promise.all([
    ensureDefaultPlans(),
    ensureDefaultAIModels(),
    bootstrapInitialSuperAdminIfConfigured(),
  ]);

  await syncNumericCounters([
    { model: User, counterName: 'users' },
    { model: Admin, counterName: 'admins' },
    { model: Image, counterName: 'images' },
    { model: ProcessingJob, counterName: 'processingjobs' },
    { model: CreditTransaction, counterName: 'credittransactions' },
    { model: SubscriptionPlan, counterName: 'subscriptionplans' },
    { model: Subscription, counterName: 'subscriptions' },
    { model: Payment, counterName: 'payments' },
    { model: Complaint, counterName: 'complaints' },
    { model: Rating, counterName: 'ratings' },
    { model: Coupon, counterName: 'coupons' },
    { model: ActivityLog, counterName: 'activitylogs' },
    { model: AIModel, counterName: 'aimodels' },
    { model: RefreshToken, counterName: 'refreshtokens' },
    { model: SystemSetting, counterName: 'systemsettings' },
  ]);

  await initProcessingQueue();
  await recoverStaleProcessingJobs();
  startSubscriptionExpiryJob();
  startTempCleanupJob();

  server = app.listen(env.port, () => {
    logger.info(`RePixel API server listening on port ${env.port}`, {
      environment: env.nodeEnv,
      apiBase: `/api/${env.apiVersion}`,
    });
  });
}

async function gracefulShutdown(signal) {
  logger.info(`Received ${signal}; shutting down gracefully`);
  stopSubscriptionExpiryJob();
  stopTempCleanupJob();

  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }

  await shutdownProcessingQueue();
  await disconnectDatabase();
  process.exit(0);
}

process.on('SIGINT', () => gracefulShutdown('SIGINT'));
process.on('SIGTERM', () => gracefulShutdown('SIGTERM'));

process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled Promise Rejection', {
    message: reason instanceof Error ? reason.message : String(reason),
  });
});

process.on('uncaughtException', (error) => {
  logger.error('Uncaught Exception', { message: error.message, stack: error.stack });
  process.exit(1);
});

startServer().catch((err) => {
  logger.error('Failed to start RePixel server', { message: err.message, stack: err.stack });
  process.exit(1);
});
