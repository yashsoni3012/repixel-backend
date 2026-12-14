import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import env from '../config/env.js';

export function hashToken(rawToken) {
  return crypto.createHash('sha256').update(String(rawToken)).digest('hex');
}

export function generateOpaqueToken(bytes = 40) {
  return crypto.randomBytes(bytes).toString('hex');
}

export function generateCsrfToken() {
  return crypto.randomBytes(24).toString('hex');
}

export function generateUserAccessToken(user) {
  return jwt.sign(
    {
      sub: String(user._id),
      type: 'user',
      email: user.email,
      tokenVersion: user.tokenVersion || 0,
    },
    env.jwt.accessSecret,
    {
      expiresIn: env.jwt.accessExpiresIn,
      issuer: 'repixel-api',
      audience: 'repixel-user',
    }
  );
}

export function generateUserRefreshToken(user, tokenId) {
  return jwt.sign(
    {
      sub: String(user._id),
      jti: tokenId,
      type: 'user_refresh',
    },
    env.jwt.refreshSecret,
    {
      expiresIn: env.jwt.refreshExpiresIn,
      issuer: 'repixel-api',
      audience: 'repixel-user',
    }
  );
}

export function generateAdminAccessToken(admin) {
  return jwt.sign(
    {
      sub: String(admin._id),
      type: 'admin',
      role: admin.role,
      permissions: admin.permissions || [],
      tokenVersion: admin.tokenVersion || 0,
    },
    env.jwt.adminAccessSecret,
    {
      expiresIn: env.jwt.adminAccessExpiresIn,
      issuer: 'repixel-api',
      audience: 'repixel-admin',
    }
  );
}

export function generateAdminRefreshToken(admin, tokenId) {
  return jwt.sign(
    {
      sub: String(admin._id),
      jti: tokenId,
      type: 'admin_refresh',
      role: admin.role,
    },
    env.jwt.adminRefreshSecret,
    {
      expiresIn: env.jwt.adminRefreshExpiresIn,
      issuer: 'repixel-api',
      audience: 'repixel-admin',
    }
  );
}

export function verifyUserAccessToken(token) {
  return jwt.verify(token, env.jwt.accessSecret, {
    issuer: 'repixel-api',
    audience: 'repixel-user',
  });
}

export function verifyUserRefreshToken(token) {
  return jwt.verify(token, env.jwt.refreshSecret, {
    issuer: 'repixel-api',
    audience: 'repixel-user',
  });
}

export function verifyAdminAccessToken(token) {
  return jwt.verify(token, env.jwt.adminAccessSecret, {
    issuer: 'repixel-api',
    audience: 'repixel-admin',
  });
}

export function verifyAdminRefreshToken(token) {
  return jwt.verify(token, env.jwt.adminRefreshSecret, {
    issuer: 'repixel-api',
    audience: 'repixel-admin',
  });
}

export function generateOAuthStateToken(payload) {
  return jwt.sign(payload, env.jwt.accessSecret, {
    expiresIn: '10m',
    issuer: 'repixel-api',
    audience: 'repixel-google-oauth',
  });
}

export function verifyOAuthStateToken(token) {
  return jwt.verify(token, env.jwt.accessSecret, {
    issuer: 'repixel-api',
    audience: 'repixel-google-oauth',
  });
}

export function getAccessCookieOptions(isAdmin = false) {
  return {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? 'none' : 'lax',
    path: '/',
    maxAge: isAdmin ? env.jwt.adminAccessMaxAgeMs : env.jwt.accessMaxAgeMs,
  };
}

export function getRefreshCookieOptions(isAdmin = false) {
  return {
    httpOnly: true,
    secure: env.isProduction,
    sameSite: env.isProduction ? 'none' : 'lax',
    path: '/',
    maxAge: isAdmin ? env.jwt.adminRefreshMaxAgeMs : env.jwt.refreshMaxAgeMs,
  };
}

export function getCsrfCookieOptions() {
  return {
    httpOnly: false,
    secure: env.isProduction,
    sameSite: env.isProduction ? 'none' : 'lax',
    path: '/',
    maxAge: env.jwt.refreshMaxAgeMs,
  };
}
