import mongoose from 'mongoose';
import { CREDIT_TRANSACTION_TYPE_LIST } from '../constants/creditRules.js';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const creditTransactionSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    type: {
      type: String,
      enum: CREDIT_TRANSACTION_TYPE_LIST,
      required: true,
      index: true,
    },
    amount: {
      type: Number,
      required: true,
    },
    balanceBefore: {
      type: Number,
      required: true,
      min: 0,
    },
    balanceAfter: {
      type: Number,
      required: true,
      min: 0,
    },
    description: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500,
    },
    idempotencyKey: {
      type: String,
      sparse: true,
      unique: true,
    },
    referenceType: {
      type: String,
      enum: ['ProcessingJob', 'Payment', 'Subscription', 'Admin', 'System', null],
      default: null,
    },
    referenceId: {
      type: Number,
      default: null,
    },
    performedByAdmin: {
      type: Number,
      ref: 'Admin',
      default: null,
    },
    expiresAt: {
      type: Date,
      default: null,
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
        delete ret.__v;
        return ret;
      },
    },
  }
);

creditTransactionSchema.plugin(seqIdPlugin, 'credittransactions');

creditTransactionSchema.index({ user: 1, createdAt: -1 });
creditTransactionSchema.index({ type: 1, createdAt: -1 });
creditTransactionSchema.index({ referenceType: 1, referenceId: 1 });

const CreditTransaction = mongoose.model('CreditTransaction', creditTransactionSchema);
export default CreditTransaction;
