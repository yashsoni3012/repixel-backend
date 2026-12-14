import multer from 'multer';
import { fileTypeFromBuffer } from 'file-type';
import imageSize from 'image-size';
import env from '../config/env.js';
import ApiError from '../utils/ApiError.js';

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const ALLOWED_FORMATS = new Set(['jpg', 'jpeg', 'png', 'webp']);

const storage = multer.memoryStorage();

const uploadFields = multer({
  storage,
  limits: {
    fileSize: env.upload.maxFileSizeBytes,
    files: 1,
  },
  fileFilter(_req, file, cb) {
    if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
      return cb(
        ApiError.badRequest(
          'Unsupported file format. Only JPEG, JPG, PNG, and WebP images are allowed.'
        )
      );
    }
    return cb(null, true);
  },
}).fields([
  { name: 'image', maxCount: 1 },
  { name: 'file', maxCount: 1 },
]);

export function uploadSingleImage(req, res, next) {
  uploadFields(req, res, (err) => {
    if (err) {
      return next(err);
    }
    req.file = req.files?.image?.[0] || req.files?.file?.[0] || req.file || null;
    return next();
  });
}

export function optionalSingleImageUpload(req, res, next) {
  if (req.is('multipart/form-data')) {
    return uploadSingleImage(req, res, next);
  }
  return next();
}

/**
 * Validates actual file magic bytes and image dimensions rather than trusting
 * the client-supplied file extension or Content-Type header.
 */
export async function validateUploadedImageBuffer(file) {
  if (!file || !file.buffer || file.buffer.length === 0) {
    throw ApiError.badRequest('Image file is required');
  }

  const detected = await fileTypeFromBuffer(file.buffer);
  if (!detected || !ALLOWED_MIME_TYPES.has(detected.mime)) {
    throw ApiError.badRequest(
      'File content verification failed. Uploaded file is not a valid JPEG, PNG, or WebP image.'
    );
  }

  let dimensions;
  try {
    dimensions = imageSize(file.buffer);
  } catch {
    throw ApiError.badRequest('Unable to read image dimensions. File may be corrupted.');
  }

  const format = String(dimensions.type || detected.ext || '').toLowerCase();
  if (!ALLOWED_FORMATS.has(format)) {
    throw ApiError.badRequest('Unsupported image format');
  }

  const width = Number(dimensions.width);
  const height = Number(dimensions.height);

  if (!width || !height) {
    throw ApiError.badRequest('Invalid image dimensions');
  }

  if (width < env.upload.minWidth || height < env.upload.minHeight) {
    throw ApiError.badRequest(
      `Image dimensions (${width}x${height}) are below minimum allowed (${env.upload.minWidth}x${env.upload.minHeight})`
    );
  }

  if (width > env.upload.maxWidth || height > env.upload.maxHeight) {
    throw ApiError.badRequest(
      `Image dimensions (${width}x${height}) exceed maximum allowed (${env.upload.maxWidth}x${env.upload.maxHeight})`
    );
  }

  return {
    width,
    height,
    format: format === 'jpg' ? 'jpeg' : format,
    mimeType: detected.mime,
    sizeBytes: file.buffer.length,
  };
}
