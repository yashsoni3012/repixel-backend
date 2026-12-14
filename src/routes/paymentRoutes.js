import { Router } from 'express';
import * as paymentController from '../controllers/paymentController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { paymentRateLimiter } from '../middleware/rateLimitMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createOrderSchema,
  paymentFailureSchema,
  verifyPaymentSchema,
} from '../validators/paymentValidator.js';
import { idParamSchema } from '../validators/authValidator.js';

const router = Router();

// Razorpay server-to-server webhook uses HMAC signature verification (no user JWT)
router.post('/webhook', paymentController.razorpayWebhook);

router.use(authenticateUser);

router.post(
  '/orders',
  paymentRateLimiter,
  validate(createOrderSchema),
  paymentController.createOrder
);
router.post(
  '/verify',
  paymentRateLimiter,
  validate(verifyPaymentSchema),
  paymentController.verifyPayment
);
router.post(
  '/failure',
  validate(paymentFailureSchema),
  paymentController.reportFailure
);
router.get('/history', paymentController.getPaymentHistory);
router.get('/:id', validate(idParamSchema), paymentController.getPaymentById);

export default router;
