import { Router } from 'express';
import * as ratingController from '../controllers/ratingController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validateMiddleware.js';
import {
  createRatingSchema,
  listRatingsQuerySchema,
  ratingIdParamSchema,
  updateRatingSchema,
} from '../validators/ratingValidator.js';

const router = Router();

// Public aggregate summary (no user PII)
router.get('/summary', ratingController.getPublicSummary);

// Authenticated user endpoints
router.use(authenticateUser);

router.post('/', validate(createRatingSchema), ratingController.createUserRating);
router.get('/me', validate(listRatingsQuerySchema), ratingController.listUserRatings);
router.get('/my', validate(listRatingsQuerySchema), ratingController.listUserRatings);
router.patch('/:id', validate(updateRatingSchema), ratingController.updateUserRating);
router.delete('/:id', validate(ratingIdParamSchema), ratingController.rejectUserRatingDelete);

export default router;
