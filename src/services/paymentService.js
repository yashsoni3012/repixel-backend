import crypto from 'crypto';
import env from '../config/env.js';
import { getRazorpayClient, isRazorpayConfigured } from '../config/razorpay.js';
import { withTransaction } from '../config/db.js';
import Payment from '../models/Payment.js';
import SubscriptionPlan from '../models/SubscriptionPlan.js';
import Coupon from '../models/Coupon.js';
import SystemSetting from '../models/SystemSetting.js';
import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import { CREDIT_TRANSACTION_TYPES } from '../constants/creditRules.js';
import { grantCredits } from './creditService.js';
import { activateUserSubscription } from './subscriptionService.js';
import { sendPaymentReceiptEmail } from './emailService.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';

const DEFAULT_PRICE_PER_CREDIT_INR = 5;

async function getCreditPackPricePerCredit() {
  const setting = await SystemSetting.findOne({
    key: 'creditPackPricePerCreditInr',
  }).lean();
  if (setting && typeof setting.value === 'number' && setting.value > 0) {
    return setting.value;
  }
  return DEFAULT_PRICE_PER_CREDIT_INR;
}

async function applyCouponIfProvided({ couponCode, purpose, originalAmount, userId }) {
  if (!couponCode) {
    return { coupon: null, discountAmount: 0, finalAmount: originalAmount };
  }

  const now = new Date();
  const coupon = await Coupon.findOne({
    code: couponCode.toUpperCase(),
    isActive: true,
    startsAt: { $lte: now },
    expiresAt: { $gt: now },
  });

  if (!coupon) {
    throw ApiError.badRequest('Invalid or expired coupon code');
  }

  if (coupon.applicableTo !== 'all' && coupon.applicableTo !== purpose) {
    throw ApiError.badRequest(`Coupon is not applicable for ${purpose} purchases`);
  }

  if (coupon.usageLimit !== null && coupon.usedCount >= coupon.usageLimit) {
    throw ApiError.badRequest('Coupon usage limit has been reached');
  }

  if (originalAmount < coupon.minOrderAmount) {
    throw ApiError.badRequest(
      `Minimum order amount of ${coupon.minOrderAmount} is required for this coupon`
    );
  }

  const userUsedCount = await Payment.countDocuments({
    user: userId,
    coupon: coupon._id,
    status: { $in: ['captured', 'authorized'] },
  });

  if (userUsedCount >= coupon.perUserLimit) {
    throw ApiError.badRequest('You have already reached the usage limit for this coupon');
  }

  let discount =
    coupon.discountType === 'percentage'
      ? (originalAmount * coupon.discountValue) / 100
      : coupon.discountValue;

  if (coupon.maxDiscountAmount !== null && discount > coupon.maxDiscountAmount) {
    discount = coupon.maxDiscountAmount;
  }

  discount = Math.min(Number(discount.toFixed(2)), originalAmount);
  const finalAmount = Math.max(0, Number((originalAmount - discount).toFixed(2)));

  return { coupon, discountAmount: discount, finalAmount };
}

export async function createPaymentOrder(userId, payload) {
  if (!isRazorpayConfigured()) {
    throw ApiError.serviceUnavailable('Razorpay payment gateway is not configured');
  }

  const { purpose, planId, creditPackCredits, couponCode } = payload;

  let originalAmount = 0;
  let currency = 'INR';
  let plan = null;
  let creditsPurchased = 0;

  if (purpose === 'subscription') {
    plan = await SubscriptionPlan.findById(planId);
    if (!plan || !plan.isActive) {
      throw ApiError.notFound('Subscription plan not found or inactive');
    }
    if (plan.price <= 0) {
      throw ApiError.badRequest('Free plans do not require a payment order');
    }
    originalAmount = plan.price;
    currency = plan.currency || 'INR';
    creditsPurchased = plan.monthlyCredits;
  } else {
    const unitPrice = await getCreditPackPricePerCredit();
    creditsPurchased = creditPackCredits;
    originalAmount = Number((creditsPurchased * unitPrice).toFixed(2));
  }

  const { coupon, discountAmount, finalAmount } = await applyCouponIfProvided({
    couponCode,
    purpose,
    originalAmount,
    userId,
  });

  if (finalAmount <= 0) {
    throw ApiError.badRequest('Payable order amount must be greater than zero');
  }

  const amountPaise = Math.round(finalAmount * 100);
  const receipt = `rpx_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const razorpay = getRazorpayClient();
  const order = await razorpay.orders.create({
    amount: amountPaise,
    currency,
    receipt,
    notes: {
      userId: String(userId),
      purpose,
      planId: plan ? String(plan._id) : '',
      creditsPurchased: String(creditsPurchased),
    },
  });

  // Store payment record BEFORE returning order to frontend
  const payment = await Payment.create({
    user: userId,
    purpose,
    plan: plan?._id || null,
    coupon: coupon?._id || null,
    creditsPurchased,
    originalAmount,
    discountAmount,
    amount: finalAmount,
    amountPaise,
    currency,
    razorpayOrderId: order.id,
    status: 'created',
    receipt,
    metadata: {
      orderNotes: order.notes || {},
    },
  });

  return {
    payment,
    razorpayOrder: {
      id: order.id,
      amount: order.amount,
      currency: order.currency,
      receipt: order.receipt,
    },
    razorpayKeyId: env.razorpay.keyId,
  };
}

export function verifyRazorpayPaymentSignature({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature,
}) {
  if (!env.razorpay.keySecret) {
    throw ApiError.serviceUnavailable('Razorpay secret is not configured');
  }

  const body = `${razorpayOrderId}|${razorpayPaymentId}`;
  const expectedSignature = crypto
    .createHmac('sha256', env.razorpay.keySecret)
    .update(body)
    .digest('hex');

  const sigBuf = Buffer.from(String(razorpaySignature));
  const expBuf = Buffer.from(expectedSignature);
  if (sigBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export function verifyRazorpayWebhookSignature(rawBody, signatureHeader) {
  if (!env.razorpay.webhookSecret || !signatureHeader || !rawBody) {
    return false;
  }

  const expected = crypto
    .createHmac('sha256', env.razorpay.webhookSecret)
    .update(rawBody)
    .digest('hex');

  const sigBuf = Buffer.from(String(signatureHeader));
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function fulfillCapturedPayment({
  razorpayOrderId,
  razorpayPaymentId,
  razorpaySignature = null,
  webhookEventId = null,
}) {
  return withTransaction(async (session) => {
    const existing = await Payment.findOne({ razorpayOrderId }).session(session);
    if (!existing) {
      throw ApiError.notFound('Payment order not found');
    }

    if (webhookEventId && existing.webhookEventsProcessed.includes(webhookEventId)) {
      return { payment: existing, alreadyFulfilled: true };
    }

    // Atomic idempotency gate: transition fulfilled false -> true only once
    const updateOps = {
      $set: {
        razorpayPaymentId,
        status: 'captured',
        fulfilled: true,
        fulfilledAt: new Date(),
      },
    };
    if (razorpaySignature) {
      updateOps.$set.razorpaySignature = razorpaySignature;
    }
    if (webhookEventId) {
      updateOps.$addToSet = { webhookEventsProcessed: webhookEventId };
    }

    const lockedPayment = await Payment.findOneAndUpdate(
      { _id: existing._id, fulfilled: false },
      updateOps,
      { new: true, session }
    );

    if (!lockedPayment) {
      if (webhookEventId) {
        await Payment.updateOne(
          { _id: existing._id },
          { $addToSet: { webhookEventsProcessed: webhookEventId } },
          session ? { session } : {}
        );
      }
      return { payment: existing, alreadyFulfilled: true };
    }

    if (lockedPayment.coupon) {
      await Coupon.updateOne(
        { _id: lockedPayment.coupon },
        { $inc: { usedCount: 1 } },
        session ? { session } : {}
      );
    }

    if (lockedPayment.purpose === 'subscription' && lockedPayment.plan) {
      const subscription = await activateUserSubscription({
        userId: lockedPayment.user,
        planId: lockedPayment.plan,
        paymentId: lockedPayment._id,
        idempotencyKey: `payment-sub-${lockedPayment._id}`,
        session,
      });

      lockedPayment.subscription = subscription._id;
      await lockedPayment.save(session ? { session } : undefined);
    } else if (lockedPayment.purpose === 'credits' && lockedPayment.creditsPurchased > 0) {
      await grantCredits({
        userId: lockedPayment.user,
        amount: lockedPayment.creditsPurchased,
        type: CREDIT_TRANSACTION_TYPES.PURCHASE,
        description: `Purchased ${lockedPayment.creditsPurchased} credits`,
        referenceType: 'Payment',
        referenceId: lockedPayment._id,
        idempotencyKey: `payment-credits-${lockedPayment._id}`,
        session,
      });
    }

    return { payment: lockedPayment, alreadyFulfilled: false };
  });
}

export async function verifyAndCapturePayment(userId, payload) {
  const { razorpay_order_id, razorpay_payment_id, razorpay_signature } = payload;

  const payment = await Payment.findOne({ razorpayOrderId: razorpay_order_id });
  if (!payment) {
    throw ApiError.notFound('Payment order not found');
  }

  if (String(payment.user) !== String(userId)) {
    throw ApiError.forbidden('You do not own this payment order');
  }

  const isSignatureValid = verifyRazorpayPaymentSignature({
    razorpayOrderId: razorpay_order_id,
    razorpayPaymentId: razorpay_payment_id,
    razorpaySignature: razorpay_signature,
  });

  if (!isSignatureValid) {
    payment.status = 'failed';
    payment.failureReason = 'Invalid Razorpay payment signature';
    await payment.save();
    throw ApiError.badRequest('Payment signature verification failed');
  }

  // Verify payment amount & currency directly with Razorpay server when configured
  const razorpay = getRazorpayClient();
  if (razorpay) {
    const remotePayment = await razorpay.payments.fetch(razorpay_payment_id);
    if (
      remotePayment.order_id !== razorpay_order_id ||
      Number(remotePayment.amount) !== Number(payment.amountPaise) ||
      String(remotePayment.currency).toUpperCase() !== payment.currency
    ) {
      payment.status = 'failed';
      payment.failureReason = 'Payment amount or currency mismatch with gateway';
      await payment.save();
      throw ApiError.badRequest('Payment amount or currency mismatch');
    }
  }

  const result = await fulfillCapturedPayment({
    razorpayOrderId: razorpay_order_id,
    razorpayPaymentId: razorpay_payment_id,
    razorpaySignature: razorpay_signature,
  });

  if (!result.alreadyFulfilled) {
    const user = await User.findById(userId);
    if (user) {
      await sendPaymentReceiptEmail(user, result.payment).catch(() => {});
    }
  }

  return result;
}

export async function markPaymentFailed(userId, { razorpay_order_id, reason }) {
  const payment = await Payment.findOne({ razorpayOrderId: razorpay_order_id });
  if (!payment) {
    throw ApiError.notFound('Payment order not found');
  }

  if (String(payment.user) !== String(userId)) {
    throw ApiError.forbidden('You do not own this payment order');
  }

  if (payment.fulfilled) {
    return payment;
  }

  payment.status = 'failed';
  payment.failureReason = reason || 'Payment failed on checkout';
  await payment.save();
  return payment;
}

export async function handleRazorpayWebhook({ rawBody, signature, eventId, body }) {
  if (!verifyRazorpayWebhookSignature(rawBody, signature)) {
    throw ApiError.unauthorized('Invalid Razorpay webhook signature');
  }

  const event = body?.event;
  const paymentEntity = body?.payload?.payment?.entity;

  if (!event || !paymentEntity) {
    return { handled: false, reason: 'ignored_event_shape' };
  }

  const orderId = paymentEntity.order_id;
  const paymentId = paymentEntity.id;

  if (event === 'payment.captured') {
    const existing = await Payment.findOne({ razorpayOrderId: orderId });
    if (!existing) {
      return { handled: false, reason: 'order_not_found' };
    }

    if (
      Number(paymentEntity.amount) !== Number(existing.amountPaise) ||
      String(paymentEntity.currency).toUpperCase() !== existing.currency
    ) {
      throw ApiError.badRequest('Webhook payment amount/currency mismatch');
    }

    const result = await fulfillCapturedPayment({
      razorpayOrderId: orderId,
      razorpayPaymentId: paymentId,
      webhookEventId: eventId || `captured-${paymentId}`,
    });
    return { handled: true, event, ...result };
  }

  if (event === 'payment.failed') {
    await Payment.updateOne(
      { razorpayOrderId: orderId, fulfilled: false },
      {
        $set: {
          status: 'failed',
          razorpayPaymentId: paymentId,
          failureReason: paymentEntity.error_description || 'Payment failed',
        },
        ...(eventId ? { $addToSet: { webhookEventsProcessed: eventId } } : {}),
      }
    );
    return { handled: true, event };
  }

  if (event === 'refund.processed') {
    const refundEntity = body?.payload?.refund?.entity;
    await Payment.updateOne(
      { razorpayPaymentId: paymentId },
      {
        $set: {
          status: 'refunded',
          'refund.status': 'processed',
          'refund.razorpayRefundId': refundEntity?.id || null,
          'refund.refundedAt': new Date(),
        },
        ...(eventId ? { $addToSet: { webhookEventsProcessed: eventId } } : {}),
      }
    );
    return { handled: true, event };
  }

  return { handled: false, reason: 'unhandled_event_type' };
}

export async function initiateRefund(paymentId, { amount, reason }, adminId) {
  const payment = await Payment.findById(paymentId);
  if (!payment) {
    throw ApiError.notFound('Payment not found');
  }

  if (payment.status !== 'captured' || !payment.razorpayPaymentId) {
    throw ApiError.badRequest('Only captured payments can be refunded');
  }

  if (payment.refund?.status === 'processed') {
    throw ApiError.conflict('Payment has already been refunded');
  }

  const razorpay = getRazorpayClient();
  if (!razorpay) {
    throw ApiError.serviceUnavailable('Razorpay payment gateway is not configured');
  }

  const refundAmountInr = amount ? Number(amount) : payment.amount;
  if (refundAmountInr <= 0 || refundAmountInr > payment.amount) {
    throw ApiError.badRequest('Refund amount must be between 0 and payment amount');
  }

  const refundPaise = Math.round(refundAmountInr * 100);
  const rzRefund = await razorpay.payments.refund(payment.razorpayPaymentId, {
    amount: refundPaise,
    notes: { reason, adminId: String(adminId) },
  });

  payment.status = refundAmountInr < payment.amount ? 'partially_refunded' : 'refunded';
  payment.refund = {
    razorpayRefundId: rzRefund.id,
    amount: refundAmountInr,
    status: rzRefund.status === 'processed' ? 'processed' : 'pending',
    reason,
    refundedAt: new Date(),
    initiatedBy: adminId,
  };
  await payment.save();

  return payment;
}

export async function listUserPayments(userId, query = {}) {
  const { page, limit, skip, sort } = parsePagination(query);
  const filter = { user: userId };
  if (query.status) filter.status = query.status;

  const [items, total] = await Promise.all([
    Payment.find(filter).populate('plan', 'name slug').sort(sort).skip(skip).limit(limit).lean(),
    Payment.countDocuments(filter),
  ]);

  return buildPaginatedResult(items, total, page, limit);
}
