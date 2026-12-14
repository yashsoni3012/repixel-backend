import mongoose from 'mongoose';
import User from '../models/User.js';
import Image from '../models/Image.js';
import ProcessingJob from '../models/ProcessingJob.js';
import CreditTransaction from '../models/CreditTransaction.js';
import Subscription from '../models/Subscription.js';
import SubscriptionPlan from '../models/SubscriptionPlan.js';
import ActivityLog from '../models/ActivityLog.js';
import ApiError from '../utils/ApiError.js';
import { IMAGE_STATUS, JOB_STATUS, USER_STATUS } from '../constants/jobStatus.js';
import { generateOptimizedImageUrl } from './storageService.js';
import { withSequentialIds } from '../utils/pagination.js';

function resolveImageUrl(imageDoc) {
  if (!imageDoc || imageDoc.status === IMAGE_STATUS.DELETED) {
    return null;
  }
  const optimized = generateOptimizedImageUrl(imageDoc.publicId || imageDoc.storageKey, {
    accessType: imageDoc.accessType || 'authenticated',
  });
  return optimized || imageDoc.optimizedUrl || imageDoc.secureUrl || null;
}

function buildActivityTitle(log) {
  const map = {
    'user.register': 'Account registered',
    'user.login': 'Signed in with email',
    'user.google_login': 'Signed in with Google',
    'user.logout': 'Signed out',
    'user.password_reset': 'Password reset completed',
    'user.password_change': 'Password updated',
  };
  return map[log.action] || log.action;
}

function buildJobActivityTitle(job) {
  const toolLabel = String(job.toolName || 'image').replace(/_/g, ' ');
  if (job.status === JOB_STATUS.COMPLETED) return `Completed ${toolLabel}`;
  if (job.status === JOB_STATUS.FAILED) return `Failed ${toolLabel}`;
  if (job.status === JOB_STATUS.CANCELLED) return `Cancelled ${toolLabel}`;
  if (job.status === JOB_STATUS.PROCESSING) return `Processing ${toolLabel}`;
  return `Queued ${toolLabel}`;
}

export async function getUserDashboardData(rawUserId) {
  const userId = Number(rawUserId);
  if (!Number.isInteger(userId) || userId < 1) {
    throw ApiError.unauthorized('Authenticated user ID is missing or invalid');
  }
  const now = new Date();
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const [
    user,
    totalUploadedImages,
    jobStatsAgg,
    earnedCreditsAgg,
    consumedCreditsAgg,
    recentTransactions,
    activeSubscription,
    latestSubscription,
    availablePlans,
    recentJobs,
    recentActivityLogs,
  ] = await Promise.all([
    User.findById(userId)
      .select(
        '_id fullName email profileImage isEmailVerified authProvider status credits reservedCredits creditsExpireAt subscription lastLoginAt createdAt'
      )
      .lean(),

    Image.countDocuments({
      user: userId,
      kind: 'original',
      status: { $ne: IMAGE_STATUS.DELETED },
    }),

    ProcessingJob.aggregate([
      { $match: { user: userId } },
      {
        $lookup: {
          from: 'images',
          localField: 'outputImage',
          foreignField: '_id',
          as: '_outputImg',
        },
      },
      {
        $lookup: {
          from: 'images',
          localField: 'originalImage',
          foreignField: '_id',
          as: '_origImg',
        },
      },
      {
        $match: {
          $or: [
            {
              status: JOB_STATUS.COMPLETED,
              _outputImg: { $elemMatch: { status: { $ne: IMAGE_STATUS.DELETED } } },
            },
            {
              status: { $ne: JOB_STATUS.COMPLETED },
              $or: [
                { _outputImg: { $elemMatch: { status: { $ne: IMAGE_STATUS.DELETED } } } },
                { _origImg: { $elemMatch: { status: { $ne: IMAGE_STATUS.DELETED } } } },
              ],
            },
          ],
        },
      },
      {
        $group: {
          _id: null,
          completed: {
            $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.COMPLETED] }, 1, 0] },
          },
          failed: {
            $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.FAILED] }, 1, 0] },
          },
          processing: {
            $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.PROCESSING] }, 1, 0] },
          },
          queued: {
            $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.QUEUED] }, 1, 0] },
          },
          processedThisMonth: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: ['$status', JOB_STATUS.COMPLETED] },
                    { $gte: [{ $ifNull: ['$completedAt', '$createdAt'] }, monthStart] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]),

    CreditTransaction.aggregate([
      {
        $match: {
          user: userId,
          type: {
            $in: [
              'initial_bonus',
              'bonus',
              'subscription_grant',
              'purchase',
              'admin_adjustment',
            ],
          },
          amount: { $gt: 0 },
        },
      },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]),

    ProcessingJob.aggregate([
      { $match: { user: userId, status: JOB_STATUS.COMPLETED } },
      { $group: { _id: null, total: { $sum: '$creditsConsumed' } } },
    ]),

    CreditTransaction.find({ user: userId })
      .select(
        'type amount balanceBefore balanceAfter description referenceType referenceId createdAt'
      )
      .sort({ createdAt: -1 })
      .limit(5)
      .lean(),

    Subscription.findOne({ user: userId, status: 'active' })
      .populate(
        'plan',
        'name slug description price currency billingCycle durationDays monthlyCredits maxUploadSizeMb features allowedTools priorityQueue'
      )
      .sort({ createdAt: -1 })
      .lean(),

    Subscription.findOne({ user: userId })
      .populate(
        'plan',
        'name slug description price currency billingCycle durationDays monthlyCredits maxUploadSizeMb features allowedTools priorityQueue'
      )
      .sort({ createdAt: -1 })
      .lean(),

    SubscriptionPlan.find({ isActive: true })
      .select(
        'name slug description price currency billingCycle durationDays monthlyCredits maxUploadSizeMb features allowedTools priorityQueue'
      )
      .sort({ sortOrder: 1, price: 1 })
      .lean(),

    ProcessingJob.find({ user: userId })
      .select(
        'toolName modelName status originalImage outputImage creditsConsumed processingDurationMs createdAt completedAt'
      )
      .populate(
        'originalImage',
        'originalFileName publicId storageKey secureUrl optimizedUrl accessType metadata status'
      )
      .populate(
        'outputImage',
        'originalFileName publicId storageKey secureUrl optimizedUrl accessType metadata status'
      )
      .sort({ createdAt: -1 })
      .limit(100)
      .lean(),

    ActivityLog.find({ actorType: 'user', actorId: userId })
      .select('action resourceType resourceId status createdAt')
      .sort({ createdAt: -1 })
      .limit(8)
      .lean(),
  ]);

  if (!user || user.status === USER_STATUS.DELETED) {
    throw ApiError.notFound('User not found');
  }

  const jobStats = jobStatsAgg[0] || {
    completed: 0,
    failed: 0,
    processing: 0,
    queued: 0,
    processedThisMonth: 0,
  };

  const currentSub = activeSubscription || latestSubscription || null;
  const recentImages = recentJobs
    .map((job) => {
      const originalImageUrl = resolveImageUrl(job.originalImage);
      const processedImageUrl = resolveImageUrl(job.outputImage);

      if (!originalImageUrl && !processedImageUrl) {
        return null;
      }
      if (job.status === JOB_STATUS.COMPLETED && !processedImageUrl) {
        return null;
      }

      const primaryImageId =
        (processedImageUrl && job.outputImage?._id) ||
        (originalImageUrl && job.originalImage?._id) ||
        job._id;

      return {
        imageId: String(primaryImageId),
        jobId: String(job._id),
        originalImageUrl,
        processedImageUrl,
        toolName: job.toolName,
        status: job.status,
        createdAt: job.createdAt,
      };
    })
    .filter(Boolean)
    .slice(0, 8)
    .map((item, idx) => ({
      id: idx + 1,
      ...item,
    }));

  const combinedActivity = [
    ...recentJobs.map((job) => ({
      activityKey: `job_${job._id}`,
      category: 'processing',
      action: `processing.${job.status}`,
      title: buildJobActivityTitle(job),
      status: job.status,
      createdAt: job.completedAt || job.createdAt,
    })),
    ...recentTransactions.map((tx) => ({
      activityKey: `credit_${tx._id}`,
      category: 'credits',
      action: `credits.${tx.type}`,
      title: tx.description,
      amount: tx.amount,
      status: 'success',
      createdAt: tx.createdAt,
    })),
    ...recentActivityLogs.map((log) => ({
      activityKey: `log_${log._id}`,
      category: 'account',
      action: log.action,
      title: buildActivityTitle(log),
      status: log.status,
      createdAt: log.createdAt,
    })),
  ]
    .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())
    .slice(0, 10)
    .map((item, idx) => ({ id: idx + 1, ...item }));

  const sequentialUserId =
    typeof user._id === 'number'
      ? user._id
      : typeof user.id === 'number'
        ? user.id
        : 1;

  return {
    user: {
      id: sequentialUserId,
      fullName: user.fullName,
      name: user.fullName,
      email: user.email,
      profilePhoto: user.profileImage?.url || null,
      status: user.status,
      isEmailVerified: Boolean(user.isEmailVerified),
      authProvider: user.authProvider || 'local',
      registrationDate: user.createdAt,
    },
    credits: {
      available: typeof user.credits === 'number' ? user.credits : 0,
      reserved: typeof user.reservedCredits === 'number' ? user.reservedCredits : 0,
      expiresAt: user.creditsExpireAt || null,
      totalEarned: earnedCreditsAgg[0]?.total || 0,
      totalConsumed: consumedCreditsAgg[0]?.total || 0,
      recentTransactions: withSequentialIds(recentTransactions, 1, 20),
    },
    statistics: {
      totalUploadedImages,
      successfullyProcessedImages: jobStats.completed,
      failedProcessingJobs: jobStats.failed,
      currentlyProcessingJobs: jobStats.processing,
      queuedProcessingJobs: jobStats.queued,
      processedThisMonth: jobStats.processedThisMonth,
    },
    subscription: {
      hasActiveSubscription: Boolean(activeSubscription),
      plan: currentSub?.plan || null,
      status: currentSub?.status || 'none',
      startDate: currentSub?.startDate || null,
      expiryDate: currentSub?.endDate || null,
      autoRenew: Boolean(currentSub?.autoRenew),
      availablePlans: withSequentialIds(availablePlans, 1, 20),
    },
    recentActivity: combinedActivity,
    recentImages,
  };
}
