import ApiResponse from '../utils/ApiResponse.js';
import asyncHandler from '../utils/asyncHandler.js';
import env from '../config/env.js';
import {
  getAccessCookieOptions,
  getCsrfCookieOptions,
  getRefreshCookieOptions,
  verifyOAuthStateToken,
} from '../utils/generateToken.js';
import * as authService from '../services/authService.js';

const USER_ACCESS_COOKIE = 'repixel_access';
const USER_REFRESH_COOKIE = 'repixel_refresh';

function getRequestMeta(req) {
  return {
    ipAddress: req.ip,
    userAgent: req.get('user-agent') || null,
  };
}

function attachAuthCookies(res, accessToken, refreshToken, csrfToken) {
  res.cookie(USER_ACCESS_COOKIE, accessToken, getAccessCookieOptions());
  res.cookie(USER_REFRESH_COOKIE, refreshToken, getRefreshCookieOptions(false));
  res.cookie('repixel_csrf', csrfToken, getCsrfCookieOptions());
}

function clearAuthCookies(res) {
  const accessOpts = getAccessCookieOptions();
  const refreshOpts = getRefreshCookieOptions(false);
  res.clearCookie(USER_ACCESS_COOKIE, { ...accessOpts, maxAge: undefined });
  res.clearCookie(USER_REFRESH_COOKIE, { ...refreshOpts, maxAge: undefined });
  res.clearCookie('repixel_csrf', { ...getCsrfCookieOptions(), maxAge: undefined });
}

function buildGoogleCallbackUrl(req) {
  return `${req.protocol}://${req.get('host')}/api/${env.apiVersion}/auth/google/callback`;
}

export const register = asyncHandler(async (req, res) => {
  const result = await authService.registerUser(req.body, getRequestMeta(req));
  attachAuthCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.created(res, 'Account registered successfully', {
    user: result.user,
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const login = asyncHandler(async (req, res) => {
  const result = await authService.loginUser(req.body, getRequestMeta(req));
  attachAuthCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.ok(res, 'Login successful', {
    user: result.user,
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const googleLogin = asyncHandler(async (req, res) => {
  const idToken = req.body.idToken || req.body.credential;
  const code = req.body.code;
  const result = await authService.loginWithGoogle({ idToken, code }, getRequestMeta(req));
  attachAuthCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.ok(res, 'Google authentication successful', {
    user: result.user,
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const getMe = asyncHandler(async (req, res) => {
  const user = await authService.getAuthenticatedUserById(req.user._id);
  return ApiResponse.ok(res, 'Authenticated user fetched successfully', { user });
});

export const googleRedirect = asyncHandler(async (req, res) => {
  const authUrl = authService.buildGoogleOAuthUrl({
    redirectUrl: req.query.redirect,
    callbackUrl: buildGoogleCallbackUrl(req),
  });
  return res.redirect(302, authUrl);
});

export const googleCallback = asyncHandler(async (req, res) => {
  const fallbackErrorRedirect = `${env.clientUrl.replace(/\/+$/, '')}/login`;

  const resolveErrorRedirect = () => {
    try {
      if (req.query.state) {
        const parsed = verifyOAuthStateToken(String(req.query.state));
        return authService.validateOAuthRedirectUrl(parsed.redirectUrl);
      }
    } catch {
      // ignore invalid state and fall back to client login URL
    }
    return fallbackErrorRedirect;
  };

  if (req.query.error) {
    const target = new URL(resolveErrorRedirect());
    target.searchParams.set('error', String(req.query.error));
    return res.redirect(302, target.toString());
  }

  try {
    const result = await authService.handleGoogleOAuthCallback(
      {
        code: req.query.code ? String(req.query.code) : '',
        state: req.query.state ? String(req.query.state) : '',
        callbackUrl: buildGoogleCallbackUrl(req),
      },
      getRequestMeta(req)
    );

    attachAuthCookies(res, result.accessToken, result.refreshToken, result.csrfToken);
    return res.redirect(302, result.redirectUrl);
  } catch (err) {
    const target = new URL(resolveErrorRedirect());
    target.searchParams.set('error', err.message || 'Google authentication failed');
    return res.redirect(302, target.toString());
  }
});

export const refreshToken = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.[USER_REFRESH_COOKIE] || req.body?.refreshToken;
  const result = await authService.rotateRefreshToken(
    { rawRefreshToken, subjectType: 'user' },
    getRequestMeta(req)
  );
  attachAuthCookies(res, result.accessToken, result.refreshToken, result.csrfToken);

  return ApiResponse.ok(res, 'Session refreshed successfully', {
    accessToken: result.accessToken,
    csrfToken: result.csrfToken,
  });
});

export const logout = asyncHandler(async (req, res) => {
  const rawRefreshToken = req.cookies?.[USER_REFRESH_COOKIE] || req.body?.refreshToken;
  await authService.logoutSession(
    {
      rawRefreshToken,
      subjectType: 'user',
      subjectId: req.user?._id || null,
    },
    getRequestMeta(req)
  );
  clearAuthCookies(res);

  return ApiResponse.ok(res, 'Logged out successfully', null);
});

export const verifyEmail = asyncHandler(async (req, res) => {
  const user = await authService.verifyUserEmail(req.body.token);
  return ApiResponse.ok(res, 'Email verified successfully', { user });
});

export const resendVerification = asyncHandler(async (req, res) => {
  await authService.resendVerificationEmail(req.body.email);
  return ApiResponse.ok(
    res,
    'If the account exists and is unverified, a verification email has been sent',
    null
  );
});

export const forgotPassword = asyncHandler(async (req, res) => {
  await authService.forgotPassword(req.body.email);
  return ApiResponse.ok(
    res,
    'If an account with that email exists, a password reset link has been sent',
    null
  );
});

export const resetPassword = asyncHandler(async (req, res) => {
  await authService.resetPassword(req.body, getRequestMeta(req));
  clearAuthCookies(res);
  return ApiResponse.ok(res, 'Password reset successfully', null);
});
