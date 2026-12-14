# RePixel Backend API (`repixel-server`)

A secure, modular, production-ready REST API backend for **RePixel**, an AI-powered image enhancement SaaS platform. Built with Node.js, Express (ES Modules), MongoDB Atlas + Mongoose, Redis/BullMQ, Cloudinary, Razorpay, and Nodemailer.

Serves both the **User Website** and **Admin Dashboard** (`/admin-panel` frontend) from a single shared REST API (`/api/v1`) with strict authentication, RBAC, and business-logic isolation.

## Key Features

- **Dual Authentication & Session Security**: Separate JWT secrets, refresh-token rotation with reuse detection, HttpOnly refresh cookies, CSRF protection, Google OAuth verification, email verification, and password reset flows for users and admins.
- **Role-Based & Permission-Based Admin Access Control**: `super_admin`, `admin`, `support_admin`, and `finance_admin` roles with granular permission checks on every admin endpoint.
- **Secure Image Pipeline**: Multer memory uploads validated via magic bytes (`file-type`) and image dimensions (`image-size`), stored in authenticated Cloudinary object storage with time-limited signed URLs.
- **Non-Blocking AI Job Architecture**: Redis + BullMQ background queue (with async non-blocking fallback when Redis is disabled) communicating with an external Python AI service via HMAC-signed requests (`X-AI-Signature`), automatic retry, cancellation, and automatic credit refunds on failure.
- **Atomic Credit Ledger**: Transaction-backed credit reservations, deductions, refunds, expiry enforcement, and admin adjustments preventing negative balances and duplicate charges.
- **Configurable Subscriptions & Razorpay Payments**: Dynamic plans (`Free`, `Pro`, `Premium`), server-side price/coupon calculation, HMAC payment & webhook verification, and atomic idempotent fulfillment.
- **Admin Dashboard & Analytics**: Real-time KPIs, growth/revenue/processing charts, user/image/job/model moderation, Razorpay refunds, complaints ticketing, promotions, activity audit logs, and system settings.

## Quick Start

```bash
cd repixel-server
cp .env.example .env
# Fill in your MongoDB Atlas URI, JWT secrets, Cloudinary, Razorpay, and AI service settings
npm install
npm run dev
```

Health check:
```bash
curl http://localhost:5000/api/v1/health
```

Run tests:
```bash
npm test
```

## Documentation

- [API Documentation](./API_DOCUMENTATION.md)
- [Database Schema](./DATABASE_SCHEMA.md)
- [Environment Setup](./ENVIRONMENT_SETUP.md)
- [Postman Collection](./docs/repixel-postman-collection.json)
