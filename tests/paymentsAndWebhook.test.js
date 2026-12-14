import crypto from 'crypto';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Payment from '../src/models/Payment.js';
import {
  verifyRazorpayPaymentSignature,
  verifyRazorpayWebhookSignature,
  fulfillCapturedPayment,
} from '../src/services/paymentService.js';
import * as creditService from '../src/services/creditService.js';
import { generateUserAccessToken } from '../src/utils/generateToken.js';
import { USER_STATUS } from '../src/constants/jobStatus.js';

describe('Razorpay Payment Verification & Webhook Idempotency', () => {
  const userId = 1;
  const activeUser = {
    _id: userId,
    email: 'buyer@repixel.ai',
    fullName: 'Buyer User',
    status: USER_STATUS.ACTIVE,
    tokenVersion: 0,
  };

  let authToken;

  beforeEach(() => {
    vi.restoreAllMocks();
    authToken = generateUserAccessToken(activeUser);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(activeUser),
    });
  });

  it('verifies valid Razorpay payment HMAC signature and rejects tampered signatures', () => {
    const orderId = 'order_Test123';
    const paymentId = 'pay_Test456';
    const validSignature = crypto
      .createHmac('sha256', process.env.RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');

    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: validSignature,
      })
    ).toBe(true);

    expect(
      verifyRazorpayPaymentSignature({
        razorpayOrderId: orderId,
        razorpayPaymentId: paymentId,
        razorpaySignature: '0'.repeat(64),
      })
    ).toBe(false);
  });

  it('rejects payment verification endpoint with invalid signature', async () => {
    const paymentDoc = {
      _id: 201,
      user: userId,
      razorpayOrderId: 'order_ABC',
      status: 'created',
      save: vi.fn().mockResolvedValue(true),
    };
    vi.spyOn(Payment, 'findOne').mockResolvedValue(paymentDoc);

    const res = await request(app)
      .post('/api/v1/payments/verify')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        razorpay_order_id: 'order_ABC',
        razorpay_payment_id: 'pay_XYZ',
        razorpay_signature: 'invalid_sig_000000',
      });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toContain('signature verification failed');
    expect(paymentDoc.status).toBe('failed');
  });

  it('rejects webhook requests with invalid X-Razorpay-Signature', async () => {
    const payload = {
      event: 'payment.captured',
      payload: { payment: { entity: { id: 'pay_1', order_id: 'order_1' } } },
    };

    const res = await request(app)
      .post('/api/v1/payments/webhook')
      .set('X-Razorpay-Signature', 'forged_signature')
      .send(payload);

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('processes valid webhook once and ignores duplicate deliveries idempotently', async () => {
    const paymentId = 202;
    const payload = {
      event: 'payment.captured',
      payload: {
        payment: {
          entity: {
            id: 'pay_Webhook1',
            order_id: 'order_Webhook1',
            amount: 50000,
            currency: 'INR',
          },
        },
      },
    };
    const rawBody = JSON.stringify(payload);
    const validWebhookSig = crypto
      .createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
      .update(rawBody)
      .digest('hex');

    expect(verifyRazorpayWebhookSignature(rawBody, validWebhookSig)).toBe(true);

    // First delivery: not yet fulfilled; second delivery: already has eventId in webhookEventsProcessed
    const unfulfilledRecord = {
      _id: paymentId,
      user: userId,
      purpose: 'credits',
      creditsPurchased: 100,
      amountPaise: 50000,
      currency: 'INR',
      razorpayOrderId: 'order_Webhook1',
      fulfilled: false,
      webhookEventsProcessed: [],
    };
    const fulfilledRecord = {
      ...unfulfilledRecord,
      fulfilled: true,
      status: 'captured',
      razorpayPaymentId: 'pay_Webhook1',
      webhookEventsProcessed: ['evt_123'],
    };

    vi.spyOn(Payment, 'findOne')
      .mockResolvedValueOnce(unfulfilledRecord) // outer check in handleRazorpayWebhook
      .mockReturnValueOnce({ session: vi.fn().mockResolvedValue(unfulfilledRecord) }) // 1st fulfill
      .mockResolvedValueOnce(fulfilledRecord) // outer check 2nd call
      .mockReturnValueOnce({ session: vi.fn().mockResolvedValue(fulfilledRecord) }); // 2nd fulfill

    vi.spyOn(Payment, 'findOneAndUpdate').mockResolvedValueOnce(fulfilledRecord);
    const grantSpy = vi.spyOn(creditService, 'grantCredits').mockResolvedValue({
      deduplicated: false,
    });

    const firstRes = await request(app)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', validWebhookSig)
      .set('X-Razorpay-Event-Id', 'evt_123')
      .send(rawBody);

    expect(firstRes.status).toBe(200);
    expect(firstRes.body.data.alreadyFulfilled).toBe(false);
    expect(grantSpy).toHaveBeenCalledTimes(1);

    const secondRes = await request(app)
      .post('/api/v1/payments/webhook')
      .set('Content-Type', 'application/json')
      .set('X-Razorpay-Signature', validWebhookSig)
      .set('X-Razorpay-Event-Id', 'evt_123')
      .send(rawBody);

    expect(secondRes.status).toBe(200);
    expect(secondRes.body.data.alreadyFulfilled).toBe(true);
    // Credits were NOT granted a second time
    expect(grantSpy).toHaveBeenCalledTimes(1);
  });

  it('prevents double fulfillment when atomic lock returns null', async () => {
    const paymentObj = {
      _id: 203,
      user: userId,
      purpose: 'credits',
      creditsPurchased: 50,
      fulfilled: true,
      webhookEventsProcessed: [],
    };

    vi.spyOn(Payment, 'findOne').mockReturnValue({
      session: vi.fn().mockResolvedValue(paymentObj),
    });
    vi.spyOn(Payment, 'findOneAndUpdate').mockResolvedValue(null);
    const grantSpy = vi.spyOn(creditService, 'grantCredits');

    const res = await fulfillCapturedPayment({
      razorpayOrderId: 'order_race',
      razorpayPaymentId: 'pay_race',
    });

    expect(res.alreadyFulfilled).toBe(true);
    expect(grantSpy).not.toHaveBeenCalled();
  });
});
