import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const subscriptionSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    plan: {
      type: Number,
      ref: 'SubscriptionPlan',
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ['active', 'cancelled', 'expired', 'pending', 'paused'],
      default: 'active',
      index: true,
    },
    startDate: {
      type: Date,
      required: true,
      default: Date.now,
    },
    endDate: {
      type: Date,
      default: null,
      index: true,
    },
    autoRenew: {
      type: Boolean,
      default: false,
    },
    cancelledAt: {
      type: Date,
      default: null,
    },
    cancellationReason: {
      type: String,
      default: null,
      maxlength: 300,
    },
    creditsGranted: {
      type: Number,
      default: 0,
      min: 0,
    },
    lastPayment: {
      type: Number,
      ref: 'Payment',
      default: null,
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
        delete ret.__v;
        return ret;
      },
    },
  }
);

subscriptionSchema.plugin(seqIdPlugin, 'subscriptions');

subscriptionSchema.index({ user: 1, status: 1 });
subscriptionSchema.index({ status: 1, endDate: 1 });

const Subscription = mongoose.model('Subscription', subscriptionSchema);
export default Subscription;
