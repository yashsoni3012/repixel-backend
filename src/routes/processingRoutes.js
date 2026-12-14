import { Router } from 'express';
import * as processingController from '../controllers/processingController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { optionalSingleImageUpload } from '../middleware/uploadMiddleware.js';
import { uploadRateLimiter } from '../middleware/rateLimitMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createProcessingJobSchema,
  jobIdParamSchema,
  listJobsQuerySchema,
  toolParamSchema,
} from '../validators/imageValidator.js';

const router = Router();

router.get('/tools', processingController.listAvailableTools);

router.use(authenticateUser);

router.post(
  '/process/:tool',
  uploadRateLimiter,
  validate(toolParamSchema),
  optionalSingleImageUpload,
  processingController.processImageWithTool
);
router.post(
  '/jobs',
  validate(createProcessingJobSchema),
  processingController.createProcessingJob
);
router.get('/jobs', validate(listJobsQuerySchema), processingController.listUserJobs);
router.get('/jobs/:id', validate(jobIdParamSchema), processingController.getJobById);
router.post(
  '/jobs/:id/cancel',
  validate(jobIdParamSchema),
  processingController.cancelJob
);
router.post(
  '/jobs/:id/retry',
  validate(jobIdParamSchema),
  processingController.retryJob
);

export default router;
