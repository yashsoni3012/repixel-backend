import { Router } from 'express';
import * as creditController from '../controllers/creditController.js';
import { authenticateUser } from '../middleware/authMiddleware.js';

const router = Router();

router.get('/rules', creditController.getCreditRules);

router.use(authenticateUser);
router.get('/balance', creditController.getBalance);
router.get('/transactions', creditController.getTransactions);

export default router;
