import { Router } from 'express';
import * as authController from '../controllers/authController.js';
import { validate } from '../middleware/validateMiddleware.js';
import { authRateLimiter } from '../middleware/rateLimitMiddleware.js';
import {
  authenticateUser,
  verifyCsrfForCookies,
  verifyLogoutCsrf,
} from '../middleware/authMiddleware.js';
import {
  forgotPasswordSchema,
  googleAuthSchema,
  loginSchema,
  registerSchema,
  resendVerificationSchema,
  resetPasswordSchema,
  verifyEmailSchema,
} from '../validators/authValidator.js';

const router = Router();

router.post('/register', authRateLimiter, validate(registerSchema), authController.register);
router.post('/login', authRateLimiter, validate(loginSchema), authController.login);
router.get('/me', authenticateUser, authController.getMe);
router.get('/google', authRateLimiter, authController.googleRedirect);
router.get('/google/redirect', authRateLimiter, authController.googleRedirect);
router.get('/google/callback', authRateLimiter, authController.googleCallback);
router.post('/google', authRateLimiter, validate(googleAuthSchema), authController.googleLogin);
router.post(
  '/refresh-token',
  verifyCsrfForCookies('repixel_refresh'),
  authController.refreshToken
);
router.post(
  '/logout',
  verifyLogoutCsrf('repixel_refresh'),
  authController.logout
);
router.post('/verify-email', validate(verifyEmailSchema), authController.verifyEmail);
router.post(
  '/resend-verification',
  authRateLimiter,
  validate(resendVerificationSchema),
  authController.resendVerification
);
router.post(
  '/forgot-password',
  authRateLimiter,
  validate(forgotPasswordSchema),
  authController.forgotPassword
);
router.post(
  '/reset-password',
  authRateLimiter,
  validate(resetPasswordSchema),
  authController.resetPassword
);

export default router;
