import SubscriptionPlan from '../models/SubscriptionPlan.js';
import Subscription from '../models/Subscription.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../config/db.js';
import { IMAGE_TOOL_LIST } from '../constants/imageTools.js';
import { CREDIT_TRANSACTION_TYPES } from '../constants/creditRules.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';
import { grantCredits } from './creditService.js';

const DEFAULT_PLANS = [
  {
    name: 'Free',
    slug: 'free',
    description: 'Starter plan for trying RePixel AI image tools',
    price: 0,
    currency: 'INR',
    billingCycle: 'free',
    durationDays: 30,
    monthlyCredits: 10,
    maxUploadSizeMb: 10,
    features: ['10 monthly credits', 'Image Upscaler, Color Enhancement & Old Photo Restoration'],
    allowedTools: IMAGE_TOOL_LIST,
    priorityQueue: false,
    isActive: true,
    sortOrder: 1,
  },
  {
    name: 'Pro',
    slug: 'pro',
    description: 'For creators and photographers needing high-resolution AI tools',
    price: 499,
    currency: 'INR',
    billingCycle: 'monthly',
    durationDays: 30,
    monthlyCredits: 150,
    maxUploadSizeMb: 25,
    features: ['150 monthly credits', 'All AI tools', 'Priority processing queue'],
    allowedTools: IMAGE_TOOL_LIST,
    priorityQueue: true,
    isActive: true,
    sortOrder: 2,
  },
  {
    name: 'Premium',
    slug: 'premium',
    description: 'High-volume studio plan with maximum credits and priority throughput',
    price: 1499,
    currency: 'INR',
    billingCycle: 'monthly',
    durationDays: 30,
    monthlyCredits: 600,
    maxUploadSizeMb: 50,
    features: ['600 monthly credits', 'All AI tools', 'Highest queue priority'],
    allowedTools: IMAGE_TOOL_LIST,
    priorityQueue: true,
    isActive: true,
    sortOrder: 3,
  },
];

export async function ensureDefaultPlans() {
  for (const plan of DEFAULT_PLANS) {
    await SubscriptionPlan.updateOne(
      { slug: plan.slug },
      { $setOnInsert: plan },
      { upsert: true }
    );
  }
}

export async function listActivePlans(query = {}) {
  await ensureDefaultPlans();
  const { page, limit, skip, sort } = parsePagination(query);
  const filter = { isActive: true };
  const [items, total] = await Promise.all([
    SubscriptionPlan.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    SubscriptionPlan.countDocuments(filter),
  ]);
  return buildPaginatedResult(items, total, page, limit);
}

export async function activateUserSubscription({
  userId,
  planId,
  paymentId = null,
  autoRenew = false,
  idempotencyKey = null,
  session: externalSession = null,
}) {
  const run = async (session) => {
    const plan = await SubscriptionPlan.findById(planId).session(session);
    if (!plan || !plan.isActive) {
      throw ApiError.notFound('Selected subscription plan is not available');
    }

    // Expire or replace any previous active subscription
    await Subscription.updateMany(
      { user: userId, status: 'active' },
      { $set: { status: 'expired', endDate: new Date() } },
      session ? { session } : {}
    );

    const startDate = new Date();
    const endDate =
      plan.durationDays > 0
        ? new Date(startDate.getTime() + plan.durationDays * 24 * 60 * 60 * 1000)
        : null;

    const [subscription] = await Subscription.create(
      [
        {
          user: userId,
          plan: plan._id,
          status: 'active',
          startDate,
          endDate,
          autoRenew,
          creditsGranted: plan.monthlyCredits,
          lastPayment: paymentId,
        },
      ],
      session ? { session } : {}
    );

    await User.findByIdAndUpdate(
      userId,
      { $set: { subscription: subscription._id } },
      session ? { session } : {}
    );

    if (plan.monthlyCredits > 0) {
      await grantCredits({
        userId,
        amount: plan.monthlyCredits,
        type: CREDIT_TRANSACTION_TYPES.SUBSCRIPTION_GRANT,
        description: `Credits granted for ${plan.name} subscription`,
        referenceType: 'Subscription',
        referenceId: subscription._id,
        idempotencyKey: idempotencyKey || `sub-grant-${subscription._id}`,
        session,
      });
    }

    return Subscription.findById(subscription._id).populate('plan').session(session);
  };

  if (externalSession) {
    return run(externalSession);
  }
  return withTransaction(run);
}

export async function activateFreeSubscription(userId, planId) {
  const plan = await SubscriptionPlan.findById(planId);
  if (!plan || !plan.isActive) {
    throw ApiError.notFound('Subscription plan not found');
  }

  if (plan.price > 0) {
    throw ApiError.badRequest('Paid plans require verified Razorpay payment');
  }

  const existingActive = await Subscription.findOne({
    user: userId,
    plan: plan._id,
    status: 'active',
  });

  if (existingActive) {
    throw ApiError.conflict('You already have this free subscription active');
  }

  return activateUserSubscription({
    userId,
    planId: plan._id,
    autoRenew: false,
  });
}

export async function cancelUserSubscription(userId, reason = null) {
  const subscription = await Subscription.findOne({
    user: userId,
    status: 'active',
  });

  if (!subscription) {
    throw ApiError.notFound('No active subscription found');
  }

  subscription.status = 'cancelled';
  subscription.autoRenew = false;
  subscription.cancelledAt = new Date();
  subscription.cancellationReason = reason;
  await subscription.save();

  await User.updateOne(
    { _id: userId, subscription: subscription._id },
    { $set: { subscription: null } }
  );

  return subscription;
}

export async function getUserSubscriptionStatus(userId, query = {}) {
  const { page, limit, skip, sort } = parsePagination(query);
  const filter = { user: userId };

  const [active, historyDocs, total] = await Promise.all([
    Subscription.findOne({ user: userId, status: 'active' })
      .populate('plan')
      .sort({ createdAt: -1 })
      .lean(),
    Subscription.find(filter).populate('plan').sort(sort).skip(skip).limit(limit).lean(),
    Subscription.countDocuments(filter),
  ]);

  const paginated = buildPaginatedResult(historyDocs, total, page, limit);
  return {
    active,
    history: paginated.items,
    pagination: paginated.pagination,
  };
}
