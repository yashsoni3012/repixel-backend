import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const aiModelSchema = new mongoose.Schema(
  {
    modelId: {
      type: String,
      required: true,
      unique: true,
      trim: true,
    },
    name: {
      type: String,
      required: true,
      trim: true,
    },
    tool: {
      type: String,
      required: true,
      trim: true,
      lowercase: true,
      match: [/^[a-z][a-z0-9_]{1,63}$/, 'Tool identifier must be lowercase snake_case'],
      index: true,
    },
    description: {
      type: String,
      default: '',
      trim: true,
      maxlength: 500,
    },
    aliases: {
      type: [String],
      default: [],
    },
    version: {
      type: String,
      default: '1.0.0',
    },
    enabled: {
      type: Boolean,
      default: true,
      index: true,
    },
    endpointPath: {
      type: String,
      required: true,
      trim: true,
      match: [/^\/api\/ai\/[a-z0-9-]+$/, 'Endpoint path must match /api/ai/<endpoint>'],
    },
    creditCost: {
      type: Number,
      required: true,
      min: 0,
    },
    timeoutMs: {
      type: Number,
      default: 90000,
      min: 5000,
    },
    maxResolution: {
      width: { type: Number, default: 4096 },
      height: { type: Number, default: 4096 },
    },
    defaultSettings: {
      type: mongoose.Schema.Types.Mixed,
      default: {},
    },
    updatedBy: {
      type: Number,
      ref: 'Admin',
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

aiModelSchema.plugin(seqIdPlugin, 'aimodels');

const AIModel = mongoose.model('AIModel', aiModelSchema);
export default AIModel;
