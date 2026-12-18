import mongoose from 'mongoose';
import { IMAGE_STATUS, IMAGE_STATUS_LIST } from '../constants/jobStatus.js';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const imageMetadataSchema = new mongoose.Schema(
  {
    width: { type: Number, required: true, min: 1 },
    height: { type: Number, required: true, min: 1 },
    format: { type: String, required: true, lowercase: true },
    mimeType: { type: String, required: true },
    sizeBytes: { type: Number, required: true, min: 1 },
  },
  { _id: false }
);

const imageSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    kind: {
      type: String,
      enum: ['original', 'processed'],
      default: 'original',
      index: true,
    },
    parentImage: {
      type: Number,
      ref: 'Image',
      default: null,
    },
    processingJob: {
      type: Number,
      ref: 'ProcessingJob',
      default: null,
    },
    originalFileName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 255,
    },
    storageProvider: {
      type: String,
      enum: ['cloudinary', 's3'],
      default: 'cloudinary',
    },
    publicId: {
      type: String,
      sparse: true,
      index: true,
    },
    storageKey: {
      type: String,
      required: true,
      unique: true,
    },
    folder: {
      type: String,
      default: 'repixel/originals',
    },
    secureUrl: {
      type: String,
      required: true,
    },
    optimizedUrl: {
      type: String,
      default: null,
    },
    thumbnailUrl: {
      type: String,
      default: null,
    },
    thumbnailPublicId: {
      type: String,
      default: null,
    },
    resourceType: {
      type: String,
      default: 'image',
    },
    accessType: {
      type: String,
      enum: ['authenticated', 'private', 'upload'],
      default: 'authenticated',
    },
    metadata: {
      type: imageMetadataSchema,
      required: true,
    },
    status: {
      type: String,
      enum: IMAGE_STATUS_LIST,
      default: IMAGE_STATUS.ACTIVE,
      index: true,
    },
    moderationReason: {
      type: String,
      default: null,
    },
    isTemporary: {
      type: Boolean,
      default: false,
      index: true,
    },
    expiresAt: {
      type: Date,
      default: null,
      index: true,
    },
    deletedAt: {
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

imageSchema.plugin(seqIdPlugin, 'images');

imageSchema.index({ user: 1, createdAt: -1 });
imageSchema.index({ status: 1, createdAt: -1 });

imageSchema.index(
  { processingJob: 1 },
  {
    unique: true,
    partialFilterExpression: {
      kind: 'processed',
      processingJob: { $type: 'number' },
    },
  }
);

const Image = mongoose.model('Image', imageSchema);
export default Image;
