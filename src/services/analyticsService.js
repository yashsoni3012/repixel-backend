import User from '../models/User.js';
import Image from '../models/Image.js';
import ProcessingJob from '../models/ProcessingJob.js';
import Payment from '../models/Payment.js';
import Subscription from '../models/Subscription.js';
import CreditTransaction from '../models/CreditTransaction.js';
import ActivityLog from '../models/ActivityLog.js';
import { JOB_STATUS, USER_STATUS, IMAGE_STATUS } from '../constants/jobStatus.js';
import { withSequentialIds } from '../utils/pagination.js';

function getStartOfMonth(date = new Date()) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1));
}

function getDaysAgo(days = 30) {
  return new Date(Date.now() - days * 24 * 60 * 60 * 1000);
}

export async function getDashboardStats() {
  const now = new Date();
  const monthStart = getStartOfMonth(now);
  const thirtyDaysAgo = getDaysAgo(30);

  const [
    totalUsers,
    newUsers,
    activeUsers,
    totalUploadedImages,
    completedJobs,
    failedJobs,
    activeSubscriptions,
    revenueAgg,
    monthlyRevenueAgg,
    creditsAgg,
  ] = await Promise.all([
    User.countDocuments({ status: { $ne: USER_STATUS.DELETED } }),
    User.countDocuments({
      status: { $ne: USER_STATUS.DELETED },
      createdAt: { $gte: monthStart },
    }),
    User.countDocuments({
      status: USER_STATUS.ACTIVE,
      lastLoginAt: { $gte: thirtyDaysAgo },
    }),
    Image.countDocuments({ kind: 'original', status: { $ne: IMAGE_STATUS.DELETED } }),
    ProcessingJob.aggregate([
      { $match: { status: JOB_STATUS.COMPLETED } },
      {
        $lookup: {
          from: 'images',
          localField: 'outputImage',
          foreignField: '_id',
          as: '_outputImg',
        },
      },
      { $match: { _outputImg: { $elemMatch: { status: { $ne: IMAGE_STATUS.DELETED } } } } },
      { $count: 'total' },
    ]),
    ProcessingJob.aggregate([
      { $match: { status: JOB_STATUS.FAILED } },
      {
        $lookup: {
          from: 'images',
          localField: 'originalImage',
          foreignField: '_id',
          as: '_origImg',
        },
      },
      { $match: { _origImg: { $elemMatch: { status: { $ne: IMAGE_STATUS.DELETED } } } } },
      { $count: 'total' },
    ]),
    Subscription.countDocuments({ status: 'active' }),
    Payment.aggregate([
      { $match: { status: 'captured' } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]),
    Payment.aggregate([
      { $match: { status: 'captured', createdAt: { $gte: monthStart } } },
      { $group: { _id: null, total: { $sum: '$amount' } } },
    ]),
    ProcessingJob.aggregate([
      { $match: { status: JOB_STATUS.COMPLETED } },
      { $group: { _id: null, total: { $sum: '$creditsConsumed' } } },
    ]),
  ]);

  return {
    totalUsers,
    newUsers,
    activeUsers,
    totalUploadedImages,
    completedProcessingJobs: completedJobs[0]?.total || 0,
    failedJobs: failedJobs[0]?.total || 0,
    totalRevenue: revenueAgg[0]?.total || 0,
    monthlyRevenue: monthlyRevenueAgg[0]?.total || 0,
    activeSubscriptions,
    creditsConsumed: creditsAgg[0]?.total || 0,
  };
}

export async function getDashboardCharts(days = 30) {
  const since = getDaysAgo(days);

  const [
    userGrowth,
    processingTrends,
    revenueTrends,
    subscriptionDistribution,
    aiModelUsage,
  ] = await Promise.all([
    User.aggregate([
      { $match: { createdAt: { $gte: since }, status: { $ne: USER_STATUS.DELETED } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    ProcessingJob.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: {
            date: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
            status: '$status',
          },
          count: { $sum: 1 },
        },
      },
      { $sort: { '_id.date': 1 } },
    ]),
    Payment.aggregate([
      { $match: { status: 'captured', createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          revenue: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Subscription.aggregate([
      { $match: { status: 'active' } },
      {
        $lookup: {
          from: 'subscriptionplans',
          localField: 'plan',
          foreignField: '_id',
          as: 'planDoc',
        },
      },
      { $unwind: { path: '$planDoc', preserveNullAndEmptyArrays: true } },
      {
        $group: {
          _id: '$planDoc.name',
          count: { $sum: 1 },
        },
      },
    ]),
    ProcessingJob.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: '$toolName',
          totalJobs: { $sum: 1 },
          completedJobs: {
            $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.COMPLETED] }, 1, 0] },
          },
          creditsConsumed: { $sum: '$creditsConsumed' },
        },
      },
      { $sort: { totalJobs: -1 } },
    ]),
  ]);

  return {
    userGrowth,
    processingTrends,
    revenueTrends,
    subscriptionDistribution,
    aiModelUsage,
  };
}

export async function getRecentDashboardActivity(limit = 20) {
  const [recentUsers, recentTransactions, recentJobs, recentAdminActivity] =
    await Promise.all([
      User.find({ status: { $ne: USER_STATUS.DELETED } })
        .select('_id fullName email status credits createdAt')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      CreditTransaction.find()
        .populate('user', 'fullName email')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      ProcessingJob.find()
        .populate('user', 'fullName email')
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
      ActivityLog.find({ actorType: 'admin' })
        .sort({ createdAt: -1 })
        .limit(limit)
        .lean(),
    ]);

  return {
    recentUsers: withSequentialIds(recentUsers, 1, limit),
    recentTransactions: withSequentialIds(recentTransactions, 1, limit),
    recentJobs: withSequentialIds(recentJobs, 1, limit),
    recentAdminActivity: withSequentialIds(recentAdminActivity, 1, limit),
  };
}

export async function getUserAnalytics(days = 30) {
  const since = getDaysAgo(days);
  const [statusBreakdown, providerBreakdown, dailySignups] = await Promise.all([
    User.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    User.aggregate([{ $group: { _id: '$authProvider', count: { $sum: 1 } } }]),
    User.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          signups: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  return { statusBreakdown, providerBreakdown, dailySignups };
}

export async function getRevenueAnalytics(days = 30) {
  const since = getDaysAgo(days);
  const [byPurpose, dailyRevenue, totals] = await Promise.all([
    Payment.aggregate([
      { $match: { status: 'captured' } },
      {
        $group: {
          _id: '$purpose',
          revenue: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
    Payment.aggregate([
      { $match: { status: 'captured', createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          revenue: { $sum: '$amount' },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Payment.aggregate([
      {
        $group: {
          _id: '$status',
          totalAmount: { $sum: '$amount' },
          count: { $sum: 1 },
        },
      },
    ]),
  ]);

  return { byPurpose, dailyRevenue, totals };
}

export async function getProcessingAnalytics(days = 30) {
  const since = getDaysAgo(days);
  const [byStatus, avgDuration, dailyVolume] = await Promise.all([
    ProcessingJob.aggregate([{ $group: { _id: '$status', count: { $sum: 1 } } }]),
    ProcessingJob.aggregate([
      { $match: { status: JOB_STATUS.COMPLETED, processingDurationMs: { $ne: null } } },
      {
        $group: {
          _id: '$toolName',
          avgDurationMs: { $avg: '$processingDurationMs' },
          minDurationMs: { $min: '$processingDurationMs' },
          maxDurationMs: { $max: '$processingDurationMs' },
        },
      },
    ]),
    ProcessingJob.aggregate([
      { $match: { createdAt: { $gte: since } } },
      {
        $group: {
          _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } },
          count: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
  ]);

  return { byStatus, avgDuration, dailyVolume };
}

export async function getToolAnalytics() {
  return ProcessingJob.aggregate([
    {
      $group: {
        _id: '$toolName',
        totalJobs: { $sum: 1 },
        completed: {
          $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.COMPLETED] }, 1, 0] },
        },
        failed: {
          $sum: { $cond: [{ $eq: ['$status', JOB_STATUS.FAILED] }, 1, 0] },
        },
        creditsConsumed: { $sum: '$creditsConsumed' },
      },
    },
    { $sort: { totalJobs: -1 } },
  ]);
}

export async function getConversionAnalytics() {
  const [totalUsers, payingUsers, activePaidSubscriptions] = await Promise.all([
    User.countDocuments({ status: { $ne: USER_STATUS.DELETED } }),
    Payment.distinct('user', { status: 'captured' }),
    Subscription.countDocuments({ status: 'active' }),
  ]);

  const conversionRatePercent =
    totalUsers > 0 ? Number(((payingUsers.length / totalUsers) * 100).toFixed(2)) : 0;

  return {
    totalUsers,
    payingUsersCount: payingUsers.length,
    activeSubscriptions: activePaidSubscriptions,
    conversionRatePercent,
  };
}
