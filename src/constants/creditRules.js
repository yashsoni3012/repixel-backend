import { IMAGE_TOOLS } from './imageTools.js';

export const CREDIT_TRANSACTION_TYPES = Object.freeze({
  INITIAL_BONUS: 'initial_bonus',
  RESERVATION: 'reservation',
  DEDUCTION: 'deduction',
  REFUND: 'refund',
  BONUS: 'bonus',
  SUBSCRIPTION_GRANT: 'subscription_grant',
  PURCHASE: 'purchase',
  ADMIN_ADJUSTMENT: 'admin_adjustment',
  EXPIRY: 'expiry',
});

export const CREDIT_TRANSACTION_TYPE_LIST = Object.freeze(
  Object.values(CREDIT_TRANSACTION_TYPES)
);

export const DEFAULT_TOOL_CREDITS = Object.freeze({
  [IMAGE_TOOLS.IMAGE_ENHANCEMENT]: 1,
  [IMAGE_TOOLS.IMAGE_UPSCALING]: {
    2: 2,
    4: 4,
  },
  [IMAGE_TOOLS.OLD_PHOTO_RESTORATION]: 3,
  [IMAGE_TOOLS.FACE_RESTORATION]: 2,
  [IMAGE_TOOLS.BACKGROUND_REMOVAL]: 1,
});

export function resolveToolCreditCost(toolName, settings = {}, toolConfigs = DEFAULT_TOOL_CREDITS) {
  const configured = toolConfigs[toolName] ?? DEFAULT_TOOL_CREDITS[toolName];

  if (toolName === IMAGE_TOOLS.IMAGE_UPSCALING) {
    const scale = Number(settings?.scale) === 4 ? 4 : 2;
    if (typeof configured === 'object' && configured !== null) {
      return Number(configured[scale] ?? DEFAULT_TOOL_CREDITS[IMAGE_TOOLS.IMAGE_UPSCALING][scale]);
    }
    if (typeof configured === 'number') {
      return scale === 4 ? configured * 2 : configured;
    }
    return DEFAULT_TOOL_CREDITS[IMAGE_TOOLS.IMAGE_UPSCALING][scale];
  }

  if (typeof configured === 'number' && configured >= 0) {
    return configured;
  }

  return 1;
}
