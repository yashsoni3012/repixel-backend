import User from '../models/User.js';
import AIModel from '../models/AIModel.js';
import CreditTransaction from '../models/CreditTransaction.js';
import SystemSetting from '../models/SystemSetting.js';
import ApiError from '../utils/ApiError.js';
import env from '../config/env.js';
import { withTransaction } from '../config/db.js';
import {
  CREDIT_TRANSACTION_TYPES,
  DEFAULT_TOOL_CREDITS,
  resolveToolCreditCost,
} from '../constants/creditRules.js';
import { IMAGE_TOOLS } from '../constants/imageTools.js';
import { buildPaginatedResult, parsePagination } from '../utils/pagination.js';

export async function getConfiguredInitialFreeCredits() {
  const setting = await SystemSetting.findOne({ key: 'initialFreeCredits' }).lean();
  if (setting && typeof setting.value === 'number' && setting.value >= 0) {
    return setting.value;
  }
  return env.credits.initialFreeCredits;
}

export async function getToolCreditCost(toolName, settings = {}, modelConfig = null) {
  if (modelConfig && typeof modelConfig.creditCost === 'number') {
    if (toolName === IMAGE_TOOLS.IMAGE_UPSCALING) {
      const defaultBase = DEFAULT_TOOL_CREDITS[IMAGE_TOOLS.IMAGE_UPSCALING][2];
      const scale = Number(settings?.scale) === 4 ? 4 : 2;
      if (modelConfig.creditCost !== defaultBase) {
        return scale === 4 ? modelConfig.creditCost * 2 : modelConfig.creditCost;
      }
      return resolveToolCreditCost(toolName, settings, DEFAULT_TOOL_CREDITS);
    }
    return modelConfig.creditCost;
  }

  const setting = await SystemSetting.findOne({ key: 'toolCreditCosts' }).lean();
  const configuredMap =
    setting && typeof setting.value === 'object' ? setting.value : null;

  if (configuredMap && configuredMap[toolName] !== undefined) {
    return resolveToolCreditCost(toolName, settings, configuredMap);
  }

  if (!modelConfig) {
    const model = await AIModel.findOne({ tool: toolName }).lean();
    if (model && typeof model.creditCost === 'number') {
      if (toolName === IMAGE_TOOLS.IMAGE_UPSCALING) {
        const defaultBase = DEFAULT_TOOL_CREDITS[IMAGE_TOOLS.IMAGE_UPSCALING][2];
        const scale = Number(settings?.scale) === 4 ? 4 : 2;
        if (model.creditCost !== defaultBase) {
          return scale === 4 ? model.creditCost * 2 : model.creditCost;
        }
      } else {
        return model.creditCost;
      }
    }
  }

  return resolveToolCreditCost(toolName, settings, DEFAULT_TOOL_CREDITS);
}

/**
 * Checks if a user's promotional/bonus credits have expired and zeroes expired balance atomically.
 */
export async function enforceCreditExpiryIfNeeded(userId, session = null) {
  const now = new Date();
  const user = await User.findById(userId).session(session);
  if (!user) return null;

  if (user.creditsExpireAt && user.creditsExpireAt <= now && user.credits > 0) {
    const expiredAmount = user.credits;
    const updated = await User.findOneAndUpdate(
      { _id: userId, credits: expiredAmount, creditsExpireAt: { $lte: now } },
      { $set: { credits: 0, creditsExpireAt: null } },
      { new: true, session }
    );

    if (updated) {
      await CreditTransaction.create(
        [
          {
            user: userId,
            type: CREDIT_TRANSACTION_TYPES.EXPIRY,
            amount: -expiredAmount,
            balanceBefore: expiredAmount,
            balanceAfter: 0,
            description: 'Promotional credits expired',
            referenceType: 'System',
          },
        ],
        session ? { session } : {}
      );
      return updated;
    }
  }
  return user;
}

export async function getUserCreditSummary(userId) {
  const user = await enforceCreditExpiryIfNeeded(userId);
  if (!user) {
    throw ApiError.notFound('User not found');
  }

  return {
    availableCredits: user.credits,
    reservedCredits: user.reservedCredits,
    totalAllocated: user.credits + user.reservedCredits,
    creditsExpireAt: user.creditsExpireAt,
  };
}

export async function grantCredits({
  userId,
  amount,
  type,
  description,
  referenceType = null,
  referenceId = null,
  idempotencyKey = null,
  expiresAt = null,
  performedByAdmin = null,
  metadata = {},
  session: externalSession = null,
}) {
  if (!Number.isInteger(amount) || amount <= 0) {
    throw ApiError.badRequest('Credit grant amount must be a positive integer');
  }

  const run = async (session) => {
    if (idempotencyKey) {
      const existing = await CreditTransaction.findOne({ idempotencyKey }).session(session);
      if (existing) {
        const currentUser = await User.findById(userId).session(session);
        return { transaction: existing, user: currentUser, deduplicated: true };
      }
    }

    const updateDoc = { $inc: { credits: amount } };
    if (expiresAt) {
      updateDoc.$set = { creditsExpireAt: expiresAt };
    }

    const updatedUser = await User.findByIdAndUpdate(userId, updateDoc, {
      new: true,
      session,
    });

    if (!updatedUser) {
      throw ApiError.notFound('User not found');
    }

    const balanceAfter = updatedUser.credits;
    const balanceBefore = balanceAfter - amount;

    const [transaction] = await CreditTransaction.create(
      [
        {
          user: userId,
          type,
          amount,
          balanceBefore,
          balanceAfter,
          description,
          idempotencyKey: idempotencyKey || undefined,
          referenceType,
          referenceId,
          performedByAdmin,
          expiresAt,
          metadata,
        },
      ],
      session ? { session } : {}
    );

    return { transaction, user: updatedUser, deduplicated: false };
  };

  if (externalSession) {
    return run(externalSession);
  }
  return withTransaction(run);
}

export function buildInsufficientCreditsError(requiredCredits = null, availableCredits = null) {
  const details =
    requiredCredits !== null && availableCredits !== null
      ? ` (requires ${requiredCredits} ${requiredCredits === 1 ? 'credit' : 'credits'}, available ${availableCredits})`
      : '';
  const message = `You do not have enough credits to process this image${details}. Please purchase more credits or upgrade your plan.`;
  return ApiError.badRequest(message, [
    {
      field: 'credits',
      message,
    },
  ]);
}

export async function reserveCredits({
  userId,
  amount,
  jobId,
  description,
  idempotencyKey,
  session: externalSession = null,
}) {
  if (!Number.isInteger(amount) || amount < 0) {
    throw ApiError.badRequest('Invalid credit reservation amount');
  }

  if (amount > 0 && (!jobId || !idempotencyKey)) {
    throw ApiError.badRequest(
      'Job ID and idempotency key are required for credit reservation'
    );
  }

  if (amount === 0) {
    const user = await User.findById(userId).session(externalSession);
    return { user, transaction: null };
  }

  const run = async (session) => {
    const currentUser = await enforceCreditExpiryIfNeeded(userId, session);

    if (idempotencyKey) {
      const existing = await CreditTransaction.findOne({ idempotencyKey }).session(session);
      if (existing) {
        const user = await User.findById(userId).session(session);
        return { user, transaction: existing, deduplicated: true };
      }
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: userId, credits: { $gte: amount } },
      { $inc: { credits: -amount, reservedCredits: amount } },
      { new: true, session }
    );

    if (!updatedUser) {
      throw buildInsufficientCreditsError(amount, currentUser?.credits ?? null);
    }

    const balanceAfter = updatedUser.credits;
    const balanceBefore = balanceAfter + amount;

    const [transaction] = await CreditTransaction.create(
      [
        {
          user: userId,
          type: CREDIT_TRANSACTION_TYPES.RESERVATION,
          amount: -amount,
          balanceBefore,
          balanceAfter,
          description,
          idempotencyKey,
          referenceType: 'ProcessingJob',
          referenceId: jobId,
        },
      ],
      session ? { session } : {}
    );

    return { user: updatedUser, transaction, deduplicated: false };
  };

  if (externalSession) {
    return run(externalSession);
  }
  return withTransaction(run);
}

export async function finalizeReservedCredits({
  userId,
  amount,
  jobId,
  description = 'Credits consumed for completed AI job',
}) {
  if (!amount || amount <= 0) return { deduplicated: false };

  const idempotencyKey = `job-deduct-${jobId}`;
  return withTransaction(async (session) => {
    const existing = await CreditTransaction.findOne({ idempotencyKey }).session(session);
    if (existing) {
      return { transaction: existing, deduplicated: true };
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: userId, reservedCredits: { $gte: amount } },
      { $inc: { reservedCredits: -amount } },
      { new: true, session }
    );

    if (!updatedUser) {
      throw ApiError.conflict('Reserved credits state mismatch during finalization');
    }

    const [transaction] = await CreditTransaction.create(
      [
        {
          user: userId,
          type: CREDIT_TRANSACTION_TYPES.DEDUCTION,
          amount: 0,
          balanceBefore: updatedUser.credits,
          balanceAfter: updatedUser.credits,
          description,
          idempotencyKey,
          referenceType: 'ProcessingJob',
          referenceId: jobId,
          metadata: { finalizedReservedAmount: amount },
        },
      ],
      session ? { session } : {}
    );

    return { transaction, user: updatedUser, deduplicated: false };
  });
}

export async function refundReservedCredits({
  userId,
  amount,
  jobId,
  description = 'Refund for failed or cancelled AI job',
}) {
  if (!amount || amount <= 0) return { deduplicated: false };

  const idempotencyKey = `job-refund-${jobId}`;
  return withTransaction(async (session) => {
    const existing = await CreditTransaction.findOne({ idempotencyKey }).session(session);
    if (existing) {
      return { transaction: existing, deduplicated: true };
    }

    const updatedUser = await User.findOneAndUpdate(
      { _id: userId, reservedCredits: { $gte: amount } },
      { $inc: { credits: amount, reservedCredits: -amount } },
      { new: true, session }
    );

    if (!updatedUser) {
      throw ApiError.conflict('Reserved credits not available for refund');
    }

    const balanceAfter = updatedUser.credits;
    const balanceBefore = balanceAfter - amount;

    const [transaction] = await CreditTransaction.create(
      [
        {
          user: userId,
          type: CREDIT_TRANSACTION_TYPES.REFUND,
          amount,
          balanceBefore,
          balanceAfter,
          description,
          idempotencyKey,
          referenceType: 'ProcessingJob',
          referenceId: jobId,
        },
      ],
      session ? { session } : {}
    );

    return { transaction, user: updatedUser, deduplicated: false };
  });
}

export async function adjustCreditsByAdmin({
  userId,
  amount,
  reason,
  adminId,
  expiresAt = null,
}) {
  if (!Number.isInteger(amount) || amount === 0) {
    throw ApiError.badRequest('Adjustment amount must be a non-zero integer');
  }

  return withTransaction(async (session) => {
    const filter = amount < 0 ? { _id: userId, credits: { $gte: Math.abs(amount) } } : { _id: userId };
    const update = { $inc: { credits: amount } };
    if (expiresAt && amount > 0) {
      update.$set = { creditsExpireAt: expiresAt };
    }

    const updatedUser = await User.findOneAndUpdate(filter, update, {
      new: true,
      session,
    });

    if (!updatedUser) {
      const exists = await User.exists({ _id: userId }).session(session);
      if (!exists) {
        throw ApiError.notFound('User not found');
      }
      throw ApiError.badRequest('Adjustment would result in a negative credit balance');
    }

    const balanceAfter = updatedUser.credits;
    const balanceBefore = balanceAfter - amount;

    const [transaction] = await CreditTransaction.create(
      [
        {
          user: userId,
          type: CREDIT_TRANSACTION_TYPES.ADMIN_ADJUSTMENT,
          amount,
          balanceBefore,
          balanceAfter,
          description: reason,
          referenceType: 'Admin',
          referenceId: adminId,
          performedByAdmin: adminId,
          expiresAt: amount > 0 ? expiresAt : null,
        },
      ],
      session ? { session } : {}
    );

    return { user: updatedUser, transaction };
  });
}

export async function getUserCreditTransactions(userId, query = {}) {
  const { page, limit, skip, sort } = parsePagination(query, { defaultLimit: 10 });
  const filter = { user: userId };
  if (query.type) {
    filter.type = query.type;
  }
  if (query.clean === 'true' && !query.type) {
    filter.$nor = [{ type: 'deduction', amount: 0, referenceType: 'ProcessingJob' }];
  }

  const [items, total] = await Promise.all([
    CreditTransaction.find(filter)
      .populate('performedByAdmin', 'fullName email')
      .sort(sort)
      .skip(skip)
      .limit(limit)
      .lean(),
    CreditTransaction.countDocuments(filter),
  ]);

  return buildPaginatedResult(items, total, page, limit);
}
