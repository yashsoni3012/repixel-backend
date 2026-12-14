import { Router } from 'express';
import * as adminAuthController from '../controllers/adminAuthController.js';
import { authenticateAdmin } from '../middleware/adminAuthMiddleware.js';
import { requireRoles } from '../middleware/roleMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import { authRateLimiter } from '../middleware/rateLimitMiddleware.js';
import { verifyCsrfForCookies, verifyLogoutCsrf } from '../middleware/authMiddleware.js';
import { ADMIN_ROLES } from '../constants/roles.js';
import {
  adminLoginSchema,
  bootstrapSuperAdminSchema,
  changePasswordSchema,
  createAdminSchema,
} from '../validators/authValidator.js';

const router = Router();

router.post(
  '/bootstrap',
  authRateLimiter,
  validate(bootstrapSuperAdminSchema),
  adminAuthController.bootstrapSuperAdmin
);
router.post(
  '/login',
  authRateLimiter,
  validate(adminLoginSchema),
  adminAuthController.loginAdmin
);
router.post(
  '/refresh',
  verifyCsrfForCookies('repixel_admin_refresh'),
  adminAuthController.refreshAdminSession
);
router.post(
  '/refresh-token',
  verifyCsrfForCookies('repixel_admin_refresh'),
  adminAuthController.refreshAdminSession
);
router.post(
  '/logout',
  verifyLogoutCsrf('repixel_admin_refresh'),
  adminAuthController.logoutAdmin
);

router.use(authenticateAdmin);

router.get('/me', adminAuthController.getAdminProfile);
router.get('/profile', adminAuthController.getAdminProfile);
router.patch(
  '/change-password',
  validate(changePasswordSchema),
  adminAuthController.changeAdminPassword
);
router.post(
  '/admins',
  requireRoles(ADMIN_ROLES.SUPER_ADMIN),
  validate(createAdminSchema),
  adminAuthController.createAdmin
);

export default router;
