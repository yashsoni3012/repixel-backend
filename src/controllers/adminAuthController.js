import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import {
  getAccessCookieOptions,
  getCsrfCookieOptions,
  getRefreshCookieOptions,
} from '../utils/generateToken.js';
import * as authService from '../services/authService.js';

const ADMIN_ACCESS_COOKIE = 'repixel_admin_access';
const ADMIN_REFRESH_COOKIE = 'repixel_admin_refresh';

function getRequestMeta(req) {
  return {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  };
}

function attachAdminCookies(res, accessToken, refreshToken, csrfToken) {
  res.cookie(ADMIN_ACCESS_COOKIE, accessToken, getAccessCookieOptions(true));
  res.cookie(ADMIN_REFRESH_COOKIE, refreshToken, getRefreshCookieOptions(true));
  res.cookie('repixel_csrf', csrfToken, getCsrfCookieOptions());
}

function clearAdminCookies(res) {
  const accessOpts = getAccessCookieOptions(true);
  const opts = getRefreshCookieOptions(true);
  res.clearCookie(ADMIN_ACCESS_COOKIE, { ...accessOpts, maxAge: undefined });
  res.clearCookie(ADMIN_REFRESH_COOKIE, { ...opts, maxAge: undefined });
  res.clearCookie('repixel_csrf', { ...getCsrfCookieOptions(), maxAge: undefined });
}

export const bootstrapSuperAdmin = asyncHandler(async (req, res) => {
  const setupKey = req.headers['x-setup-key'];
  const admin = await authService.bootstrapSuperAdmin(
    { ...req.body, setupKey },
    getRequestMeta(req)
  );
  return ApiResponse.created(res, 'Super Admin initialized successfully', {
    admin: authService.formatSafeAdmin(admin),
  });
});

export const loginAdmin = asyncHandler(async (req, res) => {
  const result = await authService.loginAdmin(req.body, getRequestMeta(req));
  attachAdminCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.ok(res, 'Admin login successful', {
    admin: result.admin,
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const refreshAdminSession = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.[ADMIN_REFRESH_COOKIE] || req.body?.refreshToken;
  const result = await authService.rotateRefreshToken(
    { rawRefreshToken, subjectType: 'admin' },
    getRequestMeta(req)
  );
  attachAdminCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.ok(res, 'Admin session refreshed successfully', {
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const logoutAdmin = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.[ADMIN_REFRESH_COOKIE] || req.body?.refreshToken;
  await authService.logoutSession(
    {
      rawRefreshToken,
      subjectType: 'admin',
      subjectId: req.admin?._id || null,
    },
    getRequestMeta(req)
  );
  clearAdminCookies(res);

  return ApiResponse.ok(res, 'Admin logged out successfully', null);
});

export const getAdminProfile = asyncHandler(async (req, res) => {
  return ApiResponse.ok(res, 'Admin profile fetched successfully', {
    admin: authService.formatSafeAdmin(req.admin),
  });
});

export const changeAdminPassword = asyncHandler(async (req, res) => {
  await authService.changeAdminPassword(req.admin._id, req.body, getRequestMeta(req));
  clearAdminCookies(res);
  return ApiResponse.ok(res, 'Admin password changed successfully', null);
});

export const createAdmin = asyncHandler(async (req, res) => {
  const admin = await authService.createAdminAccount(
    req.admin._id,
    req.body,
    getRequestMeta(req)
  );
  return ApiResponse.created(res, 'Admin account created successfully', { admin });
});
