import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import * as creditService from '../services/creditService.js';
import SystemSetting from '../models/SystemSetting.js';
import { DEFAULT_TOOL_CREDITS } from '../constants/creditRules.js';

export const getBalance = asyncHandler(async (req, res) => {
  const summary = await creditService.getUserCreditSummary(req.user._id);
  return ApiResponse.ok(res, 'Credit balance fetched successfully', summary);
});

export const getTransactions = asyncHandler(async (req, res) => {
  const history = await creditService.getUserCreditTransactions(req.user._id, req.query);
  return ApiResponse.ok(res, 'Credit transactions fetched successfully', history);
});

export const getCreditRules = asyncHandler(async (_req, res) => {
  const setting = await SystemSetting.findOne({ key: 'toolCreditCosts' }).lean();
  const toolCreditCosts = setting?.value || DEFAULT_TOOL_CREDITS;
  return ApiResponse.ok(res, 'Credit rules fetched successfully', { toolCreditCosts });
});
