import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Image from '../src/models/Image.js';
import ProcessingJob from '../src/models/ProcessingJob.js';
import CreditTransaction from '../src/models/CreditTransaction.js';
import Subscription from '../src/models/Subscription.js';
import SubscriptionPlan from '../src/models/SubscriptionPlan.js';
import ActivityLog from '../src/models/ActivityLog.js';
import { generateUserAccessToken } from '../src/utils/generateToken.js';
import { IMAGE_TOOLS } from '../src/constants/imageTools.js';
import { JOB_STATUS, USER_STATUS } from '../src/constants/jobStatus.js';

function mockSelectLean(result) {
  return {
    select: vi.fn().mockReturnValue({
      lean: vi.fn().mockResolvedValue(result),
    }),
  };
}

function mockSelectSortLimitLean(result) {
  return {
    select: vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        limit: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue(result),
        }),
      }),
    }),
  };
}

function mockPopulateSortLean(result) {
  return {
    populate: vi.fn().mockReturnValue({
      sort: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue(result),
      }),
    }),
  };
}

describe('User Dashboard API (GET /api/v1/user/dashboard)', () => {
  const userId = 1;
  const otherUserId = 2;
  const authUser = {
    _id: userId,
    fullName: 'Aarav Patel',
    email: 'aarav@repixel.ai',
    profileImage: { url: 'https://lh3.googleusercontent.com/aarav.png', publicId: null },
    isEmailVerified: true,
    authProvider: 'google',
    status: USER_STATUS.ACTIVE,
    credits: 45,
    reservedCredits: 2,
    creditsExpireAt: null,
    tokenVersion: 0,
    createdAt: new Date('2026-12-01T10:00:00Z'),
  };

  let token;

  beforeEach(() => {
    vi.restoreAllMocks();
    token = generateUserAccessToken(authUser);
  });

  it('Test 2 & 3: rejects unauthenticated, invalid, and expired tokens with 401', async () => {
    const noAuth = await request(app).get('/api/v1/user/dashboard');
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.success).toBe(false);

    const invalidToken = await request(app)
      .get('/api/v1/user/dashboard')
      .set('Authorization', 'Bearer invalid.jwt.token');
    expect(invalidToken.status).toBe(401);
    expect(invalidToken.body.success).toBe(false);

    const expired = jwt.sign(
      { sub: String(userId), type: 'user', email: authUser.email, tokenVersion: 0 },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: -5, issuer: 'repixel-api', audience: 'repixel-user' }
    );
    const expiredRes = await request(app)
      .get('/api/v1/user/dashboard')
      .set('Authorization', `Bearer ${expired}`);
    expect(expiredRes.status).toBe(401);
  });

  it('Test 1 & 5: returns HTTP 200 with zeroed stats and empty arrays for a new user with no history', async () => {
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(authUser) }) // authMiddleware
      .mockReturnValueOnce(mockSelectLean(authUser)); // dashboard service

    vi.spyOn(Image, 'countDocuments').mockResolvedValue(0);
    vi.spyOn(ProcessingJob, 'aggregate').mockResolvedValue([]);
    vi.spyOn(CreditTransaction, 'aggregate').mockResolvedValue([]);
    vi.spyOn(CreditTransaction, 'find').mockReturnValue(mockSelectSortLimitLean([]));
    vi.spyOn(Subscription, 'findOne')
      .mockReturnValueOnce(mockPopulateSortLean(null))
      .mockReturnValueOnce(mockPopulateSortLean(null));
    vi.spyOn(SubscriptionPlan, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([{ name: 'Free', slug: 'free', price: 0 }]),
        }),
      }),
    });
    vi.spyOn(ProcessingJob, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          populate: vi.fn().mockReturnValue({
            sort: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([]),
              }),
            }),
          }),
        }),
      }),
    });
    vi.spyOn(ActivityLog, 'find').mockReturnValue(mockSelectSortLimitLean([]));

    const res = await request(app)
      .get('/api/v1/user/dashboard')
      .set('Cookie', [`repixel_access=${token}`]);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.message).toBe('Dashboard data fetched successfully');
    expect(res.body.data).toEqual({
      user: {
        id: 1,
        fullName: 'Aarav Patel',
        name: 'Aarav Patel',
        email: 'aarav@repixel.ai',
        profilePhoto: 'https://lh3.googleusercontent.com/aarav.png',
        status: 'active',
        isEmailVerified: true,
        authProvider: 'google',
        registrationDate: '2026-12-01T10:00:00.000Z',
      },
      credits: {
        available: 45,
        reserved: 2,
        expiresAt: null,
        totalEarned: 0,
        totalConsumed: 0,
        recentTransactions: [],
      },
      statistics: {
        totalUploadedImages: 0,
        successfullyProcessedImages: 0,
        failedProcessingJobs: 0,
        currentlyProcessingJobs: 0,
        queuedProcessingJobs: 0,
        processedThisMonth: 0,
      },
      subscription: {
        hasActiveSubscription: false,
        plan: null,
        status: 'none',
        startDate: null,
        expiryDate: null,
        autoRenew: false,
        availablePlans: [{ id: 1, name: 'Free', slug: 'free', price: 0 }],
      },
      recentActivity: [],
      recentImages: [],
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.user.googleId).toBeUndefined();
  });

  it('Test 4 & 6: returns MongoDB stats, subscription, recent activity & images strictly scoped to authenticated user', async () => {
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(authUser) })
      .mockReturnValueOnce(mockSelectLean(authUser));

    const imageCountSpy = vi.spyOn(Image, 'countDocuments').mockResolvedValue(6);
    const jobAggSpy = vi
      .spyOn(ProcessingJob, 'aggregate')
      .mockResolvedValueOnce([
        {
          completed: 4,
          failed: 1,
          processing: 1,
          queued: 0,
          processedThisMonth: 3,
        },
      ])
      .mockResolvedValueOnce([{ total: 12 }]); // totalConsumed credits
    const creditAggSpy = vi
      .spyOn(CreditTransaction, 'aggregate')
      .mockResolvedValue([{ total: 160 }]); // totalEarned

    const txDate = new Date('2026-12-10T12:00:00Z');
    vi.spyOn(CreditTransaction, 'find').mockReturnValue(
      mockSelectSortLimitLean([
        {
          _id: 301,
          type: 'subscription_grant',
          amount: 150,
          balanceBefore: 10,
          balanceAfter: 160,
          description: 'Credits granted for Pro subscription',
          createdAt: txDate,
        },
      ])
    );

    const activeSub = {
      status: 'active',
      startDate: new Date('2026-12-05T00:00:00Z'),
      endDate: new Date('2027-01-04T00:00:00Z'),
      autoRenew: true,
      plan: { name: 'Pro', slug: 'pro', price: 499, currency: 'INR', monthlyCredits: 150 },
    };
    const subSpy = vi
      .spyOn(Subscription, 'findOne')
      .mockReturnValueOnce(mockPopulateSortLean(activeSub))
      .mockReturnValueOnce(mockPopulateSortLean(activeSub));

    vi.spyOn(SubscriptionPlan, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue([activeSub.plan]),
        }),
      }),
    });

    const origImgId = 10;
    const outImgId = 11;
    const jobId = 101;
    const jobCreatedAt = new Date('2026-12-11T09:00:00Z');

    vi.spyOn(ProcessingJob, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          populate: vi.fn().mockReturnValue({
            sort: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([
                  {
                    _id: jobId,
                    toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
                    status: JOB_STATUS.COMPLETED,
                    creditsConsumed: 2,
                    createdAt: jobCreatedAt,
                    completedAt: new Date('2026-12-11T09:00:15Z'),
                    originalImage: {
                      _id: origImgId,
                      secureUrl: 'https://res.cloudinary.com/demo/orig.png',
                      status: 'active',
                    },
                    outputImage: {
                      _id: outImgId,
                      secureUrl: 'https://res.cloudinary.com/demo/out.png',
                      status: 'active',
                    },
                  },
                ]),
              }),
            }),
          }),
        }),
      }),
    });

    vi.spyOn(ActivityLog, 'find').mockReturnValue(
      mockSelectSortLimitLean([
        {
          _id: 401,
          action: 'user.google_login',
          status: 'success',
          createdAt: new Date('2026-12-12T08:00:00Z'),
        },
      ])
    );

    // Even if client passes ?userId=<otherUserId>, backend MUST ignore it and query only authUser._id
    const res = await request(app)
      .get(`/api/v1/user/dashboard?userId=${otherUserId}`)
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.user.id).toBe(1);
    expect(res.body.data.user._id).toBeUndefined();
    expect(res.body.data.credits).toMatchObject({
      available: 45,
      reserved: 2,
      totalEarned: 160,
      totalConsumed: 12,
    });
    expect(res.body.data.statistics).toEqual({
      totalUploadedImages: 6,
      successfullyProcessedImages: 4,
      failedProcessingJobs: 1,
      currentlyProcessingJobs: 1,
      queuedProcessingJobs: 0,
      processedThisMonth: 3,
    });
    expect(res.body.data.subscription).toMatchObject({
      hasActiveSubscription: true,
      status: 'active',
      autoRenew: true,
      plan: { name: 'Pro', slug: 'pro' },
    });
    expect(res.body.data.recentImages).toEqual([
      {
        id: 1,
        imageId: String(outImgId),
        jobId: String(jobId),
        originalImageUrl: 'https://res.cloudinary.com/demo/orig.png',
        processedImageUrl: 'https://res.cloudinary.com/demo/out.png',
        toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
        status: JOB_STATUS.COMPLETED,
        createdAt: jobCreatedAt.toISOString(),
      },
    ]);
    expect(res.body.data.recentActivity.length).toBe(3);

    // Verify all queries used authenticated userId, NOT otherUserId
    expect(imageCountSpy).toHaveBeenCalledWith(expect.objectContaining({ user: userId }));
    expect(jobAggSpy.mock.calls[0][0][0].$match.user).toEqual(userId);
    expect(creditAggSpy.mock.calls[0][0][0].$match.user).toEqual(userId);
    expect(subSpy).toHaveBeenCalledWith(expect.objectContaining({ user: userId }));
  });

  it('Test 7: returns controlled 500 error when MongoDB query fails', async () => {
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(authUser) })
      .mockReturnValueOnce({
        select: vi.fn().mockReturnValue({
          lean: vi.fn().mockRejectedValue(new Error('Simulated MongoDB timeout')),
        }),
      });

    const res = await request(app)
      .get('/api/v1/user/dashboard')
      .set('Authorization', `Bearer ${token}`);

    expect(res.status).toBe(500);
    expect(res.body.success).toBe(false);
    expect(Array.isArray(res.body.errors)).toBe(true);
  });

  it('Test 8: excludes jobs from recentImages and /processing/jobs when images are deleted from DB', async () => {
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(authUser) })
      .mockReturnValueOnce(mockSelectLean(authUser))
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(authUser) });

    vi.spyOn(Image, 'countDocuments').mockResolvedValue(1);
    vi.spyOn(ProcessingJob, 'aggregate').mockResolvedValue([]);
    vi.spyOn(CreditTransaction, 'aggregate').mockResolvedValue([]);
    vi.spyOn(CreditTransaction, 'find').mockReturnValue(mockSelectSortLimitLean([]));
    vi.spyOn(Subscription, 'findOne')
      .mockReturnValueOnce(mockPopulateSortLean(null))
      .mockReturnValueOnce(mockPopulateSortLean(null));
    vi.spyOn(SubscriptionPlan, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({ lean: vi.fn().mockResolvedValue([]) }),
      }),
    });
    vi.spyOn(ProcessingJob, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          populate: vi.fn().mockReturnValue({
            sort: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([
                  {
                    _id: 201,
                    toolName: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
                    status: JOB_STATUS.COMPLETED,
                    createdAt: new Date('2026-12-12T10:00:00Z'),
                    originalImage: null,
                    outputImage: null,
                  },
                  {
                    _id: 202,
                    toolName: IMAGE_TOOLS.IMAGE_UPSCALING,
                    status: JOB_STATUS.COMPLETED,
                    createdAt: new Date('2026-12-12T11:00:00Z'),
                    originalImage: { _id: 50, secureUrl: 'https://example.com/o.png', status: 'deleted' },
                    outputImage: { _id: 51, secureUrl: 'https://example.com/p.png', status: 'deleted' },
                  },
                  {
                    _id: 203,
                    toolName: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
                    status: JOB_STATUS.COMPLETED,
                    createdAt: new Date('2026-12-14T11:00:00Z'),
                    originalImage: { _id: 52, secureUrl: 'https://example.com/live-o.png', status: 'active' },
                    outputImage: { _id: 53, secureUrl: 'https://example.com/live-p.png', status: 'active' },
                  },
                ]),
              }),
            }),
          }),
        }),
      }),
    });
    vi.spyOn(ActivityLog, 'find').mockReturnValue(mockSelectSortLimitLean([]));

    const dashRes = await request(app)
      .get('/api/v1/user/dashboard')
      .set('Authorization', `Bearer ${token}`);

    expect(dashRes.status).toBe(200);
    expect(dashRes.body.data.recentImages).toHaveLength(1);
    expect(dashRes.body.data.recentImages[0].jobId).toBe('203');

    vi.spyOn(Image, 'find').mockReturnValue({
      select: vi.fn().mockReturnValue({
        lean: vi.fn().mockResolvedValue([]),
      }),
    });

    const jobsRes = await request(app)
      .get('/api/v1/processing/jobs')
      .set('Authorization', `Bearer ${token}`);

    expect(jobsRes.status).toBe(200);
    expect(jobsRes.body.data.items).toEqual([]);
    expect(jobsRes.body.data.pagination.total).toBe(0);
  });
});
