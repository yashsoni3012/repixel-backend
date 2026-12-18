import { v2 as cloudinary } from 'cloudinary';
import env from './env.js';

export const CLOUDINARY_FOLDERS = Object.freeze({
  ORIGINALS: 'repixel/originals',
  TEMP: 'repixel/temp',
  PROCESSED: 'repixel/processed',
  THUMBNAILS: 'repixel/thumbnails',
});

function getCredentials() {
  return {
    cloudName: (process.env.CLOUDINARY_CLOUD_NAME || env.cloudinary.cloudName || '').trim(),
    apiKey: (process.env.CLOUDINARY_API_KEY || env.cloudinary.apiKey || '').trim(),
    apiSecret: (process.env.CLOUDINARY_API_SECRET || env.cloudinary.apiSecret || '').trim(),
  };
}

export function isCloudinaryConfigured() {
  const { cloudName, apiKey, apiSecret } = getCredentials();
  return Boolean(cloudName && apiKey && apiSecret);
}

export function ensureCloudinaryConfigured() {
  const { cloudName, apiKey, apiSecret } = getCredentials();
  if (!cloudName || !apiKey || !apiSecret) {
    return false;
  }

  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
    secure: true,
  });
  return true;
}

export async function verifyCloudinaryConnection() {
  if (!ensureCloudinaryConfigured()) {
    return { ok: false, reason: 'not_configured' };
  }
  const result = await cloudinary.api.ping();
  return { ok: result?.status === 'ok', status: result?.status || 'unknown' };
}

ensureCloudinaryConfigured();

export default cloudinary;
