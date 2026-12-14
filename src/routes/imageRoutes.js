import { Router } from 'express';
import * as imageController from '../controllers/imageController.js';
import * as processingController from '../controllers/processingController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import {
  optionalSingleImageUpload,
  uploadSingleImage,
} from '../middleware/uploadMiddleware.js';
import { uploadRateLimiter } from '../middleware/rateLimitMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  imageIdParamSchema,
  jobIdParamSchema,
  listImagesQuerySchema,
  listJobsQuerySchema,
  toolParamSchema,
} from '../validators/imageValidator.js';

const router = Router();

router.use(authenticateUser);

router.post('/upload', uploadRateLimiter, uploadSingleImage, imageController.uploadImage);
router.post(
  '/process/:tool',
  uploadRateLimiter,
  validate(toolParamSchema),
  optionalSingleImageUpload,
  processingController.processImageWithTool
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

router.get('/', validate(listImagesQuerySchema), imageController.listImages);
router.get('/:id', validate(imageIdParamSchema), imageController.getImageById);
router.get('/:id/download', validate(imageIdParamSchema), imageController.getDownloadUrl);
router.delete('/:id', validate(imageIdParamSchema), imageController.deleteImage);

export default router;
