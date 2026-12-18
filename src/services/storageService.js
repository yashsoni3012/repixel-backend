import crypto from 'crypto';
import cloudinary, {
  CLOUDINARY_FOLDERS,
  ensureCloudinaryConfigured,
  isCloudinaryConfigured,
} from '../config/cloudinary.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

export function generateOptimizedImageUrl(
  storageKey,
  { accessType = 'authenticated', width = null, height = null, crop = 'limit' } = {}
) {
  if (!storageKey || !ensureCloudinaryConfigured()) {
    return null;
  }

  const transformation = [{ fetch_format: 'auto', quality: 'auto:best' }];
  if (width || height) {
    transformation.push({
      ...(width ? { width } : {}),
      ...(height ? { height } : {}),
      crop,
    });
  }

  return cloudinary.url(storageKey, {
    resource_type: 'image',
    type: accessType,
    secure: true,
    sign_url: accessType === 'authenticated' || accessType === 'private',
    transformation,
  });
}

export function generateThumbnailImageUrl(
  storageKey,
  { accessType = 'authenticated', width = 400, height = 400 } = {}
) {
  return generateOptimizedImageUrl(storageKey, {
    accessType,
    width,
    height,
    crop: 'limit',
  });
}

export function generateSignedImageUrl(
  storageKey,
  { format = 'png', accessType = 'authenticated', ttlSeconds = 900 } = {}
) {
  if (!storageKey || !ensureCloudinaryConfigured()) {
    return null;
  }

  const expiresAt = Math.floor(Date.now() / 1000) + ttlSeconds;

  if (accessType === 'authenticated' || accessType === 'private') {
    return cloudinary.utils.private_download_url(storageKey, format, {
      resource_type: 'image',
      type: accessType,
      expires_at: expiresAt,
    });
  }

  return generateOptimizedImageUrl(storageKey, { accessType });
}


export async function uploadImageBuffer({
  buffer,
  folder = CLOUDINARY_FOLDERS.ORIGINALS,
  userId = null,
  format = 'png',
  accessType = 'authenticated',
  processingJobId = null,
}) {
  if (!ensureCloudinaryConfigured() || !isCloudinaryConfigured()) {
    throw ApiError.serviceUnavailable(
      'Cloud object storage (Cloudinary) is not configured'
    );
  }

  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length === 0) {
    throw ApiError.badRequest('Valid image buffer is required for upload');
  }

  const uniqueSegment = processingJobId
    ? `job_${String(processingJobId)}`
    : userId
      ? `${String(userId)}_${crypto.randomUUID()}`
      : crypto.randomUUID();

  const publicId = `${folder}/${uniqueSegment}`;

  // Recover an existing asset after a retry.
  if (processingJobId) {
    try {
      const existing = await getCloudinaryAssetInfo(publicId, accessType);

      if (existing) {
        const optimizedUrl = generateOptimizedImageUrl(existing.public_id, {
          accessType: existing.type || accessType,
        });

        const thumbnailUrl = generateThumbnailImageUrl(existing.public_id, {
          accessType: existing.type || accessType,
        });

        return {
          storageProvider: 'cloudinary',
          publicId: existing.public_id,
          storageKey: existing.public_id,
          folder,
          reused: true,
          secureUrl: existing.secure_url,
          optimizedUrl: optimizedUrl || existing.secure_url,
          thumbnailUrl: thumbnailUrl || optimizedUrl || existing.secure_url,
          resourceType: existing.resource_type || 'image',
          accessType: existing.type || accessType,
          format: existing.format || format,
          width: existing.width,
          height: existing.height,
          bytes: existing.bytes,
        };
      }
    } catch (error) {
      // Only continue uploading if the asset genuinely does not exist.
      // Cloudinary Node SDK v2 nests HTTP error details under error.error.
      const httpCode = error?.http_code ?? error?.error?.http_code;
      if (Number(httpCode) !== 404) {
        logger.error('Failed to verify existing Cloudinary asset', {
          publicId,
          httpCode: httpCode ?? null,
          message: error?.error?.message || error?.message || 'Unknown verification error',
        });
        throw ApiError.serviceUnavailable(
          'Unable to verify existing Cloudinary asset'
        );
      }
    }
  }

  return new Promise((resolve, reject) => {
    const uploadStream = cloudinary.uploader.upload_stream(
      {
        public_id: publicId,
        resource_type: 'image',
        type: accessType,
        format,
        overwrite: false,
      },
      (error, result) => {
        if (error || !result) {
          logger.error('Cloudinary upload failed', {
            folder,
            error: error?.message || 'Unknown upload error',
          });

          return reject(
            ApiError.serviceUnavailable(
              'Failed to upload image to cloud storage'
            )
          );
        }

        const optimizedUrl = generateOptimizedImageUrl(result.public_id, {
          accessType: result.type || accessType,
        });

        const thumbnailUrl = generateThumbnailImageUrl(result.public_id, {
          accessType: result.type || accessType,
        });

        return resolve({
          storageProvider: 'cloudinary',
          publicId: result.public_id,
          storageKey: result.public_id,
          folder,
          reused: false,
          secureUrl: result.secure_url,
          optimizedUrl: optimizedUrl || result.secure_url,
          thumbnailUrl: thumbnailUrl || optimizedUrl || result.secure_url,
          resourceType: result.resource_type || 'image',
          accessType: result.type || accessType,
          format: result.format || format,
          width: result.width,
          height: result.height,
          bytes: result.bytes,
        });
      }
    );

    uploadStream.end(buffer);
  });
}


export async function uploadThumbnailBuffer({
  buffer,
  userId = null,
  format = 'webp',
  accessType = 'authenticated',
}) {
  return uploadImageBuffer({
    buffer,
    folder: CLOUDINARY_FOLDERS.THUMBNAILS,
    userId,
    format,
    accessType,
  });
}

export async function deleteImageAsset(
  storageKey,
  accessType = 'authenticated',
  thumbnailPublicId = null
) {
  if (!storageKey || !ensureCloudinaryConfigured()) {
    return { deleted: false };
  }

  try {
    const result = await cloudinary.uploader.destroy(storageKey, {
      resource_type: 'image',
      type: accessType,
      invalidate: true,
    });

    if (thumbnailPublicId) {
      await cloudinary.uploader
        .destroy(thumbnailPublicId, {
          resource_type: 'image',
          type: accessType,
          invalidate: true,
        })
        .catch((err) => {
          logger.warn('Failed to delete thumbnail asset from Cloudinary', {
            thumbnailPublicId,
            message: err.message,
          });
        });
    }

    return {
      deleted: result?.result === 'ok' || result?.result === 'not found',
      raw: result,
    };
  } catch (error) {
    logger.error('Failed to delete image asset from Cloudinary', {
      storageKey,
      message: error.message,
    });
    return { deleted: false, error: error.message };
  }
}

export async function getCloudinaryAssetInfo(storageKey, accessType = 'authenticated') {
  if (!storageKey || !ensureCloudinaryConfigured()) {
    return null;
  }
  return cloudinary.api.resource(storageKey, {
    resource_type: 'image',
    type: accessType,
  });
}
