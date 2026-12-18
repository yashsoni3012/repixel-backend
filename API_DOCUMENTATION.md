# RePixel REST API Documentation

Base URL: `/api/v1`

## Standard Response Envelopes

### Success
```json
{
  "success": true,
  "message": "Operation completed successfully",
  "data": {}
}
```

### Error / Validation Error
```json
{
  "success": false,
  "message": "Validation failed",
  "errors": [
    {
      "field": "email",
      "message": "Valid email is required"
    }
  ]
}
```

---

## 1. Health

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/health` | Public | Server, MongoDB, and BullMQ readiness check |

## 2. User Authentication (`/api/v1/auth`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/auth/register` | Public | Register user, grant initial free credits, issue tokens & verification email |
| `POST` | `/auth/login` | Public | Login with email & password |
| `GET` | `/auth/me` | User JWT / Cookie | Fetch current authenticated user profile from MongoDB |
| `GET` | `/auth/google` | Public | Initiate Google OAuth2 redirect flow (`?redirect=...`) |
| `GET` | `/auth/google/redirect` | Public | Alias to initiate Google OAuth2 redirect flow (`?redirect=...`) |
| `GET` | `/auth/google/callback` | Public | Google OAuth2 callback; verifies state, exchanges code, sets HttpOnly cookies, redirects to frontend |
| `POST` | `/auth/google` | Public | Authenticate via Google OAuth `idToken` |
| `POST` | `/auth/refresh-token` | Cookie + CSRF | Rotate HttpOnly refresh token and issue new access token |
| `POST` | `/auth/logout` | Cookie + CSRF | Revoke current refresh token and clear cookies |
| `POST` | `/auth/verify-email` | Public | Verify email using verification token |
| `POST` | `/auth/resend-verification` | Public | Resend verification email |
| `POST` | `/auth/forgot-password` | Public | Request password reset email |
| `POST` | `/auth/reset-password` | Public | Reset password and revoke all active sessions |

## 3. User Management (`/api/v1/user` and `/api/v1/users`) — Bearer User JWT or Cookie

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `GET` | `/user/dashboard` | Get aggregated user dashboard (profile, credits, processing stats, subscription, recent activity & images) |
| `GET` | `/user/images`, `/users/images` | List authenticated user's uploaded & processed images |
| `GET` | `/user/jobs`, `/users/jobs` | List authenticated user's AI processing jobs |
| `GET` | `/user/payments`, `/users/payments` | List authenticated user's payment history |
| `GET` | `/user/transactions`, `/users/transactions` | List authenticated user's credit transaction ledger |
| `GET` | `/users/profile` | Get authenticated user profile & active subscription |
| `PATCH` | `/users/profile` | Update `fullName` or `profileImageUrl` |
| `PATCH` | `/users/change-password` | Change password and invalidate existing sessions |
| `DELETE` | `/users/account` | Soft-delete/anonymize account (requires `confirmation: "DELETE"`) |
| `GET` | `/users/credits` | Get credit balance summary & recent transactions |
| `GET` | `/users/subscription` | Get active subscription & subscription history |
| `GET` | `/users/activity` | Get paginated user activity log |

## 4. Images (`/api/v1/images`) — Bearer User JWT

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/images/upload` | Multipart upload (`image` or `file` field; JPEG/JPG/PNG/WebP verified by magic bytes & dimensions) |
| `POST` | `/images/process/:tool` | Upload & process (multipart) or process existing `imageId` (JSON) for `:tool` (`upscale`, `color-enhance`, `restore`) |
| `GET` | `/images/jobs` | List user's processing jobs |
| `GET` | `/images/jobs/:id` | Get processing job status & signed output URL |
| `POST` | `/images/jobs/:id/cancel` | Cancel queued job & refund credits |
| `POST` | `/images/jobs/:id/retry` | Retry failed job |
| `GET` | `/images` | List user images (paginated, filterable by `kind`, `status`) |
| `GET` | `/images/:id` | Get image metadata & signed URL (owner only) |
| `GET` | `/images/:id/download` | Generate short-lived signed download URL |
| `DELETE` | `/images/:id` | Delete cloud storage asset & mark image deleted |

## 5. AI Processing (`/api/v1/processing`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/processing/tools` | Public | List enabled AI tools and server-side credit costs |
| `POST` | `/processing/jobs` | User JWT | Reserve credits & queue AI processing job (`image_upscaling`, `color_enhancement`, `old_photo_restoration`) |
| `GET` | `/processing/jobs` | User JWT | List user's processing jobs |
| `GET` | `/processing/jobs/:id` | User JWT | Get job status, dimensions, upscale factor, duration, errors, and output image signed URL |
| `POST` | `/processing/jobs/:id/cancel` | User JWT | Cancel a `queued` job, delete temporary original, and refund credits |
| `POST` | `/processing/jobs/:id/retry` | User JWT | Retry a `failed` job |

### Image Upscaler (`POST /api/v1/images/process/upscale`)
- **Models:** Official `RealESRGAN_x2plus` (native `2x`) and `RealESRGAN_x4plus` (native `4x`).
- **Input:** Multipart (`image` or `file`; JPEG/JPG/PNG/WebP) or JSON `{ imageId }`, plus `scale` / `upscaleFactor` (`2` or `4`, default `2`). Optional `outputFormat` (`png`, `jpeg`, `webp`).
- **Response (`201` sync / `201` async queued):**
  - `job`, `status`, `outputImage`, `processedImageUrl`, `outputUrl`, `resultUrl`
  - `originalDimensions: { width, height }`
  - `enhancedDimensions: { width, height }`
  - `upscaleFactor: 2 | 4`
  - `processingDurationMs`, `durationMs`, `resolution`
  - `error` (on failure: `{ code, message, retryable }`, sanitized of internal filesystem paths)
- **Privacy & Storage:** Direct uploads are stored in Cloudinary temporary folder (`repixel/temp`) with `isTemporary: true` and `expiresAt`, and automatically deleted after completion, permanent failure, cancellation, or TTL expiry (`TEMP_STORAGE_TTL_MINUTES`).

### Color Enhancement (`POST /api/v1/images/process/color-enhance`)
- **Engine:** Adaptive color-space-aware LAB/HSV/YCrCb OpenCV pipeline (zero research-only or non-commercial weights; preserves original dimensions — never upscales).
- **Input:** Multipart (`image` or `file`; JPEG/JPG/PNG/WebP) or JSON `{ imageId }`, plus `mode` / `enhancementMode` (`natural`, `vibrant`, `auto`; default `auto`), optional `strength` (`0–100`), optional `outputFormat` (`png`, `jpeg`, `webp`).
- **Response (`201` sync / `201` async queued):**
  - `job`, `status`, `outputImage`, `processedImageUrl`, `outputUrl`, `resultUrl`
  - `enhancementMode: "natural" | "vibrant" | "auto"`
  - `originalDimensions: { width, height }`
  - `enhancedDimensions: { width, height }` (always identical to original)
  - `processingDurationMs`, `durationMs`, `error` (sanitized on failure)

## 6. Credits & Subscriptions

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/credits/rules` | Public | View server-configured tool credit costs |
| `GET` | `/credits/balance` | User JWT | Get available & reserved credit balance |
| `GET` | `/credits/transactions` | User JWT | Paginated credit ledger |
| `GET` | `/subscriptions/plans` | Public | List active subscription plans |
| `GET` | `/subscriptions/current` | User JWT | Get active subscription |
| `GET` | `/subscriptions/history` | User JWT | Get past and current subscriptions |
| `POST` | `/subscriptions/activate-free` | User JWT | Activate a zero-cost plan (`price === 0`) |
| `POST` | `/subscriptions/cancel` | User JWT | Cancel active subscription |

## 7. Razorpay Payments (`/api/v1/payments`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/payments/orders` | User JWT | Create Razorpay order (`purpose`: `subscription` or `credits`, optional `couponCode`) |
| `POST` | `/payments/verify` | User JWT | Verify Razorpay HMAC signature, amount/currency, and fulfill atomically |
| `POST` | `/payments/failure` | User JWT | Record failed checkout attempt |
| `POST` | `/payments/webhook` | Razorpay HMAC | Idempotent webhook handler (`payment.captured`, `payment.failed`, `refund.processed`) |
| `GET` | `/payments/history` | User JWT | List user payments |
| `GET` | `/payments/:id` | User JWT | Get payment details |

## 8. Complaints (`/api/v1/complaints`) — Bearer User JWT

| Method | Endpoint | Description |
| :--- | :--- | :--- |
| `POST` | `/complaints` | Submit support/billing/processing complaint |
| `GET` | `/complaints` | List user complaints |
| `GET` | `/complaints/:id` | Get complaint thread |
| `POST` | `/complaints/:id/reply` | Reply to complaint |

## 9. Admin Authentication (`/api/v1/admin/auth`)

| Method | Endpoint | Auth | Description |
| :--- | :--- | :--- | :--- |
| `POST` | `/admin/auth/bootstrap` | `X-Setup-Key` | One-time Super Admin bootstrap when none exists |
| `POST` | `/admin/auth/login` | Public | Admin login (separate JWT secrets) |
| `POST` | `/admin/auth/refresh` | Cookie + CSRF | Rotate admin refresh token |
| `POST` | `/admin/auth/logout` | Cookie + CSRF | Logout admin session |
| `GET` | `/admin/auth/profile` | Admin JWT | Get admin profile & effective permissions |
| `PATCH` | `/admin/auth/change-password` | Admin JWT | Change admin password |
| `POST` | `/admin/auth/admins` | Super Admin | Create additional admin account |

## 10. Admin Dashboard & Operations (`/api/v1/admin`) — Bearer Admin JWT + RBAC

- **Dashboard**: `GET /dashboard/stats`, `GET /dashboard/charts`, `GET /dashboard/recent-activity`
- **Users**: `GET /users`, `GET /users/:id`, `PATCH /users/:id/status`, `PATCH /users/:id/credits`, `GET /users/:id/images`, `GET /users/:id/transactions`, `GET /users/:id/subscriptions`
- **Images**: `GET /images`, `GET /images/:id`, `PATCH /images/:id/status`, `DELETE /images/:id`
- **Processing**: `GET /processing/jobs`, `GET /processing/jobs/:id`, `GET /processing/stats`, `GET /processing/logs`, `POST /processing/jobs/:id/retry`, `POST /processing/jobs/:id/cancel`
- **AI Models**: `GET /models`, `GET /models/:id`, `PATCH /models/:id/config`
- **Subscriptions & Plans**: `GET /subscriptions`, `GET /subscriptions/:id`, `GET /plans`, `POST /plans`, `PATCH /plans/:id`, `PATCH /plans/:id/status`
- **Payments**: `GET /payments`, `GET /payments/revenue`, `GET /payments/:id`, `POST /payments/:id/refund`
- **Credits**: `GET /credits/transactions`, `GET /credits/stats`, `POST /credits/adjust`
- **Analytics**: `GET /analytics/users`, `GET /analytics/revenue`, `GET /analytics/processing`, `GET /analytics/tools`, `GET /analytics/conversion`
- **Complaints**: `GET /complaints`, `GET /complaints/:id`, `PATCH /complaints/:id/status`, `POST /complaints/:id/reply`
- **Promotions**: `GET /promotions`, `POST /promotions`, `PATCH /promotions/:id`, `DELETE /promotions/:id`
- **Activity Logs**: `GET /activity-logs`, `GET /activity-logs/:id`
- **Settings**: `GET /settings`, `PATCH /settings`
