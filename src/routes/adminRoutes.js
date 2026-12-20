import { Router } from 'express';
import * as adminController from '../controllers/adminController.js';
import * as adminAuthController from '../controllers/adminAuthController.js';
import * as ratingController from '../controllers/ratingController.js';
import { authenticateAdmin } from '../middleware/adminAuthMiddleware.js';
import { requirePermissions } from '../middleware/roleMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import { authRateLimiter } from '../middleware/rateLimitMiddleware.js';
import { adminLoginSchema } from '../validators/authValidator.js';
import { PERMISSIONS } from '../constants/roles.js';
import {
  adjustCreditsSchema,
  adjustUserCreditsParamSchema,
  createModelSchema,
  createPlanSchema,
  createPromotionSchema,
  modelIdParamSchema,
  objectIdParamSchema,
  refundPaymentSchema,
  updateComplaintStatusSchema,
  updateImageStatusSchema,
  updateModelConfigSchema,
  updateModelSchema,
  updateModelStatusSchema,
  updatePlanSchema,
  updatePlanStatusSchema,
  updatePromotionSchema,
  updateSettingsSchema,
  updateUserStatusSchema,
} from '../validators/adminValidator.js';
import { complaintReplySchema } from '../validators/paymentValidator.js';
import {
  listRatingsQuerySchema,
  listRatingUsersQuerySchema,
  ratingIdParamSchema,
  updateRatingSchema,
} from '../validators/ratingValidator.js';

const router = Router();

router.post(
  '/login',
  authRateLimiter,
  validate(adminLoginSchema),
  adminAuthController.loginAdmin
);

router.use(authenticateAdmin);

router.get('/me', adminAuthController.getAdminProfile);
router.get('/profile', adminAuthController.getAdminProfile);

// Dashboard
router.get(
  '/dashboard/stats',
  requirePermissions(PERMISSIONS.DASHBOARD_VIEW),
  adminController.getDashboardStats
);
router.get(
  '/dashboard/charts',
  requirePermissions(PERMISSIONS.DASHBOARD_VIEW),
  adminController.getDashboardCharts
);
router.get(
  '/dashboard/recent-activity',
  requirePermissions(PERMISSIONS.DASHBOARD_VIEW),
  adminController.getRecentActivity
);

// Users
router.get('/users', requirePermissions(PERMISSIONS.USERS_VIEW), adminController.listUsers);
router.get(
  '/users/:id',
  requirePermissions(PERMISSIONS.USERS_VIEW),
  validate(objectIdParamSchema),
  adminController.getUserById
);
router.patch(
  '/users/:id/status',
  requirePermissions(PERMISSIONS.USERS_MANAGE),
  validate(updateUserStatusSchema),
  adminController.updateUserStatus
);
router.patch(
  '/users/:id/credits',
  requirePermissions(PERMISSIONS.USERS_CREDITS),
  validate(adjustUserCreditsParamSchema),
  adminController.adjustUserCredits
);
router.get(
  '/users/:id/images',
  requirePermissions(PERMISSIONS.USERS_VIEW, PERMISSIONS.IMAGES_VIEW),
  validate(objectIdParamSchema),
  adminController.getUserImages
);
router.get(
  '/users/:id/transactions',
  requirePermissions(PERMISSIONS.USERS_VIEW, PERMISSIONS.CREDITS_VIEW),
  validate(objectIdParamSchema),
  adminController.getUserTransactions
);
router.get(
  '/users/:id/subscriptions',
  requirePermissions(PERMISSIONS.USERS_VIEW, PERMISSIONS.SUBSCRIPTIONS_VIEW),
  validate(objectIdParamSchema),
  adminController.getUserSubscriptions
);

// Images
router.get('/images', requirePermissions(PERMISSIONS.IMAGES_VIEW), adminController.listImages);
router.get(
  '/images/:id',
  requirePermissions(PERMISSIONS.IMAGES_VIEW),
  validate(objectIdParamSchema),
  adminController.getImageById
);
router.patch(
  '/images/:id/status',
  requirePermissions(PERMISSIONS.IMAGES_MANAGE),
  validate(updateImageStatusSchema),
  adminController.updateImageStatus
);
router.delete(
  '/images/:id',
  requirePermissions(PERMISSIONS.IMAGES_MANAGE),
  validate(objectIdParamSchema),
  adminController.deleteImage
);

// AI Processing
router.get(
  '/processing/jobs',
  requirePermissions(PERMISSIONS.PROCESSING_VIEW),
  adminController.listProcessingJobs
);
router.get(
  '/processing/stats',
  requirePermissions(PERMISSIONS.PROCESSING_VIEW),
  adminController.getProcessingStats
);
router.get(
  '/processing/logs',
  requirePermissions(PERMISSIONS.PROCESSING_VIEW),
  adminController.getProcessingLogs
);
router.get(
  '/processing/jobs/:id',
  requirePermissions(PERMISSIONS.PROCESSING_VIEW),
  validate(objectIdParamSchema),
  adminController.getProcessingJobById
);
router.post(
  '/processing/jobs/:id/retry',
  requirePermissions(PERMISSIONS.PROCESSING_MANAGE),
  validate(objectIdParamSchema),
  adminController.adminRetryJob
);
router.post(
  '/processing/jobs/:id/cancel',
  requirePermissions(PERMISSIONS.PROCESSING_MANAGE),
  validate(objectIdParamSchema),
  adminController.adminCancelJob
);

// AI Models & AI Tools (supports both /admin/models and /admin/tools)
for (const prefix of ['/models', '/tools']) {
  router.get(
    `${prefix}/endpoints`,
    requirePermissions(PERMISSIONS.MODELS_VIEW),
    adminController.listAvailableAIEndpoints
  );
  router.get(
    prefix,
    requirePermissions(PERMISSIONS.MODELS_VIEW),
    adminController.listAIModels
  );
  router.post(
    prefix,
    requirePermissions(PERMISSIONS.MODELS_MANAGE),
    validate(createModelSchema),
    adminController.createAIModel
  );
  router.get(
    `${prefix}/:id`,
    requirePermissions(PERMISSIONS.MODELS_VIEW),
    validate(modelIdParamSchema),
    adminController.getAIModelById
  );
  router.patch(
    `${prefix}/:id`,
    requirePermissions(PERMISSIONS.MODELS_MANAGE),
    validate(updateModelSchema),
    adminController.updateAIModel
  );
  router.patch(
    `${prefix}/:id/config`,
    requirePermissions(PERMISSIONS.MODELS_MANAGE),
    validate(updateModelConfigSchema),
    adminController.updateAIModelConfig
  );
  router.patch(
    `${prefix}/:id/status`,
    requirePermissions(PERMISSIONS.MODELS_MANAGE),
    validate(updateModelStatusSchema),
    adminController.updateAIModelStatus
  );
  router.delete(
    `${prefix}/:id`,
    requirePermissions(PERMISSIONS.MODELS_MANAGE),
    validate(modelIdParamSchema),
    adminController.deleteAIModel
  );
}

// Subscriptions & Plans
router.get(
  '/subscriptions',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_VIEW),
  adminController.listSubscriptions
);
router.get(
  '/subscriptions/:id',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_VIEW),
  validate(objectIdParamSchema),
  adminController.getSubscriptionById
);
router.get(
  '/plans',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_VIEW),
  adminController.listAllPlans
);
router.post(
  '/plans',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE),
  validate(createPlanSchema),
  adminController.createPlan
);
router.patch(
  '/plans/:id',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE),
  validate(updatePlanSchema),
  adminController.updatePlan
);
router.patch(
  '/plans/:id/status',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE),
  validate(updatePlanStatusSchema),
  adminController.updatePlanStatus
);
router.delete(
  '/plans/:id',
  requirePermissions(PERMISSIONS.SUBSCRIPTIONS_MANAGE),
  validate(objectIdParamSchema),
  adminController.deletePlan
);

// Payments (revenue route placed before :id)
router.get(
  '/payments',
  requirePermissions(PERMISSIONS.PAYMENTS_VIEW),
  adminController.listPayments
);
router.get(
  '/payments/revenue',
  requirePermissions(PERMISSIONS.PAYMENTS_VIEW),
  adminController.getPaymentRevenue
);
router.get(
  '/payments/:id',
  requirePermissions(PERMISSIONS.PAYMENTS_VIEW),
  validate(objectIdParamSchema),
  adminController.getPaymentById
);
router.post(
  '/payments/:id/refund',
  requirePermissions(PERMISSIONS.PAYMENTS_REFUND),
  validate(refundPaymentSchema),
  adminController.refundPayment
);

// Credits
router.get(
  '/credits/transactions',
  requirePermissions(PERMISSIONS.CREDITS_VIEW),
  adminController.listCreditTransactions
);
router.get(
  '/credits/stats',
  requirePermissions(PERMISSIONS.CREDITS_VIEW),
  adminController.getCreditStats
);
router.post(
  '/credits/adjust',
  requirePermissions(PERMISSIONS.CREDITS_ADJUST),
  validate(adjustCreditsSchema),
  adminController.adjustCredits
);

// Analytics
router.get(
  '/analytics/users',
  requirePermissions(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getUsersAnalytics
);
router.get(
  '/analytics/revenue',
  requirePermissions(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getRevenueAnalytics
);
router.get(
  '/analytics/processing',
  requirePermissions(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getProcessingAnalytics
);
router.get(
  '/analytics/tools',
  requirePermissions(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getToolsAnalytics
);
router.get(
  '/analytics/conversion',
  requirePermissions(PERMISSIONS.ANALYTICS_VIEW),
  adminController.getConversionAnalytics
);

// Complaints
router.get(
  '/complaints',
  requirePermissions(PERMISSIONS.COMPLAINTS_VIEW),
  adminController.listComplaints
);
router.get(
  '/complaints/:id',
  requirePermissions(PERMISSIONS.COMPLAINTS_VIEW),
  validate(objectIdParamSchema),
  adminController.getComplaintById
);
router.patch(
  '/complaints/:id/status',
  requirePermissions(PERMISSIONS.COMPLAINTS_MANAGE),
  validate(updateComplaintStatusSchema),
  adminController.updateComplaintStatus
);
router.post(
  '/complaints/:id/reply',
  requirePermissions(PERMISSIONS.COMPLAINTS_MANAGE),
  validate({ ...objectIdParamSchema, ...complaintReplySchema }),
  adminController.replyToComplaint
);

// Promotions
router.get(
  '/promotions',
  requirePermissions(PERMISSIONS.PROMOTIONS_VIEW),
  adminController.listPromotions
);
router.post(
  '/promotions',
  requirePermissions(PERMISSIONS.PROMOTIONS_MANAGE),
  validate(createPromotionSchema),
  adminController.createPromotion
);
router.patch(
  '/promotions/:id',
  requirePermissions(PERMISSIONS.PROMOTIONS_MANAGE),
  validate(updatePromotionSchema),
  adminController.updatePromotion
);
router.delete(
  '/promotions/:id',
  requirePermissions(PERMISSIONS.PROMOTIONS_MANAGE),
  validate(objectIdParamSchema),
  adminController.deletePromotion
);

// Ratings & Reviews
router.get(
  '/ratings',
  requirePermissions(PERMISSIONS.RATINGS_VIEW),
  validate(listRatingsQuerySchema),
  ratingController.adminListRatings
);
router.get(
  '/ratings/users',
  requirePermissions(PERMISSIONS.RATINGS_VIEW),
  validate(listRatingUsersQuerySchema),
  ratingController.adminListRatingsByUser
);
router.get(
  '/ratings/:id',
  requirePermissions(PERMISSIONS.RATINGS_VIEW),
  validate(ratingIdParamSchema),
  ratingController.adminGetRatingById
);
router.patch(
  '/ratings/:id',
  requirePermissions(PERMISSIONS.RATINGS_MANAGE),
  validate(updateRatingSchema),
  ratingController.adminUpdateRating
);
router.delete(
  '/ratings/:id',
  requirePermissions(PERMISSIONS.RATINGS_MANAGE),
  validate(ratingIdParamSchema),
  ratingController.adminDeleteRating
);

// Activity Logs
router.get(
  '/activity-logs',
  requirePermissions(PERMISSIONS.LOGS_VIEW),
  adminController.listActivityLogs
);
router.get(
  '/activity-logs/:id',
  requirePermissions(PERMISSIONS.LOGS_VIEW),
  validate(objectIdParamSchema),
  adminController.getActivityLogById
);

// Settings
router.get(
  '/settings',
  requirePermissions(PERMISSIONS.SETTINGS_VIEW),
  adminController.getSettings
);
router.patch(
  '/settings',
  requirePermissions(PERMISSIONS.SETTINGS_MANAGE),
  validate(updateSettingsSchema),
  adminController.updateSettings
);

export default router;
