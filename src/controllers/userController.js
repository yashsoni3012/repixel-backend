import User from '../models/User.js';
import Subscription from '../models/Subscription.js';
import ActivityLog from '../models/ActivityLog.js';
import ApiResponse from '../utils/ApiResponse.js';
import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';
import {
  getAccessCookieOptions,
  getCsrfCookieOptions,
  getRefreshCookieOptions,
} from '../utils/generateToken.js';
import * as authService from '../services/authService.js';
import * as creditService from '../services/creditService.js';
import { getUserDashboardData } from '../services/userDashboardService.js';

export const getDashboard = asyncHandler(async (req, res) => {
  const dashboard = await getUserDashboardData(req.user?._id);
  return ApiResponse.ok(res, 'Dashboard data fetched successfully', dashboard);
});

export const getProfile = asyncHandler(async (req, res) => {
  const user = await authService.getAuthenticatedUserById(req.user._id);
  return ApiResponse.ok(res, 'User profile fetched successfully', { user });
});

export const updateProfile = asyncHandler(async (req, res) => {
  const updates = {};
  if (req.body.fullName !== undefined) {
    updates.fullName = req.body.fullName;
  }
  if (req.body.profileImageUrl !== undefined) {
    updates['profileImage.url'] = req.body.profileImageUrl || null;
  }

  const user = await User.findByIdAndUpdate(
    req.user._id,
    { $set: updates },
    { new: true, runValidators: true }
  );

  if (!user) {
    throw ApiError.notFound('User not found');
  }

  return ApiResponse.ok(res, 'Profile updated successfully', {
    user: authService.formatSafeUser(user),
  });
});

export const changePassword = asyncHandler(async (req, res) => {
  await authService.changeUserPassword(req.user._id, req.body, {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  return ApiResponse.ok(res, 'Password changed successfully. Please log in again.', null);
});

export const deleteAccount = asyncHandler(async (req, res) => {
  await authService.deleteUserAccount(req.user._id, req.body, {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  });
  res.clearCookie('repixel_access', { ...getAccessCookieOptions(false), maxAge: undefined });
  res.clearCookie('repixel_refresh', { ...getRefreshCookieOptions(false), maxAge: undefined });
  res.clearCookie('repixel_csrf', { ...getCsrfCookieOptions(), maxAge: undefined });
  return ApiResponse.ok(res, 'Account deleted successfully', null);
});

export const getCredits = asyncHandler(async (req, res) => {
  const summary = await creditService.getUserCreditSummary(req.user._id);
  const history = await creditService.getUserCreditTransactions(req.user._id, req.query);

  return ApiResponse.ok(res, 'User credit summary fetched successfully', {
    ...summary,
    recentTransactions: history.items,
    pagination: history.pagination,
  });
});

export const getSubscription = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { user: req.user._id };

  const [activeSubscription, historyDocs, total] = await Promise.all([
    Subscription.findOne({ user: req.user._id, status: 'active' })
      .populate('plan')
      .sort({ createdAt: -1 })
      .lean(),
    Subscription.find(filter).populate('plan').sort(sort).skip(skip).limit(limit).lean(),
    Subscription.countDocuments(filter),
  ]);

  const paginated = buildPaginatedResult(historyDocs, total, page, limit);
  return ApiResponse.ok(res, 'User subscription fetched successfully', {
    activeSubscription,
    history: paginated.items,
    pagination: paginated.pagination,
  });
});

export const getActivity = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { actorType: 'user', actorId: req.user._id };

  const [items, total] = await Promise.all([
    ActivityLog.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    ActivityLog.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'User activity fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});
