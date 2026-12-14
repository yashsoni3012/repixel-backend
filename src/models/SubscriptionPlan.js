import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const subscriptionPlanSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Plan name is required'],
      trim: true,
      maxlength: 80,
    },
    slug: {
      type: String,
      required: [true, 'Plan slug is required'],
      unique: true,
      lowercase: true,
      trim: true,
    },
    description: {
      type: String,
      default: '',
      maxlength: 500,
    },
    price: {
      type: Number,
      required: true,
      min: [0, 'Plan price cannot be negative'],
    },
    currency: {
      type: String,
      default: 'INR',
      uppercase: true,
      trim: true,
    },
    billingCycle: {
      type: String,
      enum: ['monthly', 'yearly', 'lifetime', 'free'],
      default: 'monthly',
    },
    durationDays: {
      type: Number,
      required: true,
      min: 0,
    },
    monthlyCredits: {
      type: Number,
      required: true,
      min: 0,
    },
    maxUploadSizeMb: {
      type: Number,
      default: 15,
      min: 1,
    },
    features: {
      type: [String],
      default: [],
    },
    allowedTools: {
      type: [String],
      default: [],
    },
    priorityQueue: {
      type: Boolean,
      default: false,
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    sortOrder: {
      type: Number,
      default: 0,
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

subscriptionPlanSchema.plugin(seqIdPlugin, 'subscriptionplans');

subscriptionPlanSchema.index({ isActive: 1, sortOrder: 1 });

const SubscriptionPlan = mongoose.model('SubscriptionPlan', subscriptionPlanSchema);
export default SubscriptionPlan;
