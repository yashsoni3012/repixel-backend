import env from '../config/env.js';
import logger from '../utils/logger.js';
import { cleanupExpiredTemporaryImages } from '../services/imageService.js';

let cleanupInterval = null;

export function startTempCleanupJob(
  intervalMs = env.tempStorage.cleanupIntervalMinutes * 60 * 1000
) {
  if (cleanupInterval) return;

  cleanupInterval = setInterval(() => {
    cleanupExpiredTemporaryImages()
      .then((count) => {
        if (count > 0) {
          logger.info('Cleaned up expired temporary original images', { count });
        }
      })
      .catch((err) => {
        logger.error('Temporary image cleanup job error', { message: err.message });
      });
  }, intervalMs);

  if (typeof cleanupInterval.unref === 'function') {
    cleanupInterval.unref();
  }
}

export function stopTempCleanupJob() {
  if (cleanupInterval) {
    clearInterval(cleanupInterval);
    cleanupInterval = null;
  }
}
