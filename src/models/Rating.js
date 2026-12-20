import mongoose from 'mongoose';
import { seqIdPlugin } from '../utils/seqIdPlugin.js';

const ratingSchema = new mongoose.Schema(
  {
    user: {
      type: Number,
      ref: 'User',
      required: true,
      index: true,
    },
    stars: {
      type: Number,
      required: [true, 'Star rating is required'],
      min: [1, 'Rating must be between 1 and 5 stars'],
      max: [5, 'Rating must be between 1 and 5 stars'],
      validate: {
        validator: Number.isInteger,
        message: 'Rating must be a whole number between 1 and 5',
      },
      index: true,
    },
    note: {
      type: String,
      trim: true,
      maxlength: [2000, 'Review note cannot exceed 2000 characters'],
      default: '',
    },
    editedAt: {
      type: Date,
      default: null,
    },
    editedByAdmin: {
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

ratingSchema.plugin(seqIdPlugin, 'ratings');

ratingSchema.index({ user: 1, createdAt: -1 });
ratingSchema.index({ stars: 1, createdAt: -1 });

const Rating = mongoose.model('Rating', ratingSchema);
export default Rating;
