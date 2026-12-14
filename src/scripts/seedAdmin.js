import env from '../config/env.js';
import { connectDatabase, disconnectDatabase } from '../config/db.js';
import Admin from '../models/Admin.js';
import { ADMIN_ROLES } from '../constants/roles.js';
import logger from '../utils/logger.js';

async function seedSuperAdmin() {
  const email = (env.superAdmin.email || '').trim().toLowerCase();
  const password = env.superAdmin.password || '';
  const fullName = (env.superAdmin.name || 'Super Admin').trim();

  if (!email || !password) {
    throw new Error(
      'SUPER_ADMIN_EMAIL and SUPER_ADMIN_PASSWORD must be configured in .env'
    );
  }

  await connectDatabase();

  const passwordHash = await Admin.hashPassword(password);
  const existing = await Admin.findOne({ email }).select('+passwordHash');

  if (existing) {
    existing.fullName = fullName;
    existing.passwordHash = passwordHash;
    existing.role = ADMIN_ROLES.SUPER_ADMIN;
    existing.isActive = true;
    await existing.save();
    logger.info('Updated existing Super Admin account', {
      adminId: String(existing._id),
      email: existing.email,
      role: existing.role,
    });
  } else {
    const created = await Admin.create({
      fullName,
      email,
      passwordHash,
      role: ADMIN_ROLES.SUPER_ADMIN,
      isActive: true,
    });
    logger.info('Created Super Admin account', {
      adminId: String(created._id),
      email: created.email,
      role: created.role,
    });
  }

  await disconnectDatabase();
}

seedSuperAdmin()
  .then(() => {
    process.exit(0);
  })
  .catch(async (error) => {
    logger.error('Failed to seed Super Admin', { message: error.message });
    await disconnectDatabase().catch(() => {});
    process.exit(1);
  });
