import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const complaintReplySchema = new mongoose.Schema(
  {
    senderType: {
      type: String,
      enum: ['user', 'admin'],
      required: true,
    },
    senderId: {
      type: Number,
      required: true,
    },
    senderName: {
      type: String,
      required: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 2000,
    },
    createdAt: {
      type: Date,
      default: Date.now,
    },
  },
  { _id: false }
);

const complaintSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    subject: {
      type: String,
      required: [true, 'Complaint subject is required'],
      trim: true,
      maxlength: 200,
    },
    description: {
      type: String,
      required: [true, 'Complaint description is required'],
      trim: true,
      maxlength: 4000,
    },
    category: {
      type: String,
      enum: ['billing', 'processing', 'credits', 'account', 'bug', 'other'],
      default: 'other',
      index: true,
    },
    priority: {
      type: String,
      enum: ['low', 'medium', 'high', 'urgent'],
      default: 'medium',
      index: true,
    },
    status: {
      type: String,
      enum: ['open', 'in_progress', 'resolved', 'closed'],
      default: 'open',
      index: true,
    },
    relatedJob: {
      type: Number,
      ref: 'ProcessingJob',
      default: null,
    },
    relatedPayment: {
      type: Number,
      ref: 'Payment',
      default: null,
    },
    assignedAdmin: {
      type: Number,
      ref: 'Admin',
      default: null,
    },
    replies: {
      type: [complaintReplySchema],
      default: [],
    },
    resolvedAt: {
      type: Date,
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

complaintSchema.plugin(seqIdPlugin, 'complaints');

complaintSchema.index({ status: 1, priority: 1, createdAt: -1 });

const Complaint = mongoose.model('Complaint', complaintSchema);
export default Complaint;
