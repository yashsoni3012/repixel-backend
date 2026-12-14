import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import * as imageService from '../services/imageService.js';

export const uploadImage = asyncHandler(async (req, res) => {
  const image = await imageService.uploadOriginalImage(req.user._id, req.file);
  return ApiResponse.created(res, 'Image uploaded successfully', { image });
});

export const listImages = asyncHandler(async (req, res) => {
  const result = await imageService.listUserImages(req.user._id, req.query);
  return ApiResponse.ok(res, 'Images fetched successfully', result);
});

export const getImageById = asyncHandler(async (req, res) => {
  const image = await imageService.getUserImage(req.user._id, req.params.id);
  return ApiResponse.ok(res, 'Image fetched successfully', { image });
});

export const getDownloadUrl = asyncHandler(async (req, res) => {
  const result = await imageService.getSignedDownloadUrl(req.user._id, req.params.id);
  return ApiResponse.ok(res, 'Signed download URL generated', result);
});

export const deleteImage = asyncHandler(async (req, res) => {
  const result = await imageService.deleteUserImage(req.user._id, req.params.id);
  return ApiResponse.ok(res, 'Image deleted successfully', result);
});
