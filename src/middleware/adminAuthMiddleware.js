import Admin from '../models/Admin.js';
import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';
import {
  getAccessCookieOptions,
  getCsrfCookieOptions,
  getRefreshCookieOptions,
  verifyAdminAccessToken,
} from '../utils/generateToken.js';
import { getEffectivePermissions } from '../constants/roles.js';
import { rotateRefreshToken } from '../services/authService.js';

export const authenticateAdmin = asyncHandler(async (req, res, next) => {
  const authHeader = req.headers.authorization;
  let token = null;
  let usedCookieAuth = false;

  if (authHeader !== undefined) {
    if (!authHeader.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Admin bearer access token is required');
    }
    token = authHeader.slice(7).trim();
  } else {
    usedCookieAuth = true;
    token = req.cookies?.repixel_admin_access
      ? String(req.cookies.repixel_admin_access).trim()
      : null;
  }

  let payload = null;
  if (token) {
    try {
      payload = verifyAdminAccessToken(token);
    } catch (err) {
      if (
        usedCookieAuth &&
        req.cookies?.repixel_admin_refresh &&
        err?.name === 'TokenExpiredError'
      ) {
        payload = null;
      } else {
        throw err;
      }
    }
  }

  if (!payload && usedCookieAuth && req.cookies?.repixel_admin_refresh) {
    const refreshed = await rotateRefreshToken(
      {
        rawRefreshToken: req.cookies.repixel_admin_refresh,
        subjectType: 'admin',
      },
      {
        ipAddress: req.ip,
        userAgent: req.get('user-agent') || null,
      }
    );

    res.cookie('repixel_admin_access', refreshed.accessToken, getAccessCookieOptions(true));
    res.cookie('repixel_admin_refresh', refreshed.refreshToken, getRefreshCookieOptions(true));
    res.cookie('repixel_csrf', refreshed.csrfToken, getCsrfCookieOptions());
    payload = verifyAdminAccessToken(refreshed.accessToken);
  }

  if (!payload) {
    throw ApiError.unauthorized('Admin bearer access token is required');
  }

  if (payload.type !== 'admin') {
    throw ApiError.unauthorized('Invalid admin access token');
  }

  const adminId = Number(payload.sub);
  if (!Number.isInteger(adminId) || adminId < 1) {
    throw ApiError.unauthorized('Admin session expired. Please login again.');
  }

  const admin = await Admin.findById(adminId).select('+tokenVersion');
  if (!admin) {
    throw ApiError.unauthorized('Admin account not found');
  }

  if (!admin.isActive) {
    throw ApiError.forbidden('Admin account is deactivated');
  }

  if ((admin.tokenVersion || 0) !== (payload.tokenVersion || 0)) {
    throw ApiError.unauthorized('Admin session has been invalidated. Please login again.');
  }

  req.admin = admin;
  req.adminPermissions = getEffectivePermissions(admin);
  next();
});
