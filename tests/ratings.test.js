import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Admin from '../src/models/Admin.js';
import Rating from '../src/models/Rating.js';
import { ADMIN_ROLES } from '../src/constants/roles.js';
import { USER_STATUS } from '../src/constants/jobStatus.js';
import {
  generateAdminAccessToken,
  generateUserAccessToken,
} from '../src/utils/generateToken.js';

describe('Ratings & Reviews API (User + Admin)', () => {
  const user = {
    _id: 1,
    fullName: 'Test Reviewer',
    email: 'reviewer@repixel.ai',
    status: USER_STATUS.ACTIVE,
    tokenVersion: 0,
  };
  const admin = {
    _id: 10,
    fullName: 'Super Admin',
    email: 'admin@repixel.ai',
    role: ADMIN_ROLES.SUPER_ADMIN,
    isActive: true,
    permissions: [],
    tokenVersion: 0,
  };

  let userToken;
  let adminToken;

  beforeEach(() => {
    vi.restoreAllMocks();
    userToken = generateUserAccessToken(user);
    adminToken = generateAdminAccessToken(admin);

    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(user),
    });
    vi.spyOn(Admin, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(admin),
    });
  });

  it('serves public aggregate rating summary at GET /api/v1/ratings/summary', async () => {
    vi.spyOn(Rating, 'aggregate').mockResolvedValue([
      {
        total: 4,
        averageStars: 4.5,
        star1: 0,
        star2: 0,
        star3: 0,
        star4: 2,
        star5: 2,
        uniqueUsers: [1, 2],
      },
    ]);

    const res = await request(app).get('/api/v1/ratings/summary');
    expect(res.status).toBe(200);
    expect(res.body.data.total).toBe(4);
    expect(res.body.data.averageStars).toBe(4.5);
    expect(res.body.data.uniqueReviewers).toBe(2);
    expect(res.body.data.distribution[5]).toBe(2);
  });

  it('requires auth and validates star range on POST /api/v1/ratings', async () => {
    const unauth = await request(app).post('/api/v1/ratings').send({ stars: 5 });
    expect(unauth.status).toBe(401);

    const tooHigh = await request(app)
      .post('/api/v1/ratings')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ stars: 6, note: 'invalid' });
    expect(tooHigh.status).toBe(400);

    const decimal = await request(app)
      .post('/api/v1/ratings')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ stars: 3.5 });
    expect(decimal.status).toBe(400);

    vi.spyOn(Rating, 'create').mockResolvedValue({
      _id: 101,
      user: 1,
      stars: 5,
      note: 'Great upscaler!',
      createdAt: new Date(),
      updatedAt: new Date(),
      toJSON() {
        return { id: 101, user: 1, stars: 5, note: 'Great upscaler!' };
      },
    });
    vi.spyOn(Rating, 'aggregate').mockResolvedValue([
      { total: 1, averageStars: 5, star1: 0, star2: 0, star3: 0, star4: 0, star5: 1, uniqueUsers: [1] },
    ]);

    const ok = await request(app)
      .post('/api/v1/ratings')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ stars: 5, note: 'Great upscaler!' });
    expect(ok.status).toBe(201);
    expect(ok.body.data.rating.stars).toBe(5);
    expect(ok.body.data.rating.note).toBe('Great upscaler!');
  });

  it('returns paginated user reviews on GET /api/v1/ratings/me', async () => {
    vi.spyOn(Rating, 'find').mockReturnValue({
      sort: vi.fn().mockReturnValue({
        skip: vi.fn().mockReturnValue({
          limit: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue([
              { _id: 2, user: 1, stars: 4, note: 'Nice color enhance', createdAt: new Date() },
            ]),
          }),
        }),
      }),
    });
    vi.spyOn(Rating, 'countDocuments').mockResolvedValue(1);
    vi.spyOn(Rating, 'aggregate').mockResolvedValue([
      { total: 1, averageStars: 4, star1: 0, star2: 0, star3: 0, star4: 1, star5: 0, uniqueUsers: [1] },
    ]);

    const res = await request(app)
      .get('/api/v1/ratings/me?page=1&limit=5')
      .set('Authorization', `Bearer ${userToken}`);
    expect(res.status).toBe(200);
    expect(res.body.data.items).toHaveLength(1);
    expect(res.body.data.pagination.total).toBe(1);
    expect(res.body.data.pagination.limit).toBe(5);
  });

  it('allows user to edit own review, blocks editing others, and forbids user DELETE', async () => {
    const ownDoc = {
      _id: 5,
      user: 1,
      stars: 4,
      note: 'Initial',
      editedAt: null,
      save: vi.fn().mockResolvedValue(true),
      toJSON() {
        return { id: 5, user: 1, stars: this.stars, note: this.note, editedAt: this.editedAt };
      },
    };
    vi.spyOn(Rating, 'findById').mockResolvedValueOnce(ownDoc);
    vi.spyOn(Rating, 'aggregate').mockResolvedValue([]);

    const editOwn = await request(app)
      .patch('/api/v1/ratings/5')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ stars: 5, note: 'Updated note!' });
    expect(editOwn.status).toBe(200);
    expect(ownDoc.stars).toBe(5);
    expect(ownDoc.note).toBe('Updated note!');
    expect(ownDoc.editedAt).toBeTruthy();

    vi.spyOn(Rating, 'findById').mockResolvedValueOnce({
      _id: 6,
      user: 999,
      stars: 2,
      note: 'Other user review',
    });
    const editOther = await request(app)
      .patch('/api/v1/ratings/6')
      .set('Authorization', `Bearer ${userToken}`)
      .send({ stars: 5 });
    expect(editOther.status).toBe(403);

    const delAttempt = await request(app)
      .delete('/api/v1/ratings/5')
      .set('Authorization', `Bearer ${userToken}`);
    expect(delAttempt.status).toBe(403);
    expect(delAttempt.body.message).toMatch(/cannot delete/i);
  });

  it('supports admin list, user-wise aggregation, detail view, edit, and delete', async () => {
    const unauthAdmin = await request(app).get('/api/v1/admin/ratings');
    expect(unauthAdmin.status).toBe(401);

    // Admin list
    vi.spyOn(Rating, 'find').mockReturnValueOnce({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          sort: vi.fn().mockReturnValue({
            skip: vi.fn().mockReturnValue({
              limit: vi.fn().mockReturnValue({
                lean: vi.fn().mockResolvedValue([
                  { _id: 1, user: { _id: 1, fullName: 'Test Reviewer', email: 'reviewer@repixel.ai' }, stars: 5, note: 'Awesome' },
                ]),
              }),
            }),
          }),
        }),
      }),
    });
    vi.spyOn(Rating, 'countDocuments').mockResolvedValueOnce(1);
    vi.spyOn(Rating, 'aggregate').mockResolvedValueOnce([
      { total: 1, averageStars: 5, star1: 0, star2: 0, star3: 0, star4: 0, star5: 1, uniqueUsers: [1] },
    ]);

    const listRes = await request(app)
      .get('/api/v1/admin/ratings?page=1&limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(listRes.status).toBe(200);
    expect(listRes.body.data.items).toHaveLength(1);
    expect(listRes.body.data.stats.total).toBe(1);

    // User-wise grouped endpoint
    vi.spyOn(Rating, 'aggregate').mockResolvedValueOnce([
      {
        items: [
          {
            _id: 1,
            reviewCount: 2,
            averageStars: 4.5,
            latestRatingId: 12,
            latestStars: 5,
            latestNote: 'Loved it',
            latestReviewAt: new Date(),
            userDoc: { _id: 1, fullName: 'Test Reviewer', email: 'reviewer@repixel.ai', status: 'active' },
          },
        ],
        meta: [{ total: 1 }],
      },
    ]);
    const usersRes = await request(app)
      .get('/api/v1/admin/ratings/users?page=1&limit=10')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(usersRes.status).toBe(200);
    expect(usersRes.body.data.items[0].reviewCount).toBe(2);
    expect(usersRes.body.data.items[0].averageStars).toBe(4.5);

    // Detail view
    vi.spyOn(Rating, 'findById').mockReturnValueOnce({
      populate: vi.fn().mockReturnValue({
        populate: vi.fn().mockReturnValue({
          lean: vi.fn().mockResolvedValue({
            _id: 12,
            user: { _id: 1, fullName: 'Test Reviewer', email: 'reviewer@repixel.ai' },
            stars: 5,
            note: 'Loved it',
          }),
        }),
      }),
    });
    vi.spyOn(Rating, 'find').mockReturnValueOnce({
      populate: vi.fn().mockReturnValue({
        sort: vi.fn().mockReturnValue({
          skip: vi.fn().mockReturnValue({
            limit: vi.fn().mockReturnValue({
              lean: vi.fn().mockResolvedValue([
                { _id: 12, user: 1, stars: 5, note: 'Loved it' },
              ]),
            }),
          }),
        }),
      }),
    });
    vi.spyOn(Rating, 'countDocuments').mockResolvedValueOnce(1);
    vi.spyOn(Rating, 'aggregate').mockResolvedValueOnce([
      { total: 1, averageStars: 5, star1: 0, star2: 0, star3: 0, star4: 0, star5: 1, uniqueUsers: [1] },
    ]);

    const detailRes = await request(app)
      .get('/api/v1/admin/ratings/12?page=1&limit=5')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.rating.id).toBe(12);
    expect(detailRes.body.data.userReviews.items).toHaveLength(1);

    // Admin edit
    const doc = {
      _id: 12,
      user: 1,
      stars: 5,
      note: 'Loved it',
      editedAt: null,
      editedByAdmin: null,
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(Rating, 'findById')
      .mockResolvedValueOnce(doc)
      .mockReturnValueOnce({
        populate: vi.fn().mockReturnValue({
          populate: vi.fn().mockReturnValue({
            lean: vi.fn().mockResolvedValue({
              _id: 12,
              user: { _id: 1, fullName: 'Test Reviewer', email: 'reviewer@repixel.ai' },
              editedByAdmin: { _id: 10, fullName: 'Super Admin', email: 'admin@repixel.ai' },
              stars: 4,
              note: 'Edited by admin',
            }),
          }),
        }),
      });

    const editRes = await request(app)
      .patch('/api/v1/admin/ratings/12')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ stars: 4, note: 'Edited by admin' });
    expect(editRes.status).toBe(200);
    expect(doc.editedByAdmin).toBe(10);
    expect(editRes.body.data.rating.note).toBe('Edited by admin');

    // Admin delete
    vi.spyOn(Rating, 'findByIdAndDelete').mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue({ _id: 12 }),
    });
    const delRes = await request(app)
      .delete('/api/v1/admin/ratings/12')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.deletedId).toBe(12);
  });
});
