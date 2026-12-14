import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import * as subscriptionService from '../services/subscriptionService.js';

export const listPlans = asyncHandler(async (req, res) => {
  const result = await subscriptionService.listActivePlans(req.query);
  return ApiResponse.ok(res, 'Subscription plans fetched successfully', result);
});

export const getCurrentSubscription = asyncHandler(async (req, res) => {
  const { active } = await subscriptionService.getUserSubscriptionStatus(req.user._id);
  return ApiResponse.ok(res, 'Current subscription fetched successfully', {
    subscription: active,
  });
});

export const getSubscriptionHistory = asyncHandler(async (req, res) => {
  const { history, pagination } = await subscriptionService.getUserSubscriptionStatus(
    req.user._id,
    req.query
  );
  return ApiResponse.ok(res, 'Subscription history fetched successfully', {
    items: history,
    pagination,
  });
});

export const activateFreePlan = asyncHandler(async (req, res) => {
  const subscription = await subscriptionService.activateFreeSubscription(
    req.user._id,
    req.body.planId
  );
  return ApiResponse.created(res, 'Free subscription activated successfully', {
    subscription,
  });
});

export const cancelSubscription = asyncHandler(async (req, res) => {
  const subscription = await subscriptionService.cancelUserSubscription(
    req.user._id,
    req.body?.reason
  );
  return ApiResponse.ok(res, 'Subscription cancelled successfully', { subscription });
});
