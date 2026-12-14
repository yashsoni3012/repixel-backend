import User from '../models/User.js';
import ApiError from '../utils/ApiError.js';
import asyncHandler from '../utils/asyncHandler.js';
import env from '../config/env.js';
import {
  getAccessCookieOptions,
  getCsrfCookieOptions,
  getRefreshCookieOptions,
  verifyUserAccessToken,
} from '../utils/generateToken.js';
import { USER_STATUS } from '../constants/jobStatus.js';
import { rotateRefreshToken } from '../services/authService.js';

export const authenticateUser = asyncHandler(async (req, res, next) => {
  const authHeader = req.headers.authorization;
  let token = null;
  let usedCookieAuth = false;

  if (authHeader !== undefined) {
    if (!authHeader.startsWith('Bearer ')) {
      throw ApiError.unauthorized('Bearer access token is required');
    }
    token = authHeader.slice(7).trim();
  } else {
    usedCookieAuth = true;
    token = req.cookies?.repixel_access ? String(req.cookies.repixel_access).trim() : null;
  }

  let payload = null;
  if (token) {
    try {
      payload = verifyUserAccessToken(token);
    } catch (err) {
      // If cookie-based access token expired (or is missing) and a valid refresh cookie exists,
      // transparently rotate the session so browser users stay signed in until explicit logout.
      if (usedCookieAuth && req.cookies?.repixel_refresh && err?.name === 'TokenExpiredError') {
        payload = null;
      } else {
        throw err;
      }
    }
  }

  if (!payload && usedCookieAuth && req.cookies?.repixel_refresh) {
    const refreshed = await rotateRefreshToken(
      {
        rawRefreshToken: req.cookies.repixel_refresh,
        subjectType: 'user',
      },
      {
        ipAddress: req.ip,
        userAgent: req.get('user-agent') || null,
      }
    );

    res.cookie('repixel_access', refreshed.accessToken, getAccessCookieOptions(false));
    res.cookie('repixel_refresh', refreshed.refreshToken, getRefreshCookieOptions(false));
    res.cookie('repixel_csrf', refreshed.csrfToken, getCsrfCookieOptions());
    payload = verifyUserAccessToken(refreshed.accessToken);
  }

  if (!payload) {
    throw ApiError.unauthorized('Authentication token is required');
  }

  if (payload.type !== 'user') {
    throw ApiError.unauthorized('Invalid user access token');
  }

  const userId = Number(payload.sub);
  if (!Number.isInteger(userId) || userId < 1) {
    throw ApiError.unauthorized('Session expired. Please login again.');
  }

  const user = await User.findById(userId).select('+tokenVersion');
  if (!user || user.status === USER_STATUS.DELETED) {
    throw ApiError.unauthorized('User account no longer exists');
  }

  if (user.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden(`Your account is ${user.status}. Please contact support.`);
  }

  if ((user.tokenVersion || 0) !== (payload.tokenVersion || 0)) {
    throw ApiError.unauthorized('Session has been invalidated. Please login again.');
  }

  req.user = user;
  next();
});

export function verifyCsrfForCookies(cookieName) {
  return (req, _res, next) => {
    // Only enforce CSRF double-submit check when authentication relies on the HttpOnly cookie
    const hasCookie = Boolean(req.cookies?.[cookieName]);
    const hasBodyToken = Boolean(req.body?.refreshToken);

    if (hasCookie && !hasBodyToken) {
      const csrfCookie = req.cookies?.repixel_csrf;
      const csrfHeader = req.headers['x-csrf-token'];

      if (csrfCookie && (!csrfHeader || csrfHeader !== csrfCookie)) {
        return next(ApiError.forbidden('Invalid or missing CSRF token'));
      }
    }
    return next();
  };
}

export function verifyLogoutCsrf(cookieName) {
  return (req, _res, next) => {
    const csrfCookie = req.cookies?.repixel_csrf;
    const csrfHeader = req.headers['x-csrf-token'];

    if (csrfHeader !== undefined) {
      if (csrfCookie && csrfHeader !== csrfCookie) {
        return next(ApiError.forbidden('Invalid CSRF token'));
      }
      return next();
    }

    const hasCookie = Boolean(req.cookies?.[cookieName]);
    const hasBodyToken = Boolean(req.body?.refreshToken);
    if (!hasCookie || hasBodyToken) {
      return next();
    }

    const origin = req.headers.origin;
    const hasAllowedOrigin = Boolean(origin && env.allowedOrigins.includes(origin));
    const hasBearerHeader = Boolean(req.headers.authorization?.startsWith('Bearer '));

    if (csrfCookie && !hasAllowedOrigin && !hasBearerHeader) {
      return next(ApiError.forbidden('Invalid or missing CSRF token'));
    }

    return next();
  };
}
