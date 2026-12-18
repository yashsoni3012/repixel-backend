import { describe, it, expect, vi, beforeEach } from 'vitest';
import request from 'supertest';
import mongoose from 'mongoose';
import jwt from 'jsonwebtoken';
import { OAuth2Client } from 'google-auth-library';
import app from '../src/app.js';
import User from '../src/models/User.js';
import Admin from '../src/models/Admin.js';
import AIModel from '../src/models/AIModel.js';
import SubscriptionPlan from '../src/models/SubscriptionPlan.js';
import RefreshToken from '../src/models/RefreshToken.js';
import ActivityLog from '../src/models/ActivityLog.js';
import {
  generateAdminAccessToken,
  generateUserAccessToken,
  generateUserRefreshToken,
  hashToken,
} from '../src/utils/generateToken.js';
import { getEnvDiagnostics } from '../src/config/env.js';
import { ADMIN_ROLES } from '../src/constants/roles.js';

describe('Authentication & RBAC Permissions', () => {
  const userId = 1;
  const supportAdminId = 2;
  const financeAdminId = 3;
  const superAdminId = 1;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('validates registration input and enforces strong password rules', async () => {
    const res = await request(app).post('/api/v1/auth/register').send({
      fullName: 'A',
      email: 'not-an-email',
      password: 'weak',
    });

    expect(res.status).toBe(400);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Validation failed');
    expect(res.body.errors.length).toBeGreaterThanOrEqual(3);
  });

  it('rejects unauthenticated access to protected user endpoints', async () => {
    const res = await request(app).get('/api/v1/users/profile');

    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('prevents an admin token from authenticating as a user and vice versa', async () => {
    const adminToken = generateAdminAccessToken({
      _id: superAdminId,
      role: ADMIN_ROLES.SUPER_ADMIN,
      permissions: [],
      tokenVersion: 0,
    });

    const userRes = await request(app)
      .get('/api/v1/users/profile')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(userRes.status).toBe(401);

    const userToken = generateUserAccessToken({
      _id: userId,
      email: 'user@example.com',
      tokenVersion: 0,
    });

    const adminRes = await request(app)
      .get('/api/v1/admin/dashboard/stats')
      .set('Authorization', `Bearer ${userToken}`);
    expect(adminRes.status).toBe(401);
  });

  it('enforces Admin RBAC permissions per role', async () => {
    const supportAdmin = {
      _id: supportAdminId,
      fullName: 'Support Admin',
      email: 'support@repixel.ai',
      role: ADMIN_ROLES.SUPPORT_ADMIN,
      permissions: [],
      isActive: true,
      tokenVersion: 0,
    };

    vi.spyOn(Admin, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(supportAdmin),
    });

    const supportToken = generateAdminAccessToken(supportAdmin);

    // Support Admin should NOT be allowed to refund payments or update system settings
    const refundAttempt = await request(app)
      .post('/api/v1/admin/payments/999/refund')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ reason: 'Unauthorized attempt' });

    expect(refundAttempt.status).toBe(403);
    expect(refundAttempt.body.message).toContain('Missing required permissions');

    const settingsAttempt = await request(app)
      .patch('/api/v1/admin/settings')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({ settings: { maintenanceMode: true } });

    expect(settingsAttempt.status).toBe(403);

    // Only Super Admin may create other admins
    const createAdminAttempt = await request(app)
      .post('/api/v1/admin/auth/admins')
      .set('Authorization', `Bearer ${supportToken}`)
      .send({
        fullName: 'New Admin',
        email: 'newadmin@repixel.ai',
        password: 'StrongPassword1',
        role: 'admin',
      });

    expect(createAdminAttempt.status).toBe(403);
    expect(createAdminAttempt.body.message).toContain('Insufficient role privileges');
  });

  it('allows Finance Admin on payment revenue but blocks AI model config changes', async () => {
    const financeAdmin = {
      _id: financeAdminId,
      fullName: 'Finance Admin',
      email: 'finance@repixel.ai',
      role: ADMIN_ROLES.FINANCE_ADMIN,
      permissions: [],
      isActive: true,
      tokenVersion: 0,
    };

    vi.spyOn(Admin, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(financeAdmin),
    });

    const financeToken = generateAdminAccessToken(financeAdmin);

    const modelAttempt = await request(app)
      .patch('/api/v1/admin/models/repixel-upscale-realesrgan/config')
      .set('Authorization', `Bearer ${financeToken}`)
      .send({ enabled: false });

    expect(modelAttempt.status).toBe(403);
  });

  it('rejects cookie-based refresh without matching CSRF header and detects refresh reuse', async () => {
    const rawRefresh = generateUserRefreshToken({ _id: userId }, 'token-jti-1');

    // Missing X-CSRF-Token when repixel_csrf cookie is present
    const csrfFail = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`repixel_refresh=${rawRefresh}`, 'repixel_csrf=csrf123']);

    expect(csrfFail.status).toBe(403);
    expect(csrfFail.body.message).toContain('CSRF');

    // Simulate reused (already revoked) refresh token -> revokes family + bumps tokenVersion
    vi.spyOn(RefreshToken, 'findOne').mockResolvedValue({
      tokenId: 'token-jti-1',
      tokenHash: hashToken(rawRefresh),
      subjectType: 'user',
      subjectId: userId,
      familyId: 'fam-1',
      revokedAt: new Date(Date.now() - 10000),
      expiresAt: new Date(Date.now() + 100000),
    });
    const updateManySpy = vi.spyOn(RefreshToken, 'updateMany').mockResolvedValue({});
    const bumpSpy = vi.spyOn(User, 'findByIdAndUpdate').mockResolvedValue({});

    const reuseRes = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`repixel_refresh=${rawRefresh}`, 'repixel_csrf=csrf123'])
      .set('X-CSRF-Token', 'csrf123');

    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.message).toContain('reuse detected');
    expect(updateManySpy).toHaveBeenCalledTimes(1);
    expect(bumpSpy).toHaveBeenCalledTimes(1);
  });

  it('redirects to Google OAuth consent screen for allowed frontend redirects and blocks open redirects', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';

    const okRes = await request(app)
      .get('/api/v1/auth/google/redirect')
      .query({ redirect: 'http://localhost:5173/dashboard' });

    expect(okRes.status).toBe(302);
    expect(okRes.headers.location).toContain('https://accounts.google.com/o/oauth2/v2/auth');
    expect(okRes.headers.location).toContain('test-google-client-id');
    expect(okRes.headers.location).toContain('state=');

    const openRedirectRes = await request(app)
      .get('/api/v1/auth/google/redirect')
      .query({ redirect: 'https://evil-phishing.example.com/steal' });

    expect(openRedirectRes.status).toBe(403);
    expect(openRedirectRes.body.message).toContain('not allowed');
  });

  it('allows authenticating user routes via HttpOnly repixel_access cookie', async () => {
    const activeUser = {
      _id: userId,
      fullName: 'Cookie User',
      email: 'cookie@repixel.ai',
      status: 'active',
      tokenVersion: 0,
    };

    const accessToken = generateUserAccessToken(activeUser);
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({
        select: vi.fn().mockResolvedValue(activeUser),
      })
      .mockReturnValueOnce({
        populate: vi.fn().mockResolvedValue(activeUser),
      });

    const profileRes = await request(app)
      .get('/api/v1/users/profile')
      .set('Cookie', [`repixel_access=${accessToken}`]);

    expect(profileRes.status).toBe(200);
    expect(profileRes.body.success).toBe(true);
    expect(profileRes.body.data.user.email).toBe('cookie@repixel.ai');
  });

  it('verifies Google ID token rather than returning 503 when GOOGLE_CLIENT_ID is configured, and exposes safe boolean diagnostics', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    process.env.GOOGLE_CLIENT_SECRET = 'test-google-client-secret';

    const diagnostics = getEnvDiagnostics();
    expect(diagnostics.googleClientIdConfigured).toBe(true);
    expect(diagnostics.googleClientSecretConfigured).toBe(true);
    // Ensure diagnostics never expose credential values
    expect(JSON.stringify(diagnostics)).not.toContain('test-google-client-id');
    expect(JSON.stringify(diagnostics)).not.toContain('test-google-client-secret');

    const res = await request(app)
      .post('/api/v1/auth/google')
      .send({ idToken: 'invalid-google-id-token-for-verification-check' });

    // Must reach Google ID token verification (401), NOT 503 Service Unavailable
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
    expect(res.body.message).toBe('Invalid or expired Google ID token');
  });

  it('POST /api/v1/auth/google creates session cookies, tokens, and returns safe normalized user data', async () => {
    process.env.GOOGLE_CLIENT_ID = 'test-google-client-id.apps.googleusercontent.com';
    const googleUserDoc = {
      _id: userId,
      fullName: 'Google Creator',
      email: 'google.user@repixel.ai',
      authProvider: 'google',
      googleId: 'google-sub-123',
      passwordHash: 'should_never_leak',
      profileImage: { url: 'https://lh3.googleusercontent.com/avatar.png', publicId: null },
      isEmailVerified: true,
      status: 'active',
      credits: 10,
      reservedCredits: 0,
      subscription: { status: 'active', plan: { name: 'Pro', slug: 'pro' } },
      tokenVersion: 0,
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue({
      getPayload: () => ({
        sub: 'google-sub-123',
        email: 'google.user@repixel.ai',
        email_verified: true,
        name: 'Google Creator',
        picture: 'https://lh3.googleusercontent.com/avatar.png',
        iss: 'https://accounts.google.com',
        aud: 'test-google-client-id.apps.googleusercontent.com',
        exp: Math.floor(Date.now() / 1000) + 3600,
      }),
    });

    vi.spyOn(User, 'findOne').mockReturnValue({
      select: vi.fn().mockResolvedValue(googleUserDoc),
    });
    vi.spyOn(User, 'findById').mockReturnValue({
      populate: vi.fn().mockResolvedValue(googleUserDoc),
    });
    vi.spyOn(RefreshToken, 'create').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    const res = await request(app)
      .post('/api/v1/auth/google')
      .send({ credential: 'valid_mocked_google_id_token_1234567890' });

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.accessToken).toBeTruthy();
    expect(res.body.data.user).toMatchObject({
      id: 1,
      name: 'Google Creator',
      email: 'google.user@repixel.ai',
      profilePhoto: 'https://lh3.googleusercontent.com/avatar.png',
      credits: 10,
      status: 'active',
      subscription: { status: 'active', plan: { name: 'Pro', slug: 'pro' } },
    });
    expect(res.body.data.user.passwordHash).toBeUndefined();
    expect(res.body.data.user.googleId).toBeUndefined();
    expect(res.body.data.user._id).toBeUndefined();

    const setCookies = res.headers['set-cookie'] || [];
    expect(setCookies.some((c) => c.startsWith('repixel_access='))).toBe(true);
    expect(setCookies.some((c) => c.startsWith('repixel_refresh='))).toBe(true);
    expect(setCookies.some((c) => c.startsWith('repixel_csrf='))).toBe(true);
  });

  it('GET /api/v1/auth/me authenticates via Bearer or HttpOnly cookie and rejects missing/invalid/expired tokens', async () => {
    // 1. Unauthenticated -> 401
    const unauthRes = await request(app).get('/api/v1/auth/me');
    expect(unauthRes.status).toBe(401);
    expect(unauthRes.body.success).toBe(false);

    // 2. Invalid token -> 401
    const invalidRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer not.a.valid.jwt');
    expect(invalidRes.status).toBe(401);

    // 3. Expired token -> 401
    const expiredToken = jwt.sign(
      { sub: String(userId), type: 'user', email: 'me@repixel.ai', tokenVersion: 0 },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: -10, issuer: 'repixel-api', audience: 'repixel-user' }
    );
    const expiredRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${expiredToken}`);
    expect(expiredRes.status).toBe(401);

    // 4. Valid session via HttpOnly repixel_access cookie -> 200 with full safe MongoDB user info
    const dbUser = {
      _id: userId,
      fullName: 'Me User',
      email: 'me@repixel.ai',
      profileImage: { url: 'https://cdn.example.com/me.png', publicId: null },
      passwordHash: 'secret_hash',
      googleId: 'secret_google_id',
      status: 'active',
      credits: 25,
      reservedCredits: 2,
      subscription: { status: 'active', plan: { name: 'Pro', slug: 'pro' } },
      tokenVersion: 0,
    };

    const validToken = generateUserAccessToken(dbUser);
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(dbUser) })
      .mockReturnValueOnce({ populate: vi.fn().mockResolvedValue(dbUser) });

    const meCookieRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [`repixel_access=${validToken}`]);

    expect(meCookieRes.status).toBe(200);
    expect(meCookieRes.body).toMatchObject({
      success: true,
      message: 'Authenticated user fetched successfully',
      data: {
        user: {
          id: 1,
          name: 'Me User',
          email: 'me@repixel.ai',
          profilePhoto: 'https://cdn.example.com/me.png',
          credits: 25,
          status: 'active',
          subscription: { status: 'active', plan: { name: 'Pro', slug: 'pro' } },
        },
      },
    });
    expect(meCookieRes.body.data.user.passwordHash).toBeUndefined();
    expect(meCookieRes.body.data.user.googleId).toBeUndefined();
    expect(meCookieRes.body.data.user._id).toBeUndefined();
  });

  it('rotates refresh token cleanly and clears all auth cookies on logout', async () => {
    const activeUser = {
      _id: userId,
      fullName: 'Refresh User',
      email: 'refresh@repixel.ai',
      status: 'active',
      tokenVersion: 0,
    };
    const oldRefresh = generateUserRefreshToken(activeUser, 'jti-old');
    const tokenDoc = {
      tokenId: 'jti-old',
      tokenHash: hashToken(oldRefresh),
      subjectType: 'user',
      subjectId: userId,
      familyId: 'family-1',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 600000),
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(RefreshToken, 'findOne').mockResolvedValue(tokenDoc);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(activeUser),
    });
    vi.spyOn(RefreshToken, 'create').mockResolvedValue({});

    const refreshRes = await request(app)
      .post('/api/v1/auth/refresh-token')
      .set('Cookie', [`repixel_refresh=${oldRefresh}`, 'repixel_csrf=csrf_ok'])
      .set('X-CSRF-Token', 'csrf_ok');

    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.success).toBe(true);
    expect(refreshRes.body.data.accessToken).toBeTruthy();
    expect(tokenDoc.revokedReason).toBe('rotated');
    expect(tokenDoc.save).toHaveBeenCalledTimes(1);

    // Logout revokes token and clears repixel_access, repixel_refresh, repixel_csrf
    const revokeSpy = vi.spyOn(RefreshToken, 'findOneAndUpdate').mockResolvedValue(tokenDoc);
    const logoutRes = await request(app)
      .post('/api/v1/auth/logout')
      .set('Cookie', [`repixel_refresh=${oldRefresh}`, 'repixel_csrf=csrf_ok'])
      .set('X-CSRF-Token', 'csrf_ok');

    expect(logoutRes.status).toBe(200);
    expect(logoutRes.body.success).toBe(true);
    expect(revokeSpy).toHaveBeenCalledTimes(1);
    const cleared = (logoutRes.headers['set-cookie'] || []).join(';');
    expect(cleared).toContain('repixel_access=;');
    expect(cleared).toContain('repixel_refresh=;');
    expect(cleared).toContain('repixel_csrf=;');
  });

  it('allows browser logout from allowed CORS origin without explicit X-CSRF-Token header, but rejects mismatched CSRF header', async () => {
    const oldRefresh = generateUserRefreshToken({ _id: userId }, 'jti-browser-logout');
    vi.spyOn(RefreshToken, 'findOneAndUpdate').mockResolvedValue({});

    // Browser POST from http://localhost:5173 with cookies and no X-CSRF-Token -> 200
    const browserLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', [`repixel_refresh=${oldRefresh}`, 'repixel_csrf=csrf_cookie']);

    expect(browserLogout.status).toBe(200);
    expect(browserLogout.body.success).toBe(true);

    // Explicit mismatched X-CSRF-Token -> 403
    const mismatchLogout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', 'http://localhost:5173')
      .set('Cookie', [`repixel_refresh=${oldRefresh}`, 'repixel_csrf=csrf_cookie'])
      .set('X-CSRF-Token', 'wrong_csrf');

    expect(mismatchLogout.status).toBe(403);
    expect(mismatchLogout.body.success).toBe(false);
  });

  it('logs in admin via /admin/auth/login and /admin/login, issuing accessToken + cookies and authenticating /admin/auth/me', async () => {
    const passwordHash = await Admin.hashPassword('yash@3012');
    const superAdminDoc = {
      _id: superAdminId,
      fullName: 'Yash Ranpura',
      email: 'yashranpura3@gmail.com',
      passwordHash,
      role: ADMIN_ROLES.SUPER_ADMIN,
      permissions: [],
      isActive: true,
      tokenVersion: 0,
      lastLoginAt: null,
      comparePassword(candidate) {
        return Admin.prototype.comparePassword.call(this, candidate);
      },
      save: vi.fn().mockResolvedValue(true),
      toObject() {
        return { ...this };
      },
      toJSON() {
        return { ...this };
      },
    };

    vi.spyOn(Admin, 'findOne').mockReturnValue({
      select: vi.fn().mockResolvedValue(superAdminDoc),
    });
    vi.spyOn(Admin, 'findById')
      .mockReturnValueOnce({
        lean: vi.fn().mockResolvedValue(superAdminDoc),
      })
      .mockReturnValueOnce({
        select: vi.fn().mockResolvedValue(superAdminDoc),
      })
      .mockReturnValueOnce({
        select: vi.fn().mockResolvedValue(superAdminDoc),
      });
    vi.spyOn(RefreshToken, 'create').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    const loginRes = await request(app)
      .post('/api/v1/admin/auth/login')
      .send({ email: 'yashranpura3@gmail.com', password: 'yash@3012' });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.success).toBe(true);
    expect(loginRes.body.data.accessToken).toBeTruthy();
    expect(loginRes.body.data.admin).toMatchObject({
      id: 1,
      name: 'Yash Ranpura',
      email: 'yashranpura3@gmail.com',
      role: ADMIN_ROLES.SUPER_ADMIN,
      isActive: true,
    });
    expect(loginRes.body.data.admin.permissions.length).toBeGreaterThan(10);
    expect(loginRes.body.data.admin.passwordHash).toBeUndefined();

    const adminCookies = loginRes.headers['set-cookie'] || [];
    expect(adminCookies.some((c) => c.startsWith('repixel_admin_access='))).toBe(true);
    expect(adminCookies.some((c) => c.startsWith('repixel_admin_refresh='))).toBe(true);

    // Bearer token authentication on /api/v1/admin/auth/me
    const bearerMeRes = await request(app)
      .get('/api/v1/admin/auth/me')
      .set('Authorization', `Bearer ${loginRes.body.data.accessToken}`);
    expect(bearerMeRes.status).toBe(200);
    expect(bearerMeRes.body.data.admin.email).toBe('yashranpura3@gmail.com');

    // Cookie authentication on /api/v1/admin/me
    const cookieMeRes = await request(app)
      .get('/api/v1/admin/me')
      .set('Cookie', [`repixel_admin_access=${loginRes.body.data.accessToken}`]);
    expect(cookieMeRes.status).toBe(200);
    expect(cookieMeRes.body.data.admin.email).toBe('yashranpura3@gmail.com');
  });

  it('automatically slides/rotates expired repixel_access cookie when valid repixel_refresh cookie is present', async () => {
    const activeUser = {
      _id: userId,
      fullName: 'Persistent User',
      email: 'persist@repixel.ai',
      status: 'active',
      tokenVersion: 0,
    };

    const expiredAccessCookie = jwt.sign(
      { sub: String(userId), type: 'user', email: activeUser.email, tokenVersion: 0 },
      process.env.JWT_ACCESS_SECRET,
      { expiresIn: -10, issuer: 'repixel-api', audience: 'repixel-user' }
    );
    const validRefresh = generateUserRefreshToken(activeUser, 'jti-slide-1');
    const tokenDoc = {
      tokenId: 'jti-slide-1',
      tokenHash: hashToken(validRefresh),
      subjectType: 'user',
      subjectId: userId,
      familyId: 'fam-slide',
      revokedAt: null,
      expiresAt: new Date(Date.now() + 86400000),
      save: vi.fn().mockResolvedValue(true),
    };

    vi.spyOn(RefreshToken, 'findOne').mockResolvedValue(tokenDoc);
    vi.spyOn(User, 'findById')
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(activeUser) }) // rotateRefreshToken
      .mockReturnValueOnce({ select: vi.fn().mockResolvedValue(activeUser) }) // authenticateUser
      .mockReturnValueOnce({ populate: vi.fn().mockResolvedValue(activeUser) }); // getMe
    vi.spyOn(RefreshToken, 'create').mockResolvedValue({});

    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Cookie', [
        `repixel_access=${expiredAccessCookie}`,
        `repixel_refresh=${validRefresh}`,
      ]);

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.data.user.email).toBe('persist@repixel.ai');
    const cookies = (res.headers['set-cookie'] || []).join(';');
    expect(cookies).toContain('repixel_access=');
    expect(cookies).toContain('repixel_refresh=');
    expect(tokenDoc.revokedReason).toBe('rotated');
  });

  it('Super Admin can list AI endpoints, create/update/toggle/delete AI tools, and include them in plans', async () => {
    const superAdmin = {
      _id: superAdminId,
      fullName: 'Super Admin',
      email: 'super@repixel.ai',
      role: ADMIN_ROLES.SUPER_ADMIN,
      permissions: [],
      isActive: true,
      tokenVersion: 0,
    };
    const superToken = generateAdminAccessToken(superAdmin);

    vi.spyOn(Admin, 'findById').mockReturnValue({
      select: vi.fn().mockResolvedValue(superAdmin),
    });
    vi.spyOn(AIModel, 'updateOne').mockResolvedValue({});
    vi.spyOn(AIModel, 'updateMany').mockResolvedValue({});
    vi.spyOn(ActivityLog, 'create').mockResolvedValue({});

    // 1. Endpoints catalog check returns ONLY the 3 retained AI endpoints
    const epRes = await request(app)
      .get('/api/v1/admin/tools/endpoints')
      .set('Authorization', `Bearer ${superToken}`);
    expect(epRes.status).toBe(200);
    expect(epRes.body.data.endpoints.map((e) => e.endpointPath)).toEqual([
      '/api/ai/upscale',
      '/api/ai/color-enhance',
      '/api/ai/restore-photo',
    ]);

    // 2. Reject creating or reactivating removed AI tools
    const removedCreateRes = await request(app)
      .post('/api/v1/admin/tools')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Face Restoration',
        tool: 'face_restoration',
        endpointPath: '/api/ai/restore-face',
        creditCost: 2,
      });
    expect(removedCreateRes.status).toBe(400);

    vi.spyOn(AIModel, 'findOne').mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue({
        _id: 9,
        modelId: 'repixel-bg-rmbg2',
        tool: 'background_removal',
        enabled: false,
      }),
    });
    const reactivateRes = await request(app)
      .patch('/api/v1/admin/tools/9/status')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ enabled: true });
    expect(reactivateRes.status).toBe(400);

    // 3. Reject assigning removed tools to a subscription plan
    const badPlanRes = await request(app)
      .post('/api/v1/admin/plans')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Invalid Plan',
        slug: 'invalid-plan',
        price: 499,
        billingCycle: 'monthly',
        durationDays: 30,
        monthlyCredits: 100,
        allowedTools: ['image_upscaling', 'image_enhancement'],
      });
    expect(badPlanRes.status).toBe(400);

    // 4. Create valid retained AI Tool config and Plan using only retained tools
    vi.spyOn(AIModel, 'findOne').mockReturnValue({ lean: vi.fn().mockResolvedValue(null) });
    const createModelSpy = vi.spyOn(AIModel, 'create').mockImplementation(async (doc) => ({
      _id: 6,
      id: 6,
      ...doc,
    }));

    const createRes = await request(app)
      .post('/api/v1/admin/tools')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Color Enhancement',
        creditCost: 2,
      });

    expect(createRes.status).toBe(201);
    expect(createModelSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Color Enhancement',
        tool: 'color_enhancement',
        modelId: 'repixel-color-enhance-v1',
        endpointPath: '/api/ai/color-enhance',
        version: '1.0.0',
        creditCost: 2,
      })
    );

    vi.spyOn(SubscriptionPlan, 'create').mockResolvedValue({
      _id: 4,
      name: 'Studio Color',
      slug: 'studio-color',
      price: 999,
      currency: 'INR',
      billingCycle: 'monthly',
      durationDays: 30,
      monthlyCredits: 300,
      allowedTools: ['image_upscaling', 'color_enhancement'],
    });

    const planRes = await request(app)
      .post('/api/v1/admin/plans')
      .set('Authorization', `Bearer ${superToken}`)
      .send({
        name: 'Studio Color',
        slug: 'studio-color',
        price: 999,
        billingCycle: 'monthly',
        durationDays: 30,
        monthlyCredits: 300,
        allowedTools: ['image_upscaling', 'color_enhancement'],
      });
    expect(planRes.status).toBe(201);
    expect(planRes.body.data.plan.allowedTools).toEqual([
      'image_upscaling',
      'color_enhancement',
    ]);

    // 5. Toggle status and delete retained model entry
    vi.spyOn(AIModel, 'findOne').mockReturnValueOnce({
      lean: vi.fn().mockResolvedValue({
        _id: 6,
        modelId: 'repixel-color-enhance-v1',
        tool: 'color_enhancement',
        enabled: true,
      }),
    });
    vi.spyOn(AIModel, 'findOneAndUpdate').mockResolvedValue({
      _id: 6,
      modelId: 'repixel-color-enhance-v1',
      tool: 'color_enhancement',
      enabled: false,
    });
    const statusRes = await request(app)
      .patch('/api/v1/admin/tools/6/status')
      .set('Authorization', `Bearer ${superToken}`)
      .send({ enabled: false });
    expect(statusRes.status).toBe(200);
    expect(statusRes.body.data.model.enabled).toBe(false);

    vi.spyOn(AIModel, 'findOneAndDelete').mockResolvedValue({
      _id: 6,
      modelId: 'repixel-color-enhance-v1',
      tool: 'color_enhancement',
    });
    vi.spyOn(AIModel, 'exists').mockResolvedValue(null);
    vi.spyOn(SubscriptionPlan, 'updateMany').mockResolvedValue({});
    const delRes = await request(app)
      .delete('/api/v1/admin/tools/6')
      .set('Authorization', `Bearer ${superToken}`);
    expect(delRes.status).toBe(200);
    expect(delRes.body.data.deleted).toBe(true);
  });
});
