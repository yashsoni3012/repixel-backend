import ApiError from '../utils/ApiError.js';

function sanitizeObject(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }

  if (Array.isArray(value)) {
    return value.map(sanitizeObject);
  }

  const cleaned = {};
  for (const [key, val] of Object.entries(value)) {
    if (key.startsWith('$') || key.includes('.')) {
      continue;
    }
    cleaned[key] = sanitizeObject(val);
  }
  return cleaned;
}

export function sanitizeRequest(req, _res, next) {
  if (req.body && typeof req.body === 'object') {
    req.body = sanitizeObject(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    const cleanQuery = sanitizeObject(req.query);
    for (const key of Object.keys(req.query)) {
      if (!(key in cleanQuery)) {
        delete req.query[key];
      } else {
        req.query[key] = cleanQuery[key];
      }
    }
  }
  if (req.params && typeof req.params === 'object') {
    const cleanParams = sanitizeObject(req.params);
    for (const key of Object.keys(req.params)) {
      if (!(key in cleanParams)) {
        delete req.params[key];
      } else {
        req.params[key] = cleanParams[key];
      }
    }
  }
  next();
}

export function validate(schemas = {}) {
  return (req, _res, next) => {
    const validationErrors = [];

    for (const target of ['params', 'query', 'body']) {
      const schema = schemas[target];
      if (!schema) continue;

      const { error, value } = schema.validate(req[target], {
        abortEarly: false,
        stripUnknown: true,
        convert: true,
      });

      if (error) {
        for (const detail of error.details) {
          validationErrors.push({
            field: detail.path.join('.') || target,
            message: detail.message.replace(/["]/g, ''),
          });
        }
      } else {
        req[target] = value;
      }
    }

    if (validationErrors.length > 0) {
      return next(ApiError.badRequest('Validation failed', validationErrors));
    }

    return next();
  };
}
