export const JOB_STATUS = Object.freeze({
  QUEUED: 'queued',
  PROCESSING: 'processing',
  COMPLETED: 'completed',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
});

export const JOB_STATUS_LIST = Object.freeze(Object.values(JOB_STATUS));

export const TERMINAL_JOB_STATUSES = new Set([
  JOB_STATUS.COMPLETED,
  JOB_STATUS.FAILED,
  JOB_STATUS.CANCELLED,
]);

export const USER_STATUS = Object.freeze({
  ACTIVE: 'active',
  SUSPENDED: 'suspended',
  BANNED: 'banned',
  DELETED: 'deleted',
});

export const USER_STATUS_LIST = Object.freeze(Object.values(USER_STATUS));

export const IMAGE_STATUS = Object.freeze({
  ACTIVE: 'active',
  FLAGGED: 'flagged',
  REMOVED: 'removed',
  DELETED: 'deleted',
});

export const IMAGE_STATUS_LIST = Object.freeze(Object.values(IMAGE_STATUS));
