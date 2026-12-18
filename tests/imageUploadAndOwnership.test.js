import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Image from '../src/models/Image.js';
import { validateUploadedImageBuffer } from '../src/middleware/uploadMiddleware.js';
import * as storageService from '../src/services/storageService.js';
import * as imageService from '../src/services/imageService.js';
import cloudinary, { CLOUDINARY_FOLDERS } from '../src/config/cloudinary.js';
import { generateUserAccessToken } from '../src/utils/generateToken.js';
import { USER_STATUS, IMAGE_STATUS } from '../src/constants/jobStatus.js';

// Minimal valid 1x1 PNG buffer (Wait: minWidth/minHeight defaults to 16x16, so let's build a valid 16x16 PNG header + IHDR!)
function createValidPngBuffer(width = 32, height = 32) {
  // Valid PNG signature + 13-byte IHDR chunk declaring width x height
  const buf = Buffer.alloc(33);
  // PNG magic signature
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0);
  // IHDR length = 13
  buf.writeUInt32BE(13, 8);
  buf.write('IHDR', 12, 'ascii');
  buf.writeUInt32BE(width, 16);
  buf.writeUInt32BE(height, 20);
  buf[24] = 8; // bit depth
  buf[25] = 2; // color type RGB
  buf[26] = 0; // compression
  buf[27] = 0; // filter
  buf[28] = 0; // interlace
  return buf;
}

describe('Image Upload Validation & Ownership', () => {
  const userId = 1;
  const otherUserId = 2;
  const activeUser = {
    _id: userId,
    email: 'owner@repixel.ai',
    fullName: 'Image Owner',
    status: USER_STATUS.ACTIVE,
    tokenVersion: 0,
  };

  let authToken;

  beforeEach(() => {
    vi.restoreAllMocks();
    authToken = generateUserAccessToken(activeUser);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(activeUser),
    });
  });

  it('rejects disguised non-image files during magic-byte validation', async () => {
    const fakePng = Buffer.from('<script>alert("xss")</script>', 'utf8');
    await expect(
      validateUploadedImageBuffer({ buffer: fakePng, originalname: 'fake.png' })
    ).rejects.toThrow(/not a valid JPEG, PNG, or WebP image/i);
  });

  it('rejects images smaller than minimum dimensions', async () => {
    const tinyPng = createValidPngBuffer(4, 4);
    await expect(
      validateUploadedImageBuffer({ buffer: tinyPng, originalname: 'tiny.png' })
    ).rejects.toThrow(/below minimum allowed/i);
  });

  it('validates real PNG magic bytes and dimensions', async () => {
    const validPng = createValidPngBuffer(64, 48);
    const meta = await validateUploadedImageBuffer({
      buffer: validPng,
      originalname: 'photo.png',
    });

    expect(meta).toMatchObject({
      width: 64,
      height: 48,
      format: 'png',
      mimeType: 'image/png',
    });
  });

  it('uploads valid image through /api/v1/images/upload when storage succeeds', async () => {
    const validPng = createValidPngBuffer(128, 128);
    const uploadSpy = vi.spyOn(storageService, 'uploadImageBuffer').mockResolvedValue({
      storageProvider: 'cloudinary',
      storageKey: 'repixel/users/123/originals/abc',
      secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/abc.png',
      resourceType: 'image',
      accessType: 'authenticated',
      format: 'png',
      width: 128,
      height: 128,
      bytes: validPng.length,
    });
    vi.spyOn(storageService, 'generateSignedImageUrl').mockReturnValue(
      'https://res.cloudinary.com/demo/signed-abc.png'
    );

    const createdDoc = {
      _id: 10,
      user: userId,
      kind: 'original',
      originalFileName: 'portrait.png',
      storageKey: 'repixel/users/123/originals/abc',
      secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/abc.png',
      accessType: 'authenticated',
      metadata: {
        width: 128,
        height: 128,
        format: 'png',
        mimeType: 'image/png',
        sizeBytes: validPng.length,
      },
      status: IMAGE_STATUS.ACTIVE,
      toJSON() {
        return { ...this };
      },
    };
    vi.spyOn(Image, 'create').mockResolvedValue(createdDoc);

    const res = await request(app)
      .post('/api/v1/images/upload')
      .set('Authorization', `Bearer ${authToken}`)
      .attach('image', validPng, { filename: 'portrait.png', contentType: 'image/png' });

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(uploadSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        buffer: validPng,
        format: 'png',
      })
    );
    expect(res.body.data.image.signedUrl).toBe(
      'https://res.cloudinary.com/demo/signed-abc.png'
    );
  });

  it('enforces image ownership on GET /api/v1/images/:id and DELETE /api/v1/images/:id', async () => {
    const foreignImageId = 20;
    vi.spyOn(Image, 'findOne').mockResolvedValue({
      _id: foreignImageId,
      user: otherUserId,
      status: IMAGE_STATUS.ACTIVE,
    });

    const getRes = await request(app)
      .get(`/api/v1/images/${foreignImageId}`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(getRes.status).toBe(403);
    expect(getRes.body.success).toBe(false);

    const delRes = await request(app)
      .delete(`/api/v1/images/${foreignImageId}`)
      .set('Authorization', `Bearer ${authToken}`);
    expect(delRes.status).toBe(403);
  });

  it('generates f_auto,q_auto optimized and thumbnail delivery URLs and performs compensating cleanup on DB failure', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'demo_cloud';
    process.env.CLOUDINARY_API_KEY = '1234567890';
    process.env.CLOUDINARY_API_SECRET = 'super_secret_do_not_leak';

    const optimized = storageService.generateOptimizedImageUrl(
      'repixel/originals/sample_id',
      { accessType: 'authenticated' }
    );
    expect(optimized).toContain('f_auto');
    expect(optimized).toContain('q_auto');
    expect(optimized).toContain('repixel/originals/sample_id');
    expect(optimized).not.toContain('super_secret_do_not_leak');

    const thumb = storageService.generateThumbnailImageUrl('repixel/originals/sample_id');
    expect(thumb).toContain('w_400');
    expect(thumb).toContain('h_400');

    // Compensating cleanup when Image.create fails after uploadImageBuffer succeeds
    const validPng = createValidPngBuffer(64, 64);
    vi.spyOn(storageService, 'uploadImageBuffer').mockResolvedValue({
      storageProvider: 'cloudinary',
      publicId: 'repixel/originals/orphan_1',
      storageKey: 'repixel/originals/orphan_1',
      folder: CLOUDINARY_FOLDERS.ORIGINALS,
      secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/orphan_1.png',
      resourceType: 'image',
      accessType: 'authenticated',
      format: 'png',
      width: 64,
      height: 64,
      bytes: validPng.length,
    });
    vi.spyOn(Image, 'create').mockRejectedValue(new Error('DB write error'));
    const deleteSpy = vi
      .spyOn(storageService, 'deleteImageAsset')
      .mockResolvedValue({ deleted: true });

    await expect(
      imageService.uploadOriginalImage(userId, {
        buffer: validPng,
        originalname: 'fail.png',
      })
    ).rejects.toThrow('DB write error');

    expect(deleteSpy).toHaveBeenCalledWith('repixel/originals/orphan_1', 'authenticated');
  });

  it('deletes Cloudinary asset and marks MongoDB Image deleted on DELETE /api/v1/images/:id', async () => {
    const ownedImageId = 30;
    const ownedDoc = {
      _id: ownedImageId,
      user: userId,
      publicId: 'repixel/originals/owned_1',
      storageKey: 'repixel/originals/owned_1',
      accessType: 'authenticated',
      thumbnailPublicId: 'repixel/thumbnails/owned_1_thumb',
      status: IMAGE_STATUS.ACTIVE,
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(Image, 'findOne').mockResolvedValue(ownedDoc);
    const destroySpy = vi
      .spyOn(storageService, 'deleteImageAsset')
      .mockResolvedValue({ deleted: true });

    const res = await request(app)
      .delete(`/api/v1/images/${ownedImageId}`)
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(destroySpy).toHaveBeenCalledWith(
      'repixel/originals/owned_1',
      'authenticated',
      'repixel/thumbnails/owned_1_thumb'
    );
    expect(ownedDoc.status).toBe(IMAGE_STATUS.DELETED);
    expect(ownedDoc.save).toHaveBeenCalledTimes(1);
  });

  it('continues uploading when Cloudinary SDK v2 returns nested 404 during asset verification', async () => {
    const validPng = createValidPngBuffer(64, 64);

    vi.spyOn(cloudinary.api, 'resource').mockRejectedValue({
      request_options: { method: 'GET' },
      query_params: '',
      error: {
        message: 'Resource not found - repixel/processed/job_10',
        http_code: 404,
      },
    });

    const uploadStreamSpy = vi
      .spyOn(cloudinary.uploader, 'upload_stream')
      .mockImplementation((_opts, cb) => {
        return {
          end: () =>
            cb(null, {
              public_id: 'repixel/processed/job_10',
              secure_url: 'https://res.cloudinary.com/demo/job_10.jpg',
              resource_type: 'image',
              type: 'authenticated',
              format: 'jpeg',
              width: 2228,
              height: 2822,
              bytes: 800000,
            }),
        };
      });

    const result = await storageService.uploadImageBuffer({
      buffer: validPng,
      folder: CLOUDINARY_FOLDERS.PROCESSED,
      userId,
      format: 'jpeg',
      accessType: 'authenticated',
      processingJobId: 10,
    });

    expect(uploadStreamSpy).toHaveBeenCalledTimes(1);
    expect(result.reused).toBe(false);
    expect(result.publicId).toBe('repixel/processed/job_10');
  });

  it('throws when Cloudinary asset verification fails with a non-404 error', async () => {
    const validPng = createValidPngBuffer(64, 64);

    vi.spyOn(cloudinary.api, 'resource').mockRejectedValue({
      request_options: { method: 'GET' },
      error: {
        message: 'Internal server error',
        http_code: 500,
      },
    });

    const uploadStreamSpy = vi.spyOn(cloudinary.uploader, 'upload_stream');

    await expect(
      storageService.uploadImageBuffer({
        buffer: validPng,
        folder: CLOUDINARY_FOLDERS.PROCESSED,
        userId,
        format: 'jpeg',
        accessType: 'authenticated',
        processingJobId: 11,
      })
    ).rejects.toThrow('Unable to verify existing Cloudinary asset');

    expect(uploadStreamSpy).not.toHaveBeenCalled();
  });
});
