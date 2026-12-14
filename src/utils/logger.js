import winston from 'winston';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import env from '../config/env.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const logsDir = path.resolve(__dirname, '../../logs');

if (!fs.existsSync(logsDir)) {
  fs.mkdirSync(logsDir, { recursive: true });
}

const SENSITIVE_KEYS = new Set([
  'password',
  'passwordhash',
  'currentpassword',
  'newpassword',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
  'authorization',
  'cookie',
  'cookies',
  'razorpay_signature',
  'key_secret',
  'apikey',
  'apisecret',
  'aiservicesecret',
  'webhooksecret',
]);

export function redactSensitiveData(input, depth = 0) {
  if (depth > 5 || input === null || input === undefined) {
    return input;
  }

  if (typeof input !== 'object') {
    return input;
  }

  if (Array.isArray(input)) {
    return input.map((item) => redactSensitiveData(item, depth + 1));
  }

  const sanitized = {};
  for (const [key, value] of Object.entries(input)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, '');
    if (SENSITIVE_KEYS.has(normalized) || normalized.includes('password') || normalized.includes('secret')) {
      sanitized[key] = '[REDACTED]';
    } else {
      sanitized[key] = redactSensitiveData(value, depth + 1);
    }
  }
  return sanitized;
}

const sanitizeFormat = winston.format((info) => {
  const copy = { ...info };
  for (const key of Object.keys(copy)) {
    if (key !== 'level' && key !== 'message' && key !== 'timestamp' && key !== 'stack') {
      copy[key] = redactSensitiveData(copy[key]);
    }
  }
  return copy;
});

const logFormat = winston.format.combine(
  winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
  winston.format.errors({ stack: true }),
  sanitizeFormat(),
  winston.format.json()
);

const consoleFormat = winston.format.combine(
  winston.format.colorize(),
  winston.format.timestamp({ format: 'HH:mm:ss' }),
  sanitizeFormat(),
  winston.format.printf(({ timestamp, level, message, stack, ...meta }) => {
    const metaKeys = Object.keys(meta);
    const metaStr = metaKeys.length > 0 ? ` ${JSON.stringify(meta)}` : '';
    return stack
      ? `${timestamp} [${level}]: ${message}\n${stack}${metaStr}`
      : `${timestamp} [${level}]: ${message}${metaStr}`;
  })
);

const transports = [
  new winston.transports.File({
    filename: path.join(logsDir, 'error.log'),
    level: 'error',
    maxsize: 5 * 1024 * 1024,
    maxFiles: 5,
  }),
  new winston.transports.File({
    filename: path.join(logsDir, 'combined.log'),
    maxsize: 10 * 1024 * 1024,
    maxFiles: 5,
  }),
];

if (!env.isTest) {
  transports.push(
    new winston.transports.Console({
      format: env.isProduction ? logFormat : consoleFormat,
    })
  );
}

const logger = winston.createLogger({
  level: env.isProduction ? 'info' : 'debug',
  format: logFormat,
  defaultMeta: { service: 'repixel-server' },
  transports,
  silent: env.isTest && process.env.ENABLE_TEST_LOGS !== 'true',
});

export default logger;
