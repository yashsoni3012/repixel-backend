import Rating from '../models/Rating.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import {
  buildPaginatedResult,
  buildPaginationMeta,
  parsePagination,
} from '../utils/pagination.js';

function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function computeRatingSummary(matchFilter = {}) {
  const [agg] = await Rating.aggregate([
    ...(Object.keys(matchFilter).length > 0 ? [{ $match: matchFilter }] : []),
    {
      $group: {
        _id: null,
        total: { $sum: 1 },
        averageStars: { $avg: '$stars' },
        star1: { $sum: { $cond: [{ $eq: ['$stars', 1] }, 1, 0] } },
        star2: { $sum: { $cond: [{ $eq: ['$stars', 2] }, 1, 0] } },
        star3: { $sum: { $cond: [{ $eq: ['$stars', 3] }, 1, 0] } },
        star4: { $sum: { $cond: [{ $eq: ['$stars', 4] }, 1, 0] } },
        star5: { $sum: { $cond: [{ $eq: ['$stars', 5] }, 1, 0] } },
        uniqueUsers: { $addToSet: '$user' },
      },
    },
  ]);

  if (!agg) {
    return {
      total: 0,
      averageStars: 0,
      uniqueReviewers: 0,
      distribution: { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
    };
  }

  return {
    total: agg.total,
    averageStars: Number((agg.averageStars || 0).toFixed(2)),
    uniqueReviewers: Array.isArray(agg.uniqueUsers) ? agg.uniqueUsers.length : 0,
    distribution: {
      1: agg.star1 || 0,
      2: agg.star2 || 0,
      3: agg.star3 || 0,
      4: agg.star4 || 0,
      5: agg.star5 || 0,
    },
  };
}

function serializeRating(doc) {
  if (!doc) return null;
  const obj = typeof doc.toJSON === 'function' ? doc.toJSON() : { ...doc };
  const id = obj.id ?? obj._id;
  const userObj = obj.user && typeof obj.user === 'object' ? obj.user : null;
  const adminObj =
    obj.editedByAdmin && typeof obj.editedByAdmin === 'object' ? obj.editedByAdmin : null;

  return {
    id,
    userId: userObj ? userObj.id ?? userObj._id : obj.user ?? null,
    user: userObj
      ? {
          id: userObj.id ?? userObj._id,
          fullName: userObj.fullName || userObj.name || 'User',
          email: userObj.email || '',
          profileImageUrl: userObj.profileImageUrl || null,
          status: userObj.status || 'active',
        }
      : null,
    stars: Number(obj.stars),
    note: obj.note || '',
    editedAt: obj.editedAt || null,
    editedByAdmin: adminObj
      ? {
          id: adminObj.id ?? adminObj._id,
          fullName: adminObj.fullName || adminObj.name || 'Admin',
          email: adminObj.email || '',
        }
      : null,
    createdAt: obj.createdAt || null,
    updatedAt: obj.updatedAt || null,
  };
}

// ---------- Public ----------

export const getPublicSummary = asyncHandler(async (_req, res) => {
  const summary = await computeRatingSummary();
  return ApiResponse.ok(res, 'Rating summary fetched successfully', summary);
});

// ---------- User (Authenticated, cannot delete) ----------

export const createUserRating = asyncHandler(async (req, res) => {
  const { stars, note = '' } = req.body;
  const created = await Rating.create({
    user: req.user._id,
    stars: Number(stars),
    note: String(note || '').trim(),
  });

  const summary = await computeRatingSummary({ user: req.user._id });
  return ApiResponse.created(res, 'Thank you! Your review has been submitted.', {
    rating: serializeRating(created),
    summary,
  });
});

export const listUserRatings = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query, {
    defaultLimit: 10,
    allowedSortFields: ['createdAt', 'updatedAt', 'stars', '_id'],
  });

  const filter = { user: req.user._id };
  if (req.query.stars) {
    filter.stars = Number(req.query.stars);
  }

  const [items, total, summary] = await Promise.all([
    Rating.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Rating.countDocuments(filter),
    computeRatingSummary({ user: req.user._id }),
  ]);

  const paginated = buildPaginatedResult(items, total, page, limit);
  return ApiResponse.ok(res, 'Your reviews fetched successfully', {
    items: paginated.items.map(serializeRating),
    pagination: paginated.pagination,
    summary,
  });
});

export const updateUserRating = asyncHandler(async (req, res) => {
  const rating = await Rating.findById(req.params.id);
  if (!rating) {
    throw ApiError.notFound('Review not found');
  }

  if (String(rating.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You can only edit your own reviews');
  }

  if (req.body.stars !== undefined) {
    rating.stars = Number(req.body.stars);
  }
  if (req.body.note !== undefined) {
    rating.note = String(req.body.note).trim();
  }
  rating.editedAt = new Date();
  await rating.save();

  const summary = await computeRatingSummary({ user: req.user._id });
  return ApiResponse.ok(res, 'Your review has been updated.', {
    rating: serializeRating(rating),
    summary,
  });
});

export const rejectUserRatingDelete = asyncHandler(async (_req, _res) => {
  throw ApiError.forbidden(
    'Users cannot delete reviews. You can edit your review rating or note anytime.'
  );
});

// ---------- Admin (Full view, user-wise list, edit, delete) ----------

export const adminListRatings = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query, {
    defaultLimit: 10,
    allowedSortFields: ['createdAt', 'updatedAt', 'stars', '_id'],
  });

  const filter = {};
  if (req.query.stars) {
    filter.stars = Number(req.query.stars);
  }
  if (req.query.userId) {
    filter.user = Number(req.query.userId);
  }

  const search = String(req.query.search || '').trim();
  if (search) {
    const regex = new RegExp(escapeRegex(search), 'i');
    const matchedUsers = await User.find({
      $or: [{ fullName: regex }, { email: regex }],
    })
      .select('_id')
      .limit(200)
      .lean();
    const userIds = matchedUsers.map((u) => u._id);

    filter.$or = [{ note: regex }, ...(userIds.length > 0 ? [{ user: { $in: userIds } }] : [])];
  }

  const [items, total, stats] = await Promise.all([
    Rating.find(filter)
      .populate('user', 'fullName email profileImageUrl status')
      .populate('editedByAdmin', 'fullName email')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    Rating.countDocuments(filter),
    computeRatingSummary(),
  ]);

  const paginated = buildPaginatedResult(items, total, page, limit);
  return ApiResponse.ok(res, 'Ratings fetched successfully', {
    items: paginated.items.map(serializeRating),
    pagination: paginated.pagination,
    stats,
  });
});

export const adminListRatingsByUser = asyncHandler(async (req, res) => {
  const page = Math.max(1, parseInt(req.query.page, 10) || 1);
  const limit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 10), 100);
  const skip = (page - 1) * limit;

  const sortField = ['latestReviewAt', 'reviewCount', 'averageStars'].includes(req.query.sortBy)
    ? req.query.sortBy
    : 'latestReviewAt';
  const sortDir = req.query.sortOrder === 'asc' ? 1 : -1;

  const search = String(req.query.search || '').trim();
  const userLookupMatch = search
    ? {
        $match: {
          $or: [
            { 'userDoc.fullName': new RegExp(escapeRegex(search), 'i') },
            { 'userDoc.email': new RegExp(escapeRegex(search), 'i') },
          ],
        },
      }
    : null;

  const pipeline = [
    { $sort: { createdAt: -1, _id: -1 } },
    {
      $group: {
        _id: '$user',
        reviewCount: { $sum: 1 },
        averageStars: { $avg: '$stars' },
        latestRatingId: { $first: '$_id' },
        latestStars: { $first: '$stars' },
        latestNote: { $first: '$note' },
        latestReviewAt: { $first: '$createdAt' },
      },
    },
    {
      $lookup: {
        from: 'users',
        localField: '_id',
        foreignField: '_id',
        as: 'userDoc',
      },
    },
    { $unwind: { path: '$userDoc', preserveNullAndEmptyArrays: true } },
    ...(userLookupMatch ? [userLookupMatch] : []),
    { $sort: { [sortField]: sortDir, _id: -1 } },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: limit }],
        meta: [{ $count: 'total' }],
      },
    },
  ];

  const [result] = await Rating.aggregate(pipeline);
  const rawItems = result?.items || [];
  const total = result?.meta?.[0]?.total || 0;

  const items = rawItems.map((row) => ({
    userId: row._id,
    user: {
      id: row._id,
      fullName: row.userDoc?.fullName || 'Deleted / Unknown User',
      email: row.userDoc?.email || '',
      profileImageUrl: row.userDoc?.profileImageUrl || null,
      status: row.userDoc?.status || 'unknown',
    },
    reviewCount: row.reviewCount,
    averageStars: Number((row.averageStars || 0).toFixed(2)),
    latestRatingId: row.latestRatingId,
    latestStars: row.latestStars,
    latestNote: row.latestNote || '',
    latestReviewAt: row.latestReviewAt,
  }));

  return ApiResponse.ok(res, 'User-wise ratings fetched successfully', {
    items,
    pagination: buildPaginationMeta(total, page, limit),
  });
});

export const adminGetRatingById = asyncHandler(async (req, res) => {
  const rating = await Rating.findById(req.params.id)
    .populate('user', 'fullName email profileImageUrl status')
    .populate('editedByAdmin', 'fullName email')
    .lean();

  if (!rating) {
    throw ApiError.notFound('Review not found');
  }

  const userPage = Math.max(1, parseInt(req.query.page, 10) || 1);
  const userLimit = Math.min(Math.max(1, parseInt(req.query.limit, 10) || 5), 50);
  const userSkip = (userPage - 1) * userLimit;
  const ownerId = rating.user?._id ?? rating.user;

  const [userReviews, userTotal, userSummary] = await Promise.all([
    Rating.find({ user: ownerId })
      .populate('editedByAdmin', 'fullName email')
      .sort({ createdAt: -1, _id: -1 })
      .skip(userSkip)
      .limit(userLimit)
      .lean(),
    Rating.countDocuments({ user: ownerId }),
    computeRatingSummary({ user: ownerId }),
  ]);

  return ApiResponse.ok(res, 'Review fetched successfully', {
    rating: serializeRating(rating),
    userSummary,
    userReviews: {
      items: userReviews.map(serializeRating),
      pagination: buildPaginationMeta(userTotal, userPage, userLimit),
    },
  });
});

export const adminUpdateRating = asyncHandler(async (req, res) => {
  const rating = await Rating.findById(req.params.id);
  if (!rating) {
    throw ApiError.notFound('Review not found');
  }

  if (req.body.stars !== undefined) {
    rating.stars = Number(req.body.stars);
  }
  if (req.body.note !== undefined) {
    rating.note = String(req.body.note).trim();
  }
  rating.editedAt = new Date();
  rating.editedByAdmin = req.admin._id;
  await rating.save();

  const populated = await Rating.findById(rating._id)
    .populate('user', 'fullName email profileImageUrl status')
    .populate('editedByAdmin', 'fullName email')
    .lean();

  return ApiResponse.ok(res, 'Review updated successfully', {
    rating: serializeRating(populated),
  });
});

export const adminDeleteRating = asyncHandler(async (req, res) => {
  const rating = await Rating.findByIdAndDelete(req.params.id).lean();
  if (!rating) {
    throw ApiError.notFound('Review not found');
  }

  return ApiResponse.ok(res, 'Review deleted successfully', {
    deletedId: rating._id,
  });
});
