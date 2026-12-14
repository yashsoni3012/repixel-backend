import { OAuth2Client } from 'google-auth-library';
import User from '../models/User.js';
import Admin from '../models/Admin.js';
import RefreshToken from '../models/RefreshToken.js';
import ActivityLog from '../models/ActivityLog.js';
import SystemSetting from '../models/SystemSetting.js';
import ApiError from '../utils/ApiError.js';
import env, { getEnvDiagnostics } from '../config/env.js';
import logger from '../utils/logger.js';
import { withTransaction } from '../config/db.js';
import { USER_STATUS } from '../constants/jobStatus.js';
import { ADMIN_ROLES, getEffectivePermissions } from '../constants/roles.js';
import { CREDIT_TRANSACTION_TYPES } from '../constants/creditRules.js';
import {
  generateAdminAccessToken,
  generateAdminRefreshToken,
  generateCsrfToken,
  generateOAuthStateToken,
  generateOpaqueToken,
  generateUserAccessToken,
  generateUserRefreshToken,
  hashToken,
  verifyAdminRefreshToken,
  verifyOAuthStateToken,
  verifyUserRefreshToken,
} from '../utils/generateToken.js';
import {
  getConfiguredInitialFreeCredits,
  grantCredits,
} from './creditService.js';
import {
  sendPasswordResetEmail,
  sendVerificationEmail,
} from './emailService.js';

function getGoogleConfig() {
  return {
    clientId: (process.env.GOOGLE_CLIENT_ID || env.google.clientId || '').trim(),
    clientSecret: (process.env.GOOGLE_CLIENT_SECRET || env.google.clientSecret || '').trim(),
    callbackUrl: (process.env.GOOGLE_CALLBACK_URL || env.google.callbackUrl || '').trim(),
  };
}

function logMissingGoogleConfig(context) {
  const diag = getEnvDiagnostics();
  logger.warn('Google OAuth configuration incomplete', {
    context,
    envFilePath: diag.envFilePath,
    envFileExists: diag.envFileExists,
    googleClientIdConfigured: diag.googleClientIdConfigured,
    googleClientSecretConfigured: diag.googleClientSecretConfigured,
    googleCallbackUrlConfigured: diag.googleCallbackUrlConfigured,
    viteGoogleClientIdDetected: diag.viteGoogleClientIdDetected,
  });
}

function createGoogleOAuthClient(callbackUrl = undefined) {
  const { clientId, clientSecret } = getGoogleConfig();
  if (!clientId) return null;
  return new OAuth2Client(clientId, clientSecret || undefined, callbackUrl);
}

const VALID_GOOGLE_ISSUERS = new Set([
  'accounts.google.com',
  'https://accounts.google.com',
]);

export function formatSafeUser(user) {
  if (!user) return null;
  const plain = typeof user.toJSON === 'function' ? user.toJSON() : { ...user };
  delete plain.passwordHash;
  delete plain.googleId;
  delete plain.emailVerificationTokenHash;
  delete plain.emailVerificationExpiresAt;
  delete plain.passwordResetTokenHash;
  delete plain.passwordResetExpiresAt;
  delete plain.tokenVersion;
  delete plain.__v;

  const profilePhoto = plain.profileImage?.url || null;
  const sequentialId =
    typeof plain._id === 'number'
      ? plain._id
      : typeof plain.id === 'number'
        ? plain.id
        : 1;

  return {
    id: sequentialId,
    name: plain.fullName,
    fullName: plain.fullName,
    email: plain.email,
    profilePhoto,
    profileImage: plain.profileImage || { url: profilePhoto, publicId: null },
    isEmailVerified: Boolean(plain.isEmailVerified),
    authProvider: plain.authProvider || 'local',
    status: plain.status,
    credits: typeof plain.credits === 'number' ? plain.credits : 0,
    reservedCredits: typeof plain.reservedCredits === 'number' ? plain.reservedCredits : 0,
    creditsExpireAt: plain.creditsExpireAt || null,
    subscription: plain.subscription || null,
    lastLoginAt: plain.lastLoginAt || null,
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
  };
}

export async function getAuthenticatedUserById(userId) {
  const user = await User.findById(userId).populate({
    path: 'subscription',
    populate: {
      path: 'plan',
      select:
        'name slug price currency billingCycle monthlyCredits features allowedTools priorityQueue',
    },
  });

  if (!user || user.status === USER_STATUS.DELETED) {
    throw ApiError.unauthorized('User account no longer exists');
  }

  return formatSafeUser(user);
}

function validateGooglePayload(payload, expectedClientId, { requireIdTokenClaims = true } = {}) {
  if (!payload || !payload.sub || !payload.email || payload.email_verified !== true) {
    throw ApiError.unauthorized('Google account email is not verified');
  }

  if (requireIdTokenClaims) {
    if (payload.iss && !VALID_GOOGLE_ISSUERS.has(payload.iss)) {
      throw ApiError.unauthorized('Invalid Google token issuer');
    }
    if (expectedClientId && payload.aud && payload.aud !== expectedClientId) {
      throw ApiError.unauthorized('Invalid Google token audience');
    }
    if (!payload.exp || Number(payload.exp) * 1000 <= Date.now()) {
      throw ApiError.unauthorized('Google ID token has expired');
    }
  }
}

export function validateOAuthRedirectUrl(rawRedirect) {
  const defaultRedirect = `${env.clientUrl.replace(/\/+$/, '')}/dashboard`;
  if (!rawRedirect) {
    return defaultRedirect;
  }

  let candidate = String(rawRedirect).trim();
  if (candidate.startsWith('/') && !candidate.startsWith('//')) {
    candidate = `${env.clientUrl.replace(/\/+$/, '')}${candidate}`;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw ApiError.badRequest('Invalid redirect URL');
  }

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw ApiError.badRequest('Unsupported redirect URL protocol');
  }

  const allowedSet = new Set(env.allowedOrigins);
  try {
    allowedSet.add(new URL(env.clientUrl).origin);
  } catch {
    // ignore malformed clientUrl
  }

  if (!allowedSet.has(parsed.origin)) {
    throw ApiError.forbidden('Redirect URL origin is not allowed');
  }

  return parsed.toString();
}

function buildRefreshExpiryDate() {
  return new Date(Date.now() + env.jwt.refreshTtlDays * 24 * 60 * 60 * 1000);
}

async function issueTokenPair({
  subject,
  subjectType,
  familyId = generateOpaqueToken(16),
  meta = {},
}) {
  const tokenId = generateOpaqueToken(16);
  const isAdmin = subjectType === 'admin';

  const accessToken = isAdmin
    ? generateAdminAccessToken(subject)
    : generateUserAccessToken(subject);

  const refreshToken = isAdmin
    ? generateAdminRefreshToken(subject, tokenId)
    : generateUserRefreshToken(subject, tokenId);

  await RefreshToken.create({
    tokenId,
    tokenHash: hashToken(refreshToken),
    subjectType,
    subjectId: subject._id,
    subjectModel: isAdmin ? 'Admin' : 'User',
    familyId,
    expiresAt: buildRefreshExpiryDate(),
    userAgent: meta.userAgent || null,
    ipAddress: meta.ipAddress || null,
  });

  return {
    accessToken,
    refreshToken,
    csrfToken: generateCsrfToken(),
  };
}

async function recordActivity({
  actorType,
  actorId,
  action,
  resourceType = null,
  resourceId = null,
  status = 'success',
  meta = {},
  details = {},
}) {
  await ActivityLog.create({
    actorType,
    actorId,
    action,
    resourceType,
    resourceId: resourceId ? String(resourceId) : null,
    status,
    ipAddress: meta.ipAddress || null,
    userAgent: meta.userAgent || null,
    details,
  });
}

export async function registerUser({ fullName, email, password }, meta = {}) {
  const regSetting = await SystemSetting.findOne({ key: 'allowNewRegistrations' }).lean();
  if (regSetting && regSetting.value === false) {
    throw ApiError.forbidden('New user registrations are temporarily disabled');
  }

  const existing = await User.findOne({ email });
  if (existing) {
    throw ApiError.conflict('An account with this email already exists');
  }

  const passwordHash = await User.hashPassword(password);
  const rawVerifyToken = generateOpaqueToken(32);
  const initialCredits = await getConfiguredInitialFreeCredits();

  const createdUser = await withTransaction(async (session) => {
    const [user] = await User.create(
      [
        {
          fullName,
          email,
          passwordHash,
          authProvider: 'local',
          isEmailVerified: false,
          emailVerificationTokenHash: hashToken(rawVerifyToken),
          emailVerificationExpiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
          credits: 0,
          lastLoginAt: new Date(),
        },
      ],
      session ? { session } : {}
    );

    if (initialCredits > 0) {
      await grantCredits({
        userId: user._id,
        amount: initialCredits,
        type: CREDIT_TRANSACTION_TYPES.INITIAL_BONUS,
        description: 'Welcome free credits on account registration',
        referenceType: 'System',
        idempotencyKey: `welcome-${user._id}`,
        session,
      });
    }

    return User.findById(user._id).session(session);
  });

  await sendVerificationEmail(createdUser, rawVerifyToken).catch(() => {});

  const tokens = await issueTokenPair({
    subject: createdUser,
    subjectType: 'user',
    meta,
  });

  await recordActivity({
    actorType: 'user',
    actorId: createdUser._id,
    action: 'user.register',
    resourceType: 'User',
    resourceId: createdUser._id,
    meta,
  });

  return { user: formatSafeUser(createdUser), ...tokens };
}

export async function loginUser({ email, password }, meta = {}) {
  const user = await User.findOne({ email }).select('+passwordHash +tokenVersion');
  if (!user || user.status === USER_STATUS.DELETED) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  if (!user.passwordHash) {
    throw ApiError.unauthorized(
      'This account uses Google Sign-In. Please sign in with Google.'
    );
  }

  const isMatch = await user.comparePassword(password);
  if (!isMatch) {
    throw ApiError.unauthorized('Invalid email or password');
  }

  if (user.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden(`Account is ${user.status}. Please contact support.`);
  }

  user.lastLoginAt = new Date();
  await user.save();

  const tokens = await issueTokenPair({
    subject: user,
    subjectType: 'user',
    meta,
  });

  await recordActivity({
    actorType: 'user',
    actorId: user._id,
    action: 'user.login',
    resourceType: 'User',
    resourceId: user._id,
    meta,
  });

  const safeUser = await getAuthenticatedUserById(user._id);
  return { user: safeUser, ...tokens };
}

async function findOrCreateGoogleUser(payload, meta = {}) {
  if (!payload || !payload.sub || !payload.email || payload.email_verified !== true) {
    throw ApiError.unauthorized('Google account email is not verified');
  }

  const email = payload.email.toLowerCase();
  let user = await User.findOne({
    $or: [{ googleId: payload.sub }, { email }],
  }).select('+tokenVersion +googleId');

  if (user) {
    if (user.status === USER_STATUS.DELETED) {
      throw ApiError.forbidden('This account has been deleted');
    }
    if (user.status !== USER_STATUS.ACTIVE) {
      throw ApiError.forbidden(`Account is ${user.status}. Please contact support.`);
    }

    if (!user.googleId) {
      user.googleId = payload.sub;
    }
    if (!user.isEmailVerified) {
      user.isEmailVerified = true;
    }
    if (!user.profileImage?.url && payload.picture) {
      user.profileImage = { url: payload.picture, publicId: null };
    }
    user.lastLoginAt = new Date();
    await user.save();
  } else {
    const initialCredits = await getConfiguredInitialFreeCredits();
    user = await withTransaction(async (session) => {
      const [created] = await User.create(
        [
          {
            fullName: payload.name || email.split('@')[0],
            email,
            authProvider: 'google',
            googleId: payload.sub,
            isEmailVerified: true,
            profileImage: { url: payload.picture || null, publicId: null },
            credits: 0,
            lastLoginAt: new Date(),
          },
        ],
        session ? { session } : {}
      );

      if (initialCredits > 0) {
        await grantCredits({
          userId: created._id,
          amount: initialCredits,
          type: CREDIT_TRANSACTION_TYPES.INITIAL_BONUS,
          description: 'Welcome free credits on Google registration',
          referenceType: 'System',
          idempotencyKey: `welcome-${created._id}`,
          session,
        });
      }

      return User.findById(created._id).select('+tokenVersion').session(session);
    });
  }

  const tokens = await issueTokenPair({
    subject: user,
    subjectType: 'user',
    meta,
  });

  await recordActivity({
    actorType: 'user',
    actorId: user._id,
    action: 'user.google_login',
    resourceType: 'User',
    resourceId: user._id,
    meta,
  });

  const safeUser = await getAuthenticatedUserById(user._id);
  return { user: safeUser, ...tokens };
}

export async function loginWithGoogle({ idToken, code }, meta = {}) {
  const { clientId, clientSecret } = getGoogleConfig();
  const googleClient = createGoogleOAuthClient();
  if (!clientId || !googleClient) {
    logMissingGoogleConfig('loginWithGoogle');
    throw ApiError.serviceUnavailable('Google OAuth is not configured on the server');
  }

  let resolvedIdToken = idToken || null;
  let oauthAccessToken = null;

  if (!resolvedIdToken && code) {
    if (!clientSecret) {
      logMissingGoogleConfig('loginWithGoogle(code)');
      throw ApiError.serviceUnavailable('Google OAuth client secret is not configured on the server');
    }

    try {
      const oauthClient = createGoogleOAuthClient('postmessage');
      const tokenResponse = await oauthClient.getToken({
        code,
        redirect_uri: 'postmessage',
      });
      resolvedIdToken = tokenResponse.tokens?.id_token || null;
      oauthAccessToken = tokenResponse.tokens?.access_token || null;
    } catch {
      throw ApiError.unauthorized('Failed to verify Google authorization code');
    }
  }

  let payload;
  if (resolvedIdToken) {
    let ticket;
    try {
      ticket = await googleClient.verifyIdToken({
        idToken: resolvedIdToken,
        audience: clientId,
      });
    } catch {
      throw ApiError.unauthorized('Invalid or expired Google ID token');
    }

    payload = ticket.getPayload();
    validateGooglePayload(payload, clientId, { requireIdTokenClaims: true });
  } else if (oauthAccessToken) {
    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${oauthAccessToken}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!userInfoRes.ok) {
      throw ApiError.unauthorized('Failed to retrieve Google profile information');
    }
    payload = await userInfoRes.json();
    validateGooglePayload(payload, clientId, { requireIdTokenClaims: false });
  } else {
    throw ApiError.badRequest('Google ID token or authorization code is required');
  }

  return findOrCreateGoogleUser(payload, meta);
}

export function buildGoogleOAuthUrl({ redirectUrl, callbackUrl }) {
  const { clientId, clientSecret, callbackUrl: configuredCallback } = getGoogleConfig();
  if (!clientId || !clientSecret) {
    logMissingGoogleConfig('buildGoogleOAuthUrl');
    throw ApiError.serviceUnavailable(
      'Google OAuth is not configured on the server (missing GOOGLE_CLIENT_ID or GOOGLE_CLIENT_SECRET)'
    );
  }

  const resolvedCallback = configuredCallback || callbackUrl;
  const safeRedirect = validateOAuthRedirectUrl(redirectUrl);
  const state = generateOAuthStateToken({
    redirectUrl: safeRedirect,
    callbackUrl: resolvedCallback,
    nonce: generateOpaqueToken(8),
  });

  const oauthClient = createGoogleOAuthClient(resolvedCallback);
  return oauthClient.generateAuthUrl({
    access_type: 'offline',
    scope: ['openid', 'email', 'profile'],
    state,
    prompt: 'select_account',
  });
}

export async function handleGoogleOAuthCallback({ code, state, callbackUrl }, meta = {}) {
  if (!code || !state) {
    throw ApiError.badRequest('Missing Google OAuth authorization code or state');
  }

  let statePayload;
  try {
    statePayload = verifyOAuthStateToken(state);
  } catch {
    throw ApiError.unauthorized('Invalid or expired Google OAuth state');
  }

  const safeRedirect = validateOAuthRedirectUrl(statePayload.redirectUrl);
  const { clientId, clientSecret, callbackUrl: configuredCallback } = getGoogleConfig();
  if (!clientId || !clientSecret) {
    throw ApiError.serviceUnavailable('Google OAuth is not configured on the server');
  }

  const resolvedCallback = statePayload.callbackUrl || configuredCallback || callbackUrl;
  const oauthClient = createGoogleOAuthClient(resolvedCallback);

  let tokens;
  try {
    const tokenResponse = await oauthClient.getToken(code);
    tokens = tokenResponse.tokens;
  } catch {
    throw ApiError.unauthorized('Failed to exchange Google authorization code');
  }

  let profilePayload;
  if (tokens.id_token) {
    try {
      const ticket = await oauthClient.verifyIdToken({
        idToken: tokens.id_token,
        audience: clientId,
      });
      profilePayload = ticket.getPayload();
    } catch {
      throw ApiError.unauthorized('Invalid Google ID token received during OAuth callback');
    }
  } else if (tokens.access_token) {
    const userInfoRes = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
      signal: AbortSignal.timeout(10000),
    });
    if (!userInfoRes.ok) {
      throw ApiError.unauthorized('Failed to retrieve Google profile information');
    }
    profilePayload = await userInfoRes.json();
  } else {
    throw ApiError.unauthorized('Google OAuth response did not include identity tokens');
  }

  validateGooglePayload(profilePayload, clientId, {
    requireIdTokenClaims: Boolean(tokens.id_token),
  });

  const authResult = await findOrCreateGoogleUser(profilePayload, meta);
  return {
    ...authResult,
    redirectUrl: safeRedirect,
  };
}

export async function rotateRefreshToken({ rawRefreshToken, subjectType }, meta = {}) {
  if (!rawRefreshToken) {
    throw ApiError.unauthorized('Refresh token is required');
  }

  const isAdmin = subjectType === 'admin';
  let payload;
  try {
    payload = isAdmin
      ? verifyAdminRefreshToken(rawRefreshToken)
      : verifyUserRefreshToken(rawRefreshToken);
  } catch {
    throw ApiError.unauthorized('Invalid or expired refresh token');
  }

  const expectedType = isAdmin ? 'admin_refresh' : 'user_refresh';
  if (payload.type !== expectedType || !payload.jti) {
    throw ApiError.unauthorized('Invalid refresh token payload');
  }

  const tokenRecord = await RefreshToken.findOne({
    tokenId: payload.jti,
    subjectType,
  });

  if (!tokenRecord || tokenRecord.tokenHash !== hashToken(rawRefreshToken)) {
    throw ApiError.unauthorized('Refresh token not recognized');
  }

  // Reuse detection: if a rotated/revoked refresh token is presented again, revoke entire family
  if (tokenRecord.revokedAt) {
    await RefreshToken.updateMany(
      { familyId: tokenRecord.familyId, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'reuse_detected' } }
    );
    if (isAdmin) {
      await Admin.findByIdAndUpdate(tokenRecord.subjectId, { $inc: { tokenVersion: 1 } });
    } else {
      await User.findByIdAndUpdate(tokenRecord.subjectId, { $inc: { tokenVersion: 1 } });
    }
    throw ApiError.unauthorized('Refresh token reuse detected. All sessions revoked.');
  }

  if (tokenRecord.expiresAt <= new Date()) {
    throw ApiError.unauthorized('Refresh token expired');
  }

  const subject = isAdmin
    ? await Admin.findById(tokenRecord.subjectId).select('+tokenVersion')
    : await User.findById(tokenRecord.subjectId).select('+tokenVersion');

  if (!subject) {
    throw ApiError.unauthorized('Account not found');
  }

  if (isAdmin && !subject.isActive) {
    throw ApiError.forbidden('Admin account is deactivated');
  }

  if (!isAdmin && subject.status !== USER_STATUS.ACTIVE) {
    throw ApiError.forbidden(`Account is ${subject.status}`);
  }

  const nextTokens = await issueTokenPair({
    subject,
    subjectType,
    familyId: tokenRecord.familyId,
    meta,
  });

  const nextPayload = isAdmin
    ? verifyAdminRefreshToken(nextTokens.refreshToken)
    : verifyUserRefreshToken(nextTokens.refreshToken);

  tokenRecord.revokedAt = new Date();
  tokenRecord.revokedReason = 'rotated';
  tokenRecord.replacedByTokenId = nextPayload.jti;
  await tokenRecord.save();

  return nextTokens;
}

export async function logoutSession({ rawRefreshToken, subjectType, subjectId }, meta = {}) {
  if (rawRefreshToken) {
    await RefreshToken.findOneAndUpdate(
      { tokenHash: hashToken(rawRefreshToken), subjectType, revokedAt: null },
      { $set: { revokedAt: new Date(), revokedReason: 'logout' } }
    );
  }

  if (subjectId) {
    await recordActivity({
      actorType: subjectType,
      actorId: subjectId,
      action: `${subjectType}.logout`,
      resourceType: subjectType === 'admin' ? 'Admin' : 'User',
      resourceId: subjectId,
      meta,
    });
  }
}

export async function verifyUserEmail(rawToken) {
  const tokenHash = hashToken(rawToken);
  const user = await User.findOne({
    emailVerificationTokenHash: tokenHash,
    emailVerificationExpiresAt: { $gt: new Date() },
  }).select('+emailVerificationTokenHash +emailVerificationExpiresAt');

  if (!user) {
    throw ApiError.badRequest('Invalid or expired email verification token');
  }

  user.isEmailVerified = true;
  user.emailVerificationTokenHash = null;
  user.emailVerificationExpiresAt = null;
  await user.save();

  return getAuthenticatedUserById(user._id);
}

export async function resendVerificationEmail(email) {
  const user = await User.findOne({ email });
  if (!user || user.status === USER_STATUS.DELETED) {
    return;
  }
  if (user.isEmailVerified) {
    throw ApiError.badRequest('Email is already verified');
  }

  const rawToken = generateOpaqueToken(32);
  user.emailVerificationTokenHash = hashToken(rawToken);
  user.emailVerificationExpiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000);
  await user.save();

  await sendVerificationEmail(user, rawToken).catch(() => {});
}

export async function forgotPassword(email) {
  const user = await User.findOne({ email });
  if (!user || user.status !== USER_STATUS.ACTIVE) {
    return;
  }

  const rawToken = generateOpaqueToken(32);
  user.passwordResetTokenHash = hashToken(rawToken);
  user.passwordResetExpiresAt = new Date(Date.now() + 60 * 60 * 1000);
  await user.save();

  await sendPasswordResetEmail(user, rawToken).catch(() => {});
}

export async function resetPassword({ token, password }, meta = {}) {
  const tokenHash = hashToken(token);
  const user = await User.findOne({
    passwordResetTokenHash: tokenHash,
    passwordResetExpiresAt: { $gt: new Date() },
  }).select('+passwordResetTokenHash +passwordResetExpiresAt +tokenVersion');

  if (!user) {
    throw ApiError.badRequest('Invalid or expired password reset token');
  }

  user.passwordHash = await User.hashPassword(password);
  user.passwordResetTokenHash = null;
  user.passwordResetExpiresAt = null;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();

  await RefreshToken.updateMany(
    { subjectType: 'user', subjectId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'password_reset' } }
  );

  await recordActivity({
    actorType: 'user',
    actorId: user._id,
    action: 'user.password_reset',
    resourceType: 'User',
    resourceId: user._id,
    meta,
  });
}

export async function changeUserPassword(userId, { currentPassword, newPassword }, meta = {}) {
  const user = await User.findById(userId).select('+passwordHash +tokenVersion');
  if (!user) {
    throw ApiError.notFound('User not found');
  }

  if (user.passwordHash) {
    const valid = await user.comparePassword(currentPassword);
    if (!valid) {
      throw ApiError.unauthorized('Current password is incorrect');
    }
  }

  user.passwordHash = await User.hashPassword(newPassword);
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();

  await RefreshToken.updateMany(
    { subjectType: 'user', subjectId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'password_changed' } }
  );

  await recordActivity({
    actorType: 'user',
    actorId: user._id,
    action: 'user.password_change',
    resourceType: 'User',
    resourceId: user._id,
    meta,
  });
}

export async function deleteUserAccount(userId, { password }, meta = {}) {
  const user = await User.findById(userId).select('+passwordHash +tokenVersion');
  if (!user || user.status === USER_STATUS.DELETED) {
    throw ApiError.notFound('User account not found');
  }

  if (user.authProvider === 'local' && user.passwordHash) {
    if (!password || !(await user.comparePassword(password))) {
      throw ApiError.unauthorized('Password confirmation failed');
    }
  }

  user.status = USER_STATUS.DELETED;
  user.deletedAt = new Date();
  user.email = `deleted_${user._id}_${Date.now()}@deleted.repixel.local`;
  user.fullName = 'Deleted User';
  user.passwordHash = null;
  user.googleId = undefined;
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await user.save();

  await RefreshToken.updateMany(
    { subjectType: 'user', subjectId: user._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'account_deleted' } }
  );

  await recordActivity({
    actorType: 'user',
    actorId: user._id,
    action: 'user.account_deleted',
    resourceType: 'User',
    resourceId: user._id,
    meta,
  });
}

// ==================== ADMIN AUTHENTICATION ====================

export function formatSafeAdmin(admin) {
  if (!admin) return null;
  const plain = typeof admin.toJSON === 'function' ? admin.toJSON() : { ...admin };
  delete plain.passwordHash;
  delete plain.tokenVersion;
  delete plain.__v;

  const sequentialId =
    typeof plain._id === 'number'
      ? plain._id
      : typeof plain.id === 'number'
        ? plain.id
        : 1;

  return {
    id: sequentialId,
    name: plain.fullName,
    fullName: plain.fullName,
    email: plain.email,
    role: plain.role,
    permissions: getEffectivePermissions(plain),
    isActive: Boolean(plain.isActive),
    lastLoginAt: plain.lastLoginAt || null,
    createdAt: plain.createdAt || null,
    updatedAt: plain.updatedAt || null,
  };
}

export async function bootstrapSuperAdmin({ fullName, email, password, setupKey }, meta = {}) {
  if (!env.superAdmin.setupKey || setupKey !== env.superAdmin.setupKey) {
    throw ApiError.forbidden('Invalid setup key');
  }

  const existingSuperAdmin = await Admin.exists({ role: ADMIN_ROLES.SUPER_ADMIN });
  if (existingSuperAdmin) {
    throw ApiError.conflict('Super Admin has already been initialized');
  }

  const passwordHash = await Admin.hashPassword(password);
  const admin = await Admin.create({
    fullName,
    email,
    passwordHash,
    role: ADMIN_ROLES.SUPER_ADMIN,
    isActive: true,
  });

  await recordActivity({
    actorType: 'system',
    actorId: admin._id,
    action: 'admin.bootstrap_super_admin',
    resourceType: 'Admin',
    resourceId: admin._id,
    meta,
  });

  return Admin.findById(admin._id);
}

export async function loginAdmin({ email, password }, meta = {}) {
  const admin = await Admin.findOne({ email }).select('+passwordHash +tokenVersion');
  if (!admin) {
    throw ApiError.unauthorized('Invalid admin credentials');
  }

  const valid = await admin.comparePassword(password);
  if (!valid) {
    throw ApiError.unauthorized('Invalid admin credentials');
  }

  if (!admin.isActive) {
    throw ApiError.forbidden('Admin account is deactivated');
  }

  admin.lastLoginAt = new Date();
  await admin.save();

  const effectiveAdmin = admin.toObject();
  effectiveAdmin.permissions = getEffectivePermissions(admin);

  const tokens = await issueTokenPair({
    subject: { ...effectiveAdmin, _id: admin._id, tokenVersion: admin.tokenVersion },
    subjectType: 'admin',
    meta,
  });

  await recordActivity({
    actorType: 'admin',
    actorId: admin._id,
    action: 'admin.login',
    resourceType: 'Admin',
    resourceId: admin._id,
    meta,
  });

  const safeAdmin = await Admin.findById(admin._id).lean();
  return {
    admin: formatSafeAdmin(safeAdmin),
    ...tokens,
  };
}

export async function createAdminAccount(creatorAdminId, data, meta = {}) {
  const existing = await Admin.findOne({ email: data.email });
  if (existing) {
    throw ApiError.conflict('An admin with this email already exists');
  }

  const passwordHash = await Admin.hashPassword(data.password);
  const admin = await Admin.create({
    fullName: data.fullName,
    email: data.email,
    passwordHash,
    role: data.role,
    permissions: data.permissions || [],
    createdBy: creatorAdminId,
    isActive: true,
  });

  await recordActivity({
    actorType: 'admin',
    actorId: creatorAdminId,
    action: 'admin.create_admin',
    resourceType: 'Admin',
    resourceId: admin._id,
    meta,
    details: { role: admin.role, email: admin.email },
  });

  return Admin.findById(admin._id);
}

export async function changeAdminPassword(adminId, { currentPassword, newPassword }, meta = {}) {
  const admin = await Admin.findById(adminId).select('+passwordHash +tokenVersion');
  if (!admin) {
    throw ApiError.notFound('Admin account not found');
  }

  const valid = await admin.comparePassword(currentPassword);
  if (!valid) {
    throw ApiError.unauthorized('Current password is incorrect');
  }

  admin.passwordHash = await Admin.hashPassword(newPassword);
  admin.tokenVersion = (admin.tokenVersion || 0) + 1;
  await admin.save();

  await RefreshToken.updateMany(
    { subjectType: 'admin', subjectId: admin._id, revokedAt: null },
    { $set: { revokedAt: new Date(), revokedReason: 'password_changed' } }
  );

  await recordActivity({
    actorType: 'admin',
    actorId: admin._id,
    action: 'admin.password_change',
    resourceType: 'Admin',
    resourceId: admin._id,
    meta,
  });
}
