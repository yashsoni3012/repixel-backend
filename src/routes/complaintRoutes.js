import { Router } from 'express';
import * as complaintController from '../controllers/complaintController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  complaintReplySchema,
  createComplaintSchema,
} from '../validators/paymentValidator.js';
import { idParamSchema } from '../validators/authValidator.js';

const router = Router();

router.use(authenticateUser);

router.post('/', validate(createComplaintSchema), complaintController.createComplaint);
router.get('/', complaintController.listUserComplaints);
router.get('/:id', validate(idParamSchema), complaintController.getUserComplaintById);
router.post(
  '/:id/reply',
  validate({ ...idParamSchema, ...complaintReplySchema }),
  complaintController.replyToComplaint
);

export default router;
