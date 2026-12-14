# Environment Setup Guide

## Prerequisites

- **Node.js**: v20+ (tested on Node.js v24.22.0)
- **MongoDB Atlas**: Replica set cluster for production (supports ACID transactions)
- **Redis**: Required for persistent BullMQ background job queues (optional fallback in local dev)
- **Cloudinary Account**: For authenticated cloud image storage and signed URLs
- **Razorpay Account**: Key ID, Key Secret, and Webhook Secret
- **SMTP Provider**: For verification, password reset, and payment receipt emails
- **Python AI Microservice**: Separate service listening at `AI_SERVICE_URL` accepting HMAC-signed requests

## Environment Variables (`.env`)

Copy `.env.example` to `.env` and configure:

| Variable | Required | Description |
| :--- | :--- | :--- |
| `PORT` | No (default `5000`) | HTTP listening port |
| `NODE_ENV` | Yes | `development`, `test`, or `production` |
| `MONGODB_URI` | Yes | MongoDB Atlas connection string |
| `CLIENT_URL` | Yes | User React + Vite frontend origin (e.g., `http://localhost:5173`) |
| `ADMIN_CLIENT_URL` | No | Admin dashboard origin |
| `ALLOWED_ORIGINS` | Yes | Comma-separated strict CORS allowlist |
| `GOOGLE_CLIENT_ID` | Optional | Google OAuth client ID for ID token verification |
| `GOOGLE_CLIENT_SECRET` | Optional | Google OAuth client secret |
| `JWT_ACCESS_SECRET` | Yes | Strong secret for user access tokens |
| `JWT_REFRESH_SECRET` | Yes | Strong secret for user refresh tokens |
| `JWT_ADMIN_ACCESS_SECRET` | Yes | Separate secret for admin access tokens |
| `JWT_ADMIN_REFRESH_SECRET` | Yes | Separate secret for admin refresh tokens |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASSWORD` | Optional | Nodemailer SMTP credentials |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` | Production | Razorpay API & webhook HMAC secrets |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Production | Cloudinary storage credentials |
| `AI_SERVICE_URL`, `AI_SERVICE_SECRET` | Production | External Python AI microservice base URL & HMAC shared secret |
| `REDIS_URL` | Recommended | Redis connection URI for BullMQ queue persistence |
| `SUPER_ADMIN_SETUP_KEY` | Optional | Secret header `X-Setup-Key` for one-time `/admin/auth/bootstrap` |
| `SUPER_ADMIN_EMAIL`, `SUPER_ADMIN_PASSWORD` | Optional | Auto-seeds first Super Admin on startup if none exists |

## Initializing the First Super Admin

Either:
1. Set `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` in `.env` and start the server, **or**
2. Set `SUPER_ADMIN_SETUP_KEY` in `.env` and call:
   ```http
   POST /api/v1/admin/auth/bootstrap
   X-Setup-Key: <your_setup_key>
   Content-Type: application/json

   {
     "fullName": "Platform Owner",
     "email": "admin@repixel.ai",
     "password": "StrongPassword123"
   }
   ```
   This endpoint refuses requests once any `super_admin` exists.
