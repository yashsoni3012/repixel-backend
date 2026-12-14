import Payment from '../models/Payment.js';
import ApiError from '../utils/ApiError.js';
import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import * as paymentService from '../services/paymentService.js';

export const createOrder = asyncHandler(async (req, res) => {
  const result = await paymentService.createPaymentOrder(req.user._id, req.body);
  return ApiResponse.created(res, 'Razorpay payment order created', result);
});

export const verifyPayment = asyncHandler(async (req, res) => {
  const result = await paymentService.verifyAndCapturePayment(req.user._id, req.body);
  return ApiResponse.ok(res, 'Payment verified and fulfilled successfully', result);
});

export const reportFailure = asyncHandler(async (req, res) => {
  const payment = await paymentService.markPaymentFailed(req.user._id, req.body);
  return ApiResponse.ok(res, 'Payment failure recorded', { payment });
});

export const razorpayWebhook = asyncHandler(async (req, res) => {
  const signature = req.headers['x-razorpay-signature'];
  const eventId = req.headers['x-razorpay-event-id'];
  const rawBody = req.rawBody ? req.rawBody.toString('utf8') : JSON.stringify(req.body);

  const result = await paymentService.handleRazorpayWebhook({
    rawBody,
    signature,
    eventId,
    body: req.body,
  });

  return ApiResponse.ok(res, 'Webhook processed', result);
});

export const getPaymentHistory = asyncHandler(async (req, res) => {
  const result = await paymentService.listUserPayments(req.user._id, req.query);
  return ApiResponse.ok(res, 'Payment history fetched successfully', result);
});

export const getPaymentById = asyncHandler(async (req, res) => {
  const payment = await Payment.findById(req.params.id).populate('plan', 'name slug');
  if (!payment) {
    throw ApiError.notFound('Payment record not found');
  }
  if (String(payment.user) !== String(req.user._id)) {
    throw ApiError.forbidden('You do not have access to this payment record');
  }
  return ApiResponse.ok(res, 'Payment fetched successfully', { payment });
});
