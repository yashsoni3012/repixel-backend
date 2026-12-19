import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const envFilePath = path.resolve(__dirname, '../../.env');
const envFileExists = fs.existsSync(envFilePath);

dotenv.config({ path: envFilePath });

const parseNumber = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

export function parseDurationMs(expr, fallbackMs) {
  if (typeof expr === 'number' && Number.isFinite(expr) && expr > 0) {
    return expr * 1000;
  }
  if (typeof expr !== 'string') return fallbackMs;
  const match = expr.trim().match(/^(\d+)\s*(ms|s|m|h|d|y)$/i);
  if (!match) return fallbackMs;
  const num = Number(match[1]);
  const unit = match[2].toLowerCase();
  const multipliers = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000,
    y: 365 * 24 * 60 * 60 * 1000,
  };
  return num * (multipliers[unit] || 1000);
}

const DEFAULT_ALLOWED_ORIGINS = [
  'http://localhost:5173',
  'https://repixel-frontend.vercel.app',
];

const parseOrigins = () => {
  const raw = [
    ...DEFAULT_ALLOWED_ORIGINS,
    process.env.CLIENT_URL,
    process.env.ADMIN_CLIENT_URL,
    ...(process.env.ALLOWED_ORIGINS ? process.env.ALLOWED_ORIGINS.split(',') : []),
  ]
    .filter(Boolean)
    .map((origin) => origin.trim())
    .map((origin) => {
      try {
        return new URL(origin).origin;
      } catch {
        return origin.replace(/\/+$/, '');
      }
    });

  const expanded = new Set(raw);
  if ((process.env.NODE_ENV || 'development') !== 'production') {
    for (const origin of raw) {
      if (origin.includes('://localhost')) {
        expanded.add(origin.replace('://localhost', '://127.0.0.1'));
      } else if (origin.includes('://127.0.0.1')) {
        expanded.add(origin.replace('://127.0.0.1', '://localhost'));
      }
    }
  }

  return [...expanded];
};

const env = {
  nodeEnv: process.env.NODE_ENV || 'development',
  isProduction: process.env.NODE_ENV === 'production',
  isTest: process.env.NODE_ENV === 'test',
  port: parseNumber(process.env.PORT, 5000),
  apiVersion: process.env.API_VERSION || 'v1',

  mongoUri: process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/repixel',

  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  adminClientUrl: process.env.ADMIN_CLIENT_URL || 'http://localhost:5173/admin-panel',
  allowedOrigins: parseOrigins(),

  google: {
    clientId: (process.env.GOOGLE_CLIENT_ID || '').trim(),
    clientSecret: (process.env.GOOGLE_CLIENT_SECRET || '').trim(),
    callbackUrl: (process.env.GOOGLE_CALLBACK_URL || '').trim(),
  },

  jwt: {
    accessSecret: process.env.JWT_ACCESS_SECRET || '',
    refreshSecret: process.env.JWT_REFRESH_SECRET || '',
    adminAccessSecret: process.env.JWT_ADMIN_ACCESS_SECRET || process.env.JWT_ACCESS_SECRET || '',
    adminRefreshSecret: process.env.JWT_ADMIN_REFRESH_SECRET || process.env.JWT_REFRESH_SECRET || '',
    accessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN || '30d',
    refreshExpiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '365d',
    adminAccessExpiresIn: process.env.JWT_ADMIN_ACCESS_EXPIRES_IN || '30d',
    adminRefreshExpiresIn: process.env.JWT_ADMIN_REFRESH_EXPIRES_IN || '365d',
    refreshTtlDays: parseNumber(process.env.JWT_REFRESH_TTL_DAYS, 365),
    accessMaxAgeMs: parseDurationMs(
      process.env.JWT_ACCESS_EXPIRES_IN || '30d',
      30 * 24 * 60 * 60 * 1000
    ),
    refreshMaxAgeMs: parseDurationMs(
      process.env.JWT_REFRESH_EXPIRES_IN || '365d',
      365 * 24 * 60 * 60 * 1000
    ),
    adminAccessMaxAgeMs: parseDurationMs(
      process.env.JWT_ADMIN_ACCESS_EXPIRES_IN || '30d',
      30 * 24 * 60 * 60 * 1000
    ),
    adminRefreshMaxAgeMs: parseDurationMs(
      process.env.JWT_ADMIN_REFRESH_EXPIRES_IN || '365d',
      365 * 24 * 60 * 60 * 1000
    ),
  },

  smtp: {
    host: process.env.SMTP_HOST || '',
    port: parseNumber(process.env.SMTP_PORT, 587),
    user: process.env.SMTP_USER || '',
    password: process.env.SMTP_PASSWORD || '',
    from: process.env.EMAIL_FROM || 'noreply@repixel.ai',
  },

  razorpay: {
    keyId: process.env.RAZORPAY_KEY_ID || '',
    keySecret: process.env.RAZORPAY_KEY_SECRET || '',
    webhookSecret: process.env.RAZORPAY_WEBHOOK_SECRET || '',
  },

  cloudinary: {
    cloudName: process.env.CLOUDINARY_CLOUD_NAME || '',
    apiKey: process.env.CLOUDINARY_API_KEY || '',
    apiSecret: process.env.CLOUDINARY_API_SECRET || '',
  },

  aiService: {
    url: (process.env.AI_SERVICE_URL || 'http://localhost:8000').replace(/\/+$/, ''),
    secret: process.env.AI_SERVICE_SECRET || '',
    timeoutMs: parseNumber(process.env.AI_REQUEST_TIMEOUT_MS, 180000),
  },

  tempStorage: {
    ttlMinutes: parseNumber(process.env.TEMP_STORAGE_TTL_MINUTES, 60),
    cleanupIntervalMinutes: parseNumber(process.env.TEMP_CLEANUP_INTERVAL_MINUTES, 15),
  },

  redis: {
    url: process.env.REDIS_URL || '',
  },

  queue: {
    name:
      (process.env.QUEUE_NAME || '').trim() ||
      (process.env.NODE_ENV === 'production'
        ? 'repixel-ai-processing-prod'
        : 'repixel-ai-processing-dev'),
    workerConcurrency: Math.min(4, Math.max(1, Math.floor(parseNumber(process.env.QUEUE_WORKER_CONCURRENCY, 1)))),
    maxWaitingJobs: Math.max(1, Math.floor(parseNumber(process.env.QUEUE_MAX_WAITING_JOBS, 50))),
    staleJobTimeoutMs: Math.max(60000, Math.floor(parseNumber(process.env.QUEUE_STALE_JOB_TIMEOUT_MS, 420000))),
  },

  upload: {
    maxFileSizeMb: parseNumber(process.env.MAX_FILE_SIZE_MB, 15),
    maxFileSizeBytes: parseNumber(process.env.MAX_FILE_SIZE_MB, 15) * 1024 * 1024,
    maxWidth: parseNumber(process.env.MAX_IMAGE_WIDTH, 8000),
    maxHeight: parseNumber(process.env.MAX_IMAGE_HEIGHT, 8000),
    maxUpscaleWidth: parseNumber(process.env.MAX_UPSCALE_INPUT_WIDTH, 4096),
    maxUpscaleHeight: parseNumber(process.env.MAX_UPSCALE_INPUT_HEIGHT, 4096),
    minWidth: parseNumber(process.env.MIN_IMAGE_WIDTH, 16),
    minHeight: parseNumber(process.env.MIN_IMAGE_HEIGHT, 16),
  },

  credits: {
    initialFreeCredits: Number.isFinite(Number(process.env.INITIAL_FREE_CREDITS))
      ? Number(process.env.INITIAL_FREE_CREDITS)
      : 10,
  },

  superAdmin: {
    setupKey: process.env.SUPER_ADMIN_SETUP_KEY || '',
    email: process.env.SUPER_ADMIN_EMAIL || '',
    password: process.env.SUPER_ADMIN_PASSWORD || '',
    name: process.env.SUPER_ADMIN_NAME || 'Super Admin',
  },
};

export function getEnvDiagnostics() {
  return {
    envFilePath,
    envFileExists,
    mongoUriConfigured: Boolean((process.env.MONGODB_URI || '').trim()),
    jwtAccessSecretConfigured: Boolean((process.env.JWT_ACCESS_SECRET || '').trim()),
    jwtRefreshSecretConfigured: Boolean((process.env.JWT_REFRESH_SECRET || '').trim()),
    jwtAdminAccessSecretConfigured: Boolean((process.env.JWT_ADMIN_ACCESS_SECRET || '').trim()),
    jwtAdminRefreshSecretConfigured: Boolean((process.env.JWT_ADMIN_REFRESH_SECRET || '').trim()),
    googleClientIdConfigured: Boolean((process.env.GOOGLE_CLIENT_ID || env.google.clientId || '').trim()),
    googleClientSecretConfigured: Boolean(
      (process.env.GOOGLE_CLIENT_SECRET || env.google.clientSecret || '').trim()
    ),
    googleCallbackUrlConfigured: Boolean(
      (process.env.GOOGLE_CALLBACK_URL || env.google.callbackUrl || '').trim()
    ),
    viteGoogleClientIdDetected: Boolean((process.env.VITE_GOOGLE_CLIENT_ID || '').trim()),
    cloudinaryConfigured: Boolean(
      (process.env.CLOUDINARY_CLOUD_NAME || '').trim() &&
        (process.env.CLOUDINARY_API_KEY || '').trim() &&
        (process.env.CLOUDINARY_API_SECRET || '').trim()
    ),
    razorpayConfigured: Boolean(
      (process.env.RAZORPAY_KEY_ID || '').trim() &&
        (process.env.RAZORPAY_KEY_SECRET || '').trim()
    ),
    redisConfigured: Boolean((process.env.REDIS_URL || '').trim()),
    aiServiceConfigured: Boolean(
      (process.env.AI_SERVICE_URL || '').trim() &&
        (process.env.AI_SERVICE_SECRET || '').trim()
    ),
    corsAllowedOriginsCount: env.allowedOrigins.length,
  };
}

export function validateEnv() {
  const requiredInProduction = [
  'MONGODB_URI',
  'JWT_ACCESS_SECRET',
  'JWT_REFRESH_SECRET',
  'JWT_ADMIN_ACCESS_SECRET',
  'JWT_ADMIN_REFRESH_SECRET',
  'AI_SERVICE_URL',
  'AI_SERVICE_SECRET',
];

  if (env.isProduction) {
    const missing = requiredInProduction.filter((key) => !process.env[key]);
    if (missing.length > 0) {
      throw new Error(`Missing required environment variables: ${missing.join(', ')}`);
    }
  }
}

export default env;
