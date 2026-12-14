import { Router } from 'express';
import * as subscriptionController from '../controllers/subscriptionController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  cancelSubscriptionSchema,
  subscribePlanSchema,
} from '../validators/paymentValidator.js';

const router = Router();

router.get('/plans', subscriptionController.listPlans);

router.use(authenticateUser);
router.get('/current', subscriptionController.getCurrentSubscription);
router.get('/history', subscriptionController.getSubscriptionHistory);
router.post(
  '/activate-free',
  validate(subscribePlanSchema),
  subscriptionController.activateFreePlan
);
router.post(
  '/cancel',
  validate(cancelSubscriptionSchema),
  subscriptionController.cancelSubscription
);

export default router;
