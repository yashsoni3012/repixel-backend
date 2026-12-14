# RePixel Database Schema (MongoDB + Mongoose)

All collections enable Mongoose `{ timestamps: true }` (`createdAt`, `updatedAt`) and strip internal `__v` and sensitive credential fields during JSON serialization.

## Core Collections

### 1. `users` (`User`)
- **Fields**: `fullName`, `email` (unique), `passwordHash` (`select: false`), `authProvider` (`local` | `google`), `googleId` (unique sparse, `select: false`), `profileImage` (`url`, `publicId`), `isEmailVerified`, verification & password reset token hashes (`select: false`), `status` (`active` | `suspended` | `banned` | `deleted`), `credits` (`>= 0`), `reservedCredits` (`>= 0`), `creditsExpireAt`, `subscription` (`ObjectId -> Subscription`), `lastLoginAt`, `tokenVersion`, `deletedAt`.
- **Indexes**: `email` (unique), `googleId` (unique sparse), `{ createdAt: -1 }`, `{ status: 1, createdAt: -1 }`, `{ lastLoginAt: -1 }`.

### 2. `admins` (`Admin`)
- **Fields**: `fullName`, `email` (unique), `passwordHash` (`select: false`), `role` (`super_admin` | `admin` | `support_admin` | `finance_admin`), `permissions[]`, `isActive`, `lastLoginAt`, `createdBy` (`ObjectId -> Admin`), `tokenVersion`.
- **Indexes**: `email` (unique), `{ role: 1, isActive: 1 }`.

### 3. `refreshtokens` (`RefreshToken`)
- **Fields**: `tokenId` (unique), `tokenHash` (unique), `subjectType` (`user` | `admin`), `subjectId`, `subjectModel` (`User` | `Admin`), `familyId`, `expiresAt` (TTL index), `revokedAt`, `revokedReason`, `replacedByTokenId`, `userAgent`, `ipAddress`.
- **Indexes**: `tokenId`, `tokenHash`, `expiresAt` (TTL `expireAfterSeconds: 0`), `{ subjectType: 1, subjectId: 1, revokedAt: 1 }`.

### 4. `images` (`Image`)
- **Fields**: `user` (`ObjectId -> User`), `kind` (`original` | `processed`), `parentImage` (`ObjectId -> Image`), `processingJob` (`ObjectId -> ProcessingJob`), `originalFileName`, `storageProvider` (`cloudinary` | `s3`), `storageKey` (unique), `secureUrl`, `resourceType`, `accessType`, `metadata` (`width`, `height`, `format`, `mimeType`, `sizeBytes`), `status` (`active` | `flagged` | `removed` | `deleted`), `moderationReason`, `deletedAt`.
- **Indexes**: `storageKey` (unique), `{ user: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`.

### 5. `processingjobs` (`ProcessingJob`)
- **Fields**: `user`, `originalImage`, `outputImage`, `toolName` (`image_enhancement` | `image_upscaling` | `old_photo_restoration` | `face_restoration` | `background_removal`), `modelName`, `settings`, `status` (`queued` | `processing` | `completed` | `failed` | `cancelled`), `queueJobId`, `queuePosition`, `attempts`, `maxAttempts`, `startedAt`, `completedAt`, `processingDurationMs`, `error` (`code`, `message`, `retryable`), `creditsReserved`, `creditsConsumed`, `creditsRefunded`, `cancelledBy`.
- **Indexes**: `{ user: 1, createdAt: -1 }`, `{ status: 1, createdAt: -1 }`, `{ toolName: 1, status: 1 }`.

### 6. `credittransactions` (`CreditTransaction`)
- **Fields**: `user`, `type` (`initial_bonus` | `reservation` | `deduction` | `refund` | `bonus` | `subscription_grant` | `purchase` | `admin_adjustment` | `expiry`), `amount`, `balanceBefore`, `balanceAfter`, `description`, `idempotencyKey` (unique sparse), `referenceType`, `referenceId`, `performedByAdmin`, `expiresAt`, `metadata`.
- **Indexes**: `idempotencyKey` (unique sparse), `{ user: 1, createdAt: -1 }`, `{ type: 1, createdAt: -1 }`, `{ referenceType: 1, referenceId: 1 }`.

### 7. `subscriptionplans` (`SubscriptionPlan`)
- **Fields**: `name`, `slug` (unique), `description`, `price`, `currency`, `billingCycle`, `durationDays`, `monthlyCredits`, `maxUploadSizeMb`, `features[]`, `allowedTools[]`, `priorityQueue`, `isActive`, `sortOrder`.

### 8. `subscriptions` (`Subscription`)
- **Fields**: `user`, `plan`, `status` (`active` | `cancelled` | `expired` | `pending` | `paused`), `startDate`, `endDate`, `autoRenew`, `cancelledAt`, `cancellationReason`, `creditsGranted`, `lastPayment`.

### 9. `payments` (`Payment`)
- **Fields**: `user`, `purpose` (`subscription` | `credits`), `plan`, `subscription`, `coupon`, `creditsPurchased`, `originalAmount`, `discountAmount`, `amount`, `amountPaise`, `currency`, `razorpayOrderId` (unique), `razorpayPaymentId` (unique sparse), `razorpaySignature` (`select: false`), `status` (`created` | `authorized` | `captured` | `failed` | `refunded` | `partially_refunded`), `fulfilled`, `fulfilledAt`, `failureReason`, `refund` (`razorpayRefundId`, `amount`, `status`, `reason`, `refundedAt`, `initiatedBy`), `webhookEventsProcessed[]`, `receipt`, `metadata`.

### 10. `complaints` (`Complaint`)
- **Fields**: `user`, `subject`, `description`, `category`, `priority`, `status` (`open` | `in_progress` | `resolved` | `closed`), `relatedJob`, `relatedPayment`, `assignedAdmin`, `replies[]`, `resolvedAt`.

### 11. `coupons` (`Coupon`)
- **Fields**: `code` (unique uppercase), `description`, `discountType` (`percentage` | `fixed`), `discountValue`, `maxDiscountAmount`, `minOrderAmount`, `applicableTo`, `usageLimit`, `usedCount`, `perUserLimit`, `startsAt`, `expiresAt`, `isActive`, `createdBy`.

### 12. `activitylogs` (`ActivityLog`)
- **Fields**: `actorType` (`user` | `admin` | `system` | `webhook`), `actorId`, `action`, `resourceType`, `resourceId`, `status`, `ipAddress`, `userAgent`, `details`.

### Supporting Config Collections
- `aimodels` (`AIModel`): Persists enabled status, endpoint path, credit cost, timeout, max resolution, and default settings per AI tool.
- `systemsettings` (`SystemSetting`): Persists platform-wide configurable settings (`initialFreeCredits`, `creditPackPricePerCreditInr`, `toolCreditCosts`, `maintenanceMode`, `allowNewRegistrations`, `maxUploadSizeMb`).

## Transaction & Replica Set Behavior
`src/config/db.js` detects replica-set/Atlas support via `{ hello: 1 }`. Multi-document operations (credit reservations, Razorpay fulfillment, registration credit grants) execute inside ACID MongoDB sessions when replica sets are available (e.g., MongoDB Atlas) and gracefully execute atomic conditional single-document updates (`credits: { $gte: amount }`, `fulfilled: false`) on standalone local MongoDB instances.
