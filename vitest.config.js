import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    globals: true,
    clearMocks: true,
    restoreMocks: true,
    testTimeout: 15000,
    env: {
      NODE_ENV: 'test',
      JWT_ACCESS_SECRET: 'test_user_access_secret_32_characters_min',
      JWT_REFRESH_SECRET: 'test_user_refresh_secret_32_characters_min',
      JWT_ADMIN_ACCESS_SECRET: 'test_admin_access_secret_32_characters_min',
      JWT_ADMIN_REFRESH_SECRET: 'test_admin_refresh_secret_32_characters_min',
      RAZORPAY_KEY_ID: 'rzp_test_123456',
      RAZORPAY_KEY_SECRET: 'test_razorpay_secret_key_12345',
      RAZORPAY_WEBHOOK_SECRET: 'test_razorpay_webhook_secret_12345',
      AI_SERVICE_URL: 'http://127.0.0.1:59999',
      AI_SERVICE_SECRET: 'test_ai_shared_secret',
      ALLOWED_ORIGINS: 'http://localhost:5173',
    },
  },
});
