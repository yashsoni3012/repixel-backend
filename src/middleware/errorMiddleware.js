import multer from 'multer';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';
import env from '../config/env.js';

export function notFoundHandler(req, _res, next) {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
}

export function errorHandler(err, req, res, _next) {
  let statusCode = err.statusCode || 500;
  let message = err.message || 'Something went wrong';
  let errors = Array.isArray(err.errors) ? err.errors : [];

  if (err.name === 'ValidationError' && err.errors && !Array.isArray(err.errors)) {
    statusCode = 400;
    message = 'Validation failed';
    errors = Object.values(err.errors).map((e) => ({
      field: e.path,
      message: e.message,
    }));
  } else if (err.name === 'CastError') {
    statusCode = 400;
    message = `Invalid ${err.path}: ${err.value}`;
    errors = [{ field: err.path, message: 'Invalid identifier format' }];
  } else if (err.code === 11000) {
    statusCode = 409;
    const duplicateFields = Object.keys(err.keyPattern || {});
    const field = duplicateFields[0] || 'resource';
    message = `${field} already exists`;
    errors = duplicateFields.map((f) => ({
      field: f,
      message: `${f} must be unique`,
    }));
  } else if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid authentication token';
  } else if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Authentication token has expired';
  } else if (err instanceof multer.MulterError) {
    statusCode = 400;
    if (err.code === 'LIMIT_FILE_SIZE') {
      message = `File exceeds maximum allowed size of ${env.upload.maxFileSizeMb}MB`;
    } else {
      message = err.message;
    }
    errors = [{ field: err.field || 'image', message }];
  } else if (err.type === 'entity.too.large') {
    statusCode = 413;
    message = 'Request payload is too large';
  }

  const logMeta = {
    requestId: req.id,
    method: req.method,
    path: req.originalUrl,
    statusCode,
    ip: req.ip,
  };

  if (statusCode >= 500) {
    logger.error(message, { ...logMeta, stack: err.stack });
    if (env.isProduction) {
      message = 'Internal server error';
      errors = [];
    }
  } else {
    logger.warn(message, logMeta);
  }

  return res.status(statusCode).json({
    success: false,
    message,
    errors,
  });
}
