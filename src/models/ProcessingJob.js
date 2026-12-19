import mongoose from 'mongoose';
import { JOB_STATUS, JOB_STATUS_LIST } from '../constants/jobStatus.js';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const processingJobSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    originalImage: {
      type: Number,
      ref: 'Image',
      required: true,
      index: true,
    },
    outputImage: {
      type: Number,
      ref: 'Image',
      default: null,
    },
    toolName: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [/^[a-z][a-z0-9_]{1,63}$/, 'Invalid tool identifier'],
      index: true,
    },
    modelName: {
      type: String,
      required: true,
      trim: true,
    },
    settings: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    status: {
      type: String,
      enum: JOB_STATUS_LIST,
      default: JOB_STATUS.QUEUED,
      index: true,
    },
    processingStage: {
      type: String,
      enum: ['queued', 'downloading', 'upscaling', 'uploading', 'completed', 'failed', null],
      default: 'queued',
    },
    queueJobId: {
      type: String,
      default: null,
      index: true,
    },
    queuePosition: {
      type: Number,
      default: null,
    },
    attempts: {
      type: Number,
      default: 0,
      min: 0,
    },
    maxAttempts: {
      type: Number,
      default: 3,
      min: 1,
    },
    startedAt: {
      type: Date,
      default: null,
    },
    completedAt: {
      type: Date,
      default: null,
    },
    processingDurationMs: {
      type: Number,
      default: null,
      min: 0,
    },
    timings: {
      queueWaitMs: { type: Number, default: null },
      aiRequestMs: { type: Number, default: null },
      outputDecodeMs: { type: Number, default: null },
      cloudinaryUploadMs: { type: Number, default: null },
      totalEndToEndMs: { type: Number, default: null },
      aiBreakdown: { type: mongoose.Schema.Types.Mixed, default: null },
    },
    originalDimensions: {
      width: { type: Number, default: null },
      height: { type: Number, default: null },
    },
    enhancedDimensions: {
      width: { type: Number, default: null },
      height: { type: Number, default: null },
    },
    upscaleFactor: {
      type: Number,
      default: null,
    },
    enhancementMode: {
      type: String,
      default: null,
    },
    processingMethod: {
      type: String,
      default: null,
    },
    engine: {
      type: String,
      default: null,
    },
    isAIEnhanced: {
      type: Boolean,
      default: null,
    },
    engineNotice: {
      type: String,
      default: null,
    },
    error: {
      code: { type: String, default: null },
      message: { type: String, default: null },
      retryable: { type: Boolean, default: false },
    },
    creditsReserved: {
      type: Number,
      required: true,
      min: 0,
    },
    creditsConsumed: {
      type: Number,
      default: 0,
      min: 0,
    },
    creditsRefunded: {
      type: Number,
      default: 0,
      min: 0,
    },
    cancelledBy: {
      type: String,
      enum: ['user', 'admin', 'system', null],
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

processingJobSchema.plugin(seqIdPlugin, 'processingjobs');

processingJobSchema.index({ user: 1, createdAt: -1 });
processingJobSchema.index({ status: 1, createdAt: -1 });
processingJobSchema.index({ toolName: 1, status: 1 });

const ProcessingJob = mongoose.model('ProcessingJob', processingJobSchema);
export default ProcessingJob;
