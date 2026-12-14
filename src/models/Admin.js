import mongoose from 'mongoose';
import bcrypt from 'bcrypt';
import { ADMIN_ROLES, ADMIN_ROLE_LIST, PERMISSIONS } from '../constants/roles.js';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const adminSchema = new mongoose.Schema(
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
      required: [true, 'Password hash is required'],
      select: false,
    },
    role: {
      type: String,
      enum: ADMIN_ROLE_LIST,
      default: ADMIN_ROLES.SUPPORT_ADMIN,
      required: true,
      index: true,
    },
    permissions: {
      type: [String],
      enum: Object.values(PERMISSIONS),
      default: [],
    },
    isActive: {
      type: Boolean,
      default: true,
      index: true,
    },
    lastLoginAt: {
      type: Date,
      default: null,
    },
    createdBy: {
      type: Number,
      ref: 'Admin',
      default: null,
    },
    tokenVersion: {
      type: Number,
      default: 0,
      select: false,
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
        delete ret.tokenVersion;
        delete ret.__v;
        return ret;
      },
    },
  }
);

adminSchema.plugin(seqIdPlugin, 'admins');

adminSchema.index({ role: 1, isActive: 1 });

adminSchema.methods.comparePassword = async function comparePassword(candidatePassword) {
  if (!this.passwordHash) return false;
  return bcrypt.compare(candidatePassword, this.passwordHash);
};

adminSchema.statics.hashPassword = async function hashPassword(plainPassword) {
  return bcrypt.hash(plainPassword, 12);
};

const Admin = mongoose.model('Admin', adminSchema);
export default Admin;
