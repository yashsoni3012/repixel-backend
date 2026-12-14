import { Router } from 'express';
import * as userController from '../controllers/userController.js';
import * as imageController from '../controllers/imageController.js';
import * as processingController from '../controllers/processingController.js';
import * as paymentController from '../controllers/paymentController.js';
import * as creditController from '../controllers/creditController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  changePasswordSchema,
  deleteAccountSchema,
  updateProfileSchema,
} from '../validators/authValidator.js';
import {
  imageIdParamSchema,
  jobIdParamSchema,
  listImagesQuerySchema,
  listJobsQuerySchema,
} from '../validators/imageValidator.js';

const router = Router();

router.use(authenticateUser);

router.get('/dashboard', userController.getDashboard);
router.get('/profile', userController.getProfile);
router.patch('/profile', validate(updateProfileSchema), userController.updateProfile);
router.patch(
  '/change-password',
  validate(changePasswordSchema),
  userController.changePassword
);
router.delete('/account', validate(deleteAccountSchema), userController.deleteAccount);
router.get('/credits', userController.getCredits);
router.get('/transactions', creditController.getTransactions);
router.get('/subscription', userController.getSubscription);
router.get('/payments', paymentController.getPaymentHistory);
router.get('/activity', userController.getActivity);

router.get('/images', validate(listImagesQuerySchema), imageController.listImages);
router.get('/images/:id', validate(imageIdParamSchema), imageController.getImageById);
router.get(
  '/images/:id/download',
  validate(imageIdParamSchema),
  imageController.getDownloadUrl
);
router.delete('/images/:id', validate(imageIdParamSchema), imageController.deleteImage);

router.get('/jobs', validate(listJobsQuerySchema), processingController.listUserJobs);
router.get('/jobs/:id', validate(jobIdParamSchema), processingController.getJobById);

export default router;
