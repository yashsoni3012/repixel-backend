import ApiError from '../utils/ApiError.js';

export function requireRoles(...allowedRoles) {
  return (req, _res, next) => {
    if (!req.admin) {
      return next(ApiError.unauthorized('Admin authentication required'));
    }

    if (!allowedRoles.includes(req.admin.role)) {
      return next(ApiError.forbidden('Insufficient role privileges'));
    }

    return next();
  };
}

export function requirePermissions(...requiredPermissions) {
  return (req, _res, next) => {
    if (!req.admin) {
      return next(ApiError.unauthorized('Admin authentication required'));
    }

    const granted = new Set(req.adminPermissions || []);
    const missing = requiredPermissions.filter((perm) => !granted.has(perm));

    if (missing.length > 0) {
      return next(
        ApiError.forbidden(`Missing required permissions: ${missing.join(', ')}`)
      );
    }

    return next();
  };
}
