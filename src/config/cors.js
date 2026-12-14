import cors from 'cors';
import env from './env.js';
import ApiError from '../utils/ApiError.js';

export const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser server-to-server requests (webhooks, curl, mobile/CLI)
    if (!origin) {
      return callback(null, true);
    }

    let normalizedOrigin = origin;
    try {
      normalizedOrigin = new URL(origin).origin;
    } catch {
      normalizedOrigin = origin.replace(/\/+$/, '');
    }

    if (env.allowedOrigins.includes(normalizedOrigin)) {
      return callback(null, true);
    }

    return callback(ApiError.forbidden(`Origin ${origin} is not allowed by CORS policy`));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'X-Requested-With',
    'X-CSRF-Token',
    'X-Razorpay-Signature',
    'X-AI-Signature',
    'X-Setup-Key',
    'Idempotency-Key',
    'Cache-Control',
    'Pragma',
  ],
  exposedHeaders: ['X-Total-Count', 'X-Request-Id'],
  maxAge: 86400,
};

export default cors(corsOptions);
