import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const paymentSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    purpose: {
      type: String,
      enum: ['subscription', 'credits'],
      required: true,
      index: true,
    },
    plan: {
      type: Number,
      ref: 'SubscriptionPlan',
      default: null,
    },
    subscription: {
      type: Number,
      ref: 'Subscription',
      default: null,
    },
    coupon: {
      type: Number,
      ref: 'Coupon',
      default: null,
    },
    creditsPurchased: {
      type: Number,
      default: 0,
      min: 0,
    },
    originalAmount: {
      type: Number,
      required: true,
      min: 0,
    },
    discountAmount: {
      type: Number,
      default: 0,
      min: 0,
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    amountPaise: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    razorpayOrderId: {
      type: String,
      required: true,
      unique: true,
    },
    razorpayPaymentId: {
      type: String,
      sparse: true,
      unique: true,
    },
    razorpaySignature: {
      type: String,
      select: false,
      default: null,
    },
    status: {
      type: String,
      enum: ['created', 'authorized', 'captured', 'failed', 'refunded', 'partially_refunded'],
      default: 'created',
      index: true,
    },
    fulfilled: {
      type: Boolean,
      default: false,
      index: true,
    },
    fulfilledAt: {
      type: Date,
      default: null,
    },
    failureReason: {
      type: String,
      default: null,
    },
    refund: {
      razorpayRefundId: { type: String, default: null },
      amount: { type: Number, default: 0 },
      status: { type: String, enum: ['none', 'pending', 'processed', 'failed'], default: 'none' },
      reason: { type: String, default: null },
      refundedAt: { type: Date, default: null },
      initiatedBy: { type: Number, ref: 'Admin', default: null },
    },
    webhookEventsProcessed: {
      type: [String],
      default: [],
    },
    receipt: {
      type: String,
      required: true,
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        if (typeof ret._id === 'number') {
          ret.id = ret._id;
          delete ret._id;
        }
        delete ret.razorpaySignature;
        delete ret.__v;
        return ret;
      },
    },
  }
);

paymentSchema.plugin(seqIdPlugin, 'payments');

paymentSchema.index({ user: 1, createdAt: -1 });
paymentSchema.index({ status: 1, createdAt: -1 });

const Payment = mongoose.model('Payment', paymentSchema);
export default Payment;
