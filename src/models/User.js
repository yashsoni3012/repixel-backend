import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { USER_STATUS, USER_STATUS_LIST } from '../constants/jobStatus.js';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const userSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
      minlength: [2, 'Full name must be at least 2 characters'],
      maxlength: [100, 'Full name cannot exceed 100 characters'],
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      match: [/^\S+@\S+\.\S+$/, 'Valid email is required'],
    },
    passwordHash: {
      type: String,
      select: false,
      default: null,
    },
    authProvider: {
      type: String,
      enum: ['local', 'google'],
      default: 'local',
    },
    googleId: {
      type: String,
      sparse: true,
      unique: true,
      select: false,
    },
    profileImage: {
      url: { type: String, default: null },
      publicId: { type: String, default: null },
    },
    isEmailVerified: {
      type: Boolean,
      default: false,
    },
    emailVerificationTokenHash: {
      type: String,
      select: false,
      default: null,
    },
    emailVerificationExpiresAt: {
      type: Date,
      select: false,
      default: null,
    },
    passwordResetTokenHash: {
      type: String,
      select: false,
      default: null,
    },
    passwordResetExpiresAt: {
      type: Date,
      select: false,
      default: null,
    },
    status: {
      type: String,
      enum: USER_STATUS_LIST,
      default: USER_STATUS.ACTIVE,
      index: true,
    },
    credits: {
      type: Number,
      default: 0,
      min: [0, 'Credits cannot be negative'],
    },
    reservedCredits: {
      type: Number,
      default: 0,
      min: [0, 'Reserved credits cannot be negative'],
    },
    creditsExpireAt: {
      type: Date,
      default: null,
    },
    subscription: {
      type: Number,
      ref: 'Subscription',
      default: null,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      select: false,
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
        delete ret.passwordHash;
        delete ret.googleId;
        delete ret.emailVerificationTokenHash;
        delete ret.emailVerificationExpiresAt;
        delete ret.passwordResetTokenHash;
        delete ret.passwordResetExpiresAt;
        delete ret.tokenVersion;
        delete ret.__v;
        return ret;
      },
    },
  }
);

userSchema.plugin(seqIdPlugin, 'users');

userSchema.index({ createdAt: -1 });
userSchema.index({ status: 1, createdAt: -1 });
userSchema.index({ lastLoginAt: -1 });

userSchema.methods.comparePassword = async function comparePassword(candidatePassword) {
  if (!this.passwordHash) return false;
  return bcrypt.compare(candidatePassword, this.passwordHash);
};

userSchema.statics.hashPassword = async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, 12);
};

const User = mongoose.model('User', userSchema);
export default User;
