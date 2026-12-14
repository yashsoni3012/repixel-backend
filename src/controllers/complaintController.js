import Complaint from '../models/Complaint.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';

export const createComplaint = asyncHandler(async (req, res) => {
  const complaint = await Complaint.create({
    user: req.user._id,
    subject: req.body.subject,
    description: req.body.description,
    category: req.body.category,
    priority: req.body.priority,
    relatedJob: req.body.relatedJob || null,
    relatedPayment: req.body.relatedPayment || null,
  });

  return ApiResponse.created(res, 'Complaint submitted successfully', { complaint });
});

export const listUserComplaints = asyncHandler(async (req, res) => {
  const { page, limit, skip, sort } = parsePagination(req.query);
  const filter = { user: req.user._id };
  if (req.query.status) filter.status = req.query.status;

  const [items, total] = await Promise.all([
    Complaint.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Complaint.countDocuments(filter),
  ]);

  return ApiResponse.ok(
    res,
    'Complaints fetched successfully',
    buildPaginatedResult(items, total, page, limit)
  );
});

export const getUserComplaintById = asyncHandler(async (req, res) => {
  const complaint = await Complaint.findById(req.params.id).lean();
  if (!complaint) {
    throw ApiError.notFound('Complaint not found');
  }
  if (String(complaint.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have access to this complaint');
  }

  return ApiResponse.ok(res, 'Complaint fetched successfully', { complaint });
});

export const replyToComplaint = asyncHandler(async (req, res) => {
  const complaint = await Complaint.findById(req.params.id);
  if (!complaint) {
    throw ApiError.notFound('Complaint not found');
  }
  if (String(complaint.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have access to this complaint');
  }

  if (complaint.status === 'closed') {
    throw ApiError.badRequest('Cannot reply to a closed complaint');
  }

  complaint.replies.push({
    senderType: 'user',
    senderId: req.user._id,
    senderName: req.user.fullName,
    message: req.body.message,
  });
  await complaint.save();

  return ApiResponse.ok(res, 'Reply added successfully', { complaint });
});
