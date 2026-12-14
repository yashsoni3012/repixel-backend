import Subscription from '../models/Subscription.js';
import User from '../models/User.js';
import logger from '../utils/logger.js';

let expiryInterval = null;

export async function expireOverdueSubscriptions() {
  const now = new Date();
  const expiredSubs = await Subscription.find({
    status: 'active',
    endDate: { $ne: null, $lte: now },
  });

  if (expiredSubs.length === 0) {
    return 0;
  }

  let expiredCount = 0;
  for (const sub of expiredSubs) {
    sub.status = 'expired';
    await sub.save();

    await User.updateOne(
      { _id: sub.user, subscription: sub._id },
      { $set: { subscription: null } }
    );
    expiredCount += 1;
  }

  logger.info('Processed expired subscriptions', { expiredCount });
  return expiredCount;
}

export function startSubscriptionExpiryJob(intervalMs = 60 * 60 * 1000) {
  if (expiryInterval) return;

  expiryInterval = setInterval(() => {
    expireOverdueSubscriptions().catch((err) => {
      logger.error('Subscription expiry job error', { message: err.message });
    });
  }, intervalMs);

  if (typeof expiryInterval.unref === 'function') {
    expiryInterval.unref();
  }
}

export function stopSubscriptionExpiryJob() {
  if (expiryInterval) {
    clearInterval(expiryInterval);
    expiryInterval = null;
  }
}
