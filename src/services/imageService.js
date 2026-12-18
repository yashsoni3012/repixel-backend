import fs from 'fs/promises';
import Image from '../models/Image.js';
import ApiError from '../utils/ApiError.js';
import env from '../config/env.js';
import { IMAGE_STATUS } from '../constants/jobStatus.js';
import { CLOUDINARY_FOLDERS } from '../config/cloudinary.js';
import { validateUploadedImageBuffer } from '../middleware/uploadMiddleware.js';
import {
  deleteImageAsset,
  generateOptimizedImageUrl,
  generateSignedImageUrl,
  generateThumbnailImageUrl,
  uploadImageBuffer,
} from './storageService.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';

function attachSignedUrl(imageDoc) {
  const obj = typeof imageDoc.toJSON === 'function' ? imageDoc.toJSON() : { ...imageDoc };
  const key = obj.publicId || obj.storageKey;
  const accessType = obj.accessType || 'authenticated';
  const optimizedUrl =
    generateOptimizedImageUrl(key, { accessType }) || obj.optimizedUrl || obj.secureUrl;
  const thumbnailUrl =
    generateThumbnailImageUrl(key, { accessType }) || obj.thumbnailUrl || optimizedUrl;
  const signedUrl =
    generateSignedImageUrl(key, {
      format: obj.metadata?.format || 'png',
      accessType,
    }) ||
    optimizedUrl ||
    obj.secureUrl;

  const sequentialId =
    typeof obj._id === 'number'
      ? obj._id
      : typeof obj.id === 'number'
        ? obj.id
        : 1;
  delete obj._id;

  return {
    ...obj,
    id: sequentialId,
    publicId: key,
    optimizedUrl,
    thumbnailUrl,
    signedUrl,
  };
}

async function cleanupTempFile(file) {
  if (file?.path) {
    await fs.unlink(file.path).catch(() => { });
  }
}

export async function uploadOriginalImage(userId, file, { temporary = false } = {}) {
  try {
    const metadata = await validateUploadedImageBuffer(file);
    const targetFolder = temporary ? CLOUDINARY_FOLDERS.TEMP : CLOUDINARY_FOLDERS.ORIGINALS;
    const expiresAt = temporary
      ? new Date(Date.now() + env.tempStorage.ttlMinutes * 60 * 1000)
      : null;

    const uploaded = await uploadImageBuffer({
      buffer: file.buffer,
      folder: targetFolder,
      userId,
      format: metadata.format,
      accessType: 'authenticated',
    });

    try {
      const image = await Image.create({
        user: userId,
        kind: 'original',
        originalFileName: file.originalname || `upload.${metadata.format}`,
        storageProvider: uploaded.storageProvider,
        publicId: uploaded.publicId || uploaded.storageKey,
        storageKey: uploaded.storageKey,
        folder: uploaded.folder || targetFolder,
        secureUrl: uploaded.secureUrl,
        optimizedUrl: uploaded.optimizedUrl || uploaded.secureUrl,
        thumbnailUrl: uploaded.thumbnailUrl || uploaded.secureUrl,
        resourceType: uploaded.resourceType,
        accessType: uploaded.accessType,
        isTemporary: temporary,
        expiresAt,
        metadata: {
          width: uploaded.width || metadata.width,
          height: uploaded.height || metadata.height,
          format: uploaded.format || metadata.format,
          mimeType: metadata.mimeType,
          sizeBytes: uploaded.bytes || metadata.sizeBytes,
        },
        status: IMAGE_STATUS.ACTIVE,
      });

      return attachSignedUrl(image);
    } catch (error) {
      await deleteImageAsset(uploaded.storageKey, uploaded.accessType);
      throw error;
    }
  } finally {
    await cleanupTempFile(file);
  }
}

export async function deleteTemporaryOriginalImage(imageId) {
  if (!imageId) return { deleted: false };
  const image = await Image.findOne({
    _id: imageId,
    kind: 'original',
    isTemporary: true,
    status: { $ne: IMAGE_STATUS.DELETED },
  });
  if (!image) return { deleted: false };

  await deleteImageAsset(
    image.publicId || image.storageKey,
    image.accessType,
    image.thumbnailPublicId
  );

  image.status = IMAGE_STATUS.DELETED;
  image.deletedAt = new Date();
  await image.save();
  return { deleted: true, imageId: image._id };
}

export async function cleanupExpiredTemporaryImages(limit = 50) {
  const now = new Date();
  const expired = await Image.find({
    kind: 'original',
    isTemporary: true,
    status: { $ne: IMAGE_STATUS.DELETED },
    expiresAt: { $ne: null, $lte: now },
  })
    .limit(limit);

  let cleaned = 0;
  for (const image of expired) {
    await deleteImageAsset(
      image.publicId || image.storageKey,
      image.accessType,
      image.thumbnailPublicId
    );
    image.status = IMAGE_STATUS.DELETED;
    image.deletedAt = new Date();
    await image.save();
    cleaned += 1;
  }
  return cleaned;
}

// export async function uploadProcessedImage({
//   userId,
//   originalImage,
//   processingJob,
//   buffer,
// }) {
//   const validatedMeta = await validateUploadedImageBuffer({ buffer });
//   const uploaded = await uploadImageBuffer({
//     buffer,
//     folder: CLOUDINARY_FOLDERS.PROCESSED,
//     userId,
//     format: validatedMeta.format,
//     accessType: 'authenticated',
//   });

//   try {
//     const outputImage = await Image.create({
//       user: userId,
//       kind: 'processed',
//       parentImage: originalImage._id,
//       processingJob: processingJob._id,
//       originalFileName: `processed-${processingJob.toolName}-${originalImage.originalFileName}`,
//       storageProvider: uploaded.storageProvider,
//       publicId: uploaded.publicId || uploaded.storageKey,
//       storageKey: uploaded.storageKey,
//       folder: uploaded.folder || CLOUDINARY_FOLDERS.PROCESSED,
//       secureUrl: uploaded.secureUrl,
//       optimizedUrl: uploaded.optimizedUrl || uploaded.secureUrl,
//       thumbnailUrl: uploaded.thumbnailUrl || uploaded.secureUrl,
//       resourceType: uploaded.resourceType,
//       accessType: uploaded.accessType,
//       metadata: {
//         width: uploaded.width || validatedMeta.width,
//         height: uploaded.height || validatedMeta.height,
//         format: uploaded.format || validatedMeta.format,
//         mimeType: validatedMeta.mimeType,
//         sizeBytes: uploaded.bytes || validatedMeta.sizeBytes,
//       },
//       status: IMAGE_STATUS.ACTIVE,
//     });

//     return attachSignedUrl(outputImage);
//   } catch (error) {
//     await deleteImageAsset(uploaded.storageKey, uploaded.accessType);
//     throw error;
//   }
// }


export async function uploadProcessedImage({
  userId,
  originalImage,
  processingJob,
  buffer,
}) {
  // 1. Check whether this job already has a processed image.
  const existingImage = await Image.findOne({
    user: userId,
    processingJob: processingJob._id,
    kind: 'processed',
  });

  if (existingImage) {
    return attachSignedUrl(existingImage);
  }

  // 2. Validate output image buffer.
  const validatedMeta = await validateUploadedImageBuffer({ buffer });

  // 3. Upload output to Cloudinary.
  const uploaded = await uploadImageBuffer({
    buffer,
    folder: CLOUDINARY_FOLDERS.PROCESSED,
    userId,
    format: validatedMeta.format,
    accessType: 'authenticated',
    processingJobId: processingJob._id,
  });

  try {
    // 4. Create processed image document.
    const outputImage = await Image.create({
      user: userId,
      kind: 'processed',
      parentImage: originalImage._id,
      processingJob: processingJob._id,
      originalFileName: `processed-${processingJob.toolName}-${originalImage.originalFileName}`,
      storageProvider: uploaded.storageProvider,
      publicId: uploaded.publicId || uploaded.storageKey,
      storageKey: uploaded.storageKey,
      folder: uploaded.folder || CLOUDINARY_FOLDERS.PROCESSED,
      secureUrl: uploaded.secureUrl,
      optimizedUrl: uploaded.optimizedUrl || uploaded.secureUrl,
      thumbnailUrl: uploaded.thumbnailUrl || uploaded.secureUrl,
      resourceType: uploaded.resourceType,
      accessType: uploaded.accessType,
      metadata: {
        width: uploaded.width || validatedMeta.width,
        height: uploaded.height || validatedMeta.height,
        format: uploaded.format || validatedMeta.format,
        mimeType: validatedMeta.mimeType,
        sizeBytes: uploaded.bytes || validatedMeta.sizeBytes,
      },
      status: IMAGE_STATUS.ACTIVE,
    });

    return attachSignedUrl(outputImage);
  } catch (error) {
    // 5. Handle concurrent duplicate job attempts.
    if (error.code === 11000) {
      const existingImage = await Image.findOne({
        user: userId,
        processingJob: processingJob._id,
        kind: 'processed',
      });

      if (existingImage) {
        if (!uploaded.reused) {
          await deleteImageAsset(uploaded.storageKey, uploaded.accessType);
        }

        return attachSignedUrl(existingImage);
      }
    }

    // 6. Cleanup uploaded asset if database creation fails.
    if (!uploaded.reused) {
      await deleteImageAsset(uploaded.storageKey, uploaded.accessType);
    }

    throw error;
  }
}


export async function listUserImages(userId, query = {}) {
  const { page, limit, skip, sort } = parsePagination(query);
  const filter = {
    user: userId,
    status: { $ne: IMAGE_STATUS.DELETED },
  };

  if (query.kind) filter.kind = query.kind;
  if (query.status) filter.status = query.status;

  const [items, total] = await Promise.all([
    Image.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Image.countDocuments(filter),
  ]);

  return buildPaginatedResult(items.map(attachSignedUrl), total, page, limit);
}

export async function getUserImage(userId, imageId) {
  const image = await Image.findOne({
    _id: imageId,
    status: { $ne: IMAGE_STATUS.DELETED },
  });

  if (!image) {
    throw ApiError.notFound('Image not found');
  }

  if (String(image.user) !== String(userId)) {
    throw ApiError.forbidden('You do not have access to this image');
  }

  return attachSignedUrl(image);
}

export async function getSignedDownloadUrl(userId, imageId) {
  const image = await Image.findOne({
    _id: imageId,
    status: IMAGE_STATUS.ACTIVE,
  });

  if (!image) {
    throw ApiError.notFound('Active image not found');
  }

  if (String(image.user) !== String(userId)) {
    throw ApiError.forbidden('You do not have access to this image');
  }

  const downloadUrl =
    generateSignedImageUrl(image.publicId || image.storageKey, {
      format: image.metadata?.format || 'png',
      accessType: image.accessType || 'authenticated',
      ttlSeconds: 300,
    }) || image.secureUrl;

  return {
    imageId: image._id,
    downloadUrl,
    expiresInSeconds: 300,
  };
}

export async function deleteUserImage(userId, imageId) {
  const image = await Image.findOne({
    _id: imageId,
    status: { $ne: IMAGE_STATUS.DELETED },
  });

  if (!image) {
    throw ApiError.notFound('Image not found');
  }

  if (String(image.user) !== String(userId)) {
    throw ApiError.forbidden('You do not have permission to delete this image');
  }

  await deleteImageAsset(
    image.publicId || image.storageKey,
    image.accessType,
    image.thumbnailPublicId
  );

  image.status = IMAGE_STATUS.DELETED;
  image.deletedAt = new Date();
  await image.save();

  return { deleted: true, imageId: image._id };
}
