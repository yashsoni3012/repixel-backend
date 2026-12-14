import Joi from 'joi';
import { IMAGE_TOOL_LIST } from '../constants/imageTools.js';

const objectId = Joi.number().integer().positive();

export const objectIdParamSchema = {
  params: Joi.object({
    id: objectId.required(),
  }),
};

export const modelIdParamSchema = {
  params: Joi.object({
    id: Joi.string().trim().min(1).max(100).required(),
  }),
};

export const updateUserStatusSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    status: Joi.string().valid('active', 'suspended', 'banned').required(),
    reason: Joi.string().trim().max(300).optional(),
  }),
};

export const adjustCreditsSchema = {
  body: Joi.object({
    userId: objectId.required(),
    amount: Joi.number().integer().not(0).min(-100000).max(100000).required(),
    reason: Joi.string().trim().min(3).max(300).required(),
    expiresAt: Joi.date().iso().greater('now').optional(),
  }),
};

export const adjustUserCreditsParamSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    amount: Joi.number().integer().not(0).min(-100000).max(100000).required(),
    reason: Joi.string().trim().min(3).max(300).required(),
    expiresAt: Joi.date().iso().greater('now').optional(),
  }),
};

export const updateImageStatusSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    status: Joi.string().valid('active', 'flagged', 'removed').required(),
    moderationReason: Joi.string().trim().max(300).allow('', null),
  }),
};

const toolIdentifier = Joi.string()
  .trim()
  .lowercase()
  .pattern(/^[a-z][a-z0-9_-]{1,63}$/);

export const createModelSchema = {
  body: Joi.object({
    name: Joi.string().trim().min(2).max(100).required(),
    creditCost: Joi.number().integer().min(0).max(1000).default(1),
    modelId: Joi.string()
      .trim()
      .lowercase()
      .pattern(/^[a-z0-9-]{2,80}$/)
      .allow('', null)
      .optional(),
    tool: toolIdentifier.allow('', null).optional(),
    description: Joi.string().trim().max(500).allow('', null).default(''),
    aliases: Joi.array()
      .items(Joi.string().trim().lowercase().pattern(/^[a-z0-9_-]{2,64}$/))
      .default([]),
    version: Joi.string().trim().min(1).max(32).allow('', null).optional(),
    enabled: Joi.boolean().default(true),
    endpointPath: Joi.string()
      .trim()
      .pattern(/^\/api\/ai\/[a-z0-9-]+$/)
      .allow('', null)
      .optional()
      .messages({
        'string.pattern.base': 'endpointPath must match /api/ai/<tool-endpoint>',
      }),
    timeoutMs: Joi.number().integer().min(5000).max(600000).allow(null).optional(),
    maxResolution: Joi.object({
      width: Joi.number().integer().min(64).max(16000).default(4096),
      height: Joi.number().integer().min(64).max(16000).default(4096),
    })
      .allow(null)
      .optional(),
    defaultSettings: Joi.object().allow(null).optional(),
  }),
};

export const updateModelSchema = {
  params: Joi.object({ id: Joi.string().trim().required() }),
  body: Joi.object({
    name: Joi.string().trim().min(2).max(100),
    tool: toolIdentifier,
    description: Joi.string().trim().max(500).allow(''),
    aliases: Joi.array().items(
      Joi.string().trim().lowercase().pattern(/^[a-z0-9_-]{2,64}$/)
    ),
    version: Joi.string().trim().min(1).max(32),
    enabled: Joi.boolean(),
    endpointPath: Joi.string()
      .trim()
      .pattern(/^\/api\/ai\/[a-z0-9-]+$/),
    creditCost: Joi.number().integer().min(0).max(1000),
    timeoutMs: Joi.number().integer().min(5000).max(600000),
    maxResolution: Joi.object({
      width: Joi.number().integer().min(64).max(16000).required(),
      height: Joi.number().integer().min(64).max(16000).required(),
    }),
    defaultSettings: Joi.object(),
  }).min(1),
};

export const updateModelStatusSchema = {
  params: Joi.object({ id: Joi.string().trim().required() }),
  body: Joi.object({
    enabled: Joi.boolean().required(),
  }),
};

export const updateModelConfigSchema = {
  params: Joi.object({ id: Joi.string().trim().required() }),
  body: Joi.object({
    name: Joi.string().trim().min(2).max(100),
    tool: toolIdentifier,
    description: Joi.string().trim().max(500).allow(''),
    aliases: Joi.array().items(
      Joi.string().trim().lowercase().pattern(/^[a-z0-9_-]{2,64}$/)
    ),
    version: Joi.string().trim().min(1).max(32),
    endpointPath: Joi.string()
      .trim()
      .pattern(/^\/api\/ai\/[a-z0-9-]+$/),
    enabled: Joi.boolean(),
    creditCost: Joi.number().integer().min(0).max(1000),
    timeoutMs: Joi.number().integer().min(5000).max(600000),
    maxResolution: Joi.object({
      width: Joi.number().integer().min(64).max(16000).required(),
      height: Joi.number().integer().min(64).max(16000).required(),
    }),
    defaultSettings: Joi.object(),
  }).min(1),
};

export const createPlanSchema = {
  body: Joi.object({
    name: Joi.string().trim().min(2).max(80).required(),
    slug: Joi.string().trim().lowercase().min(2).max(60).required(),
    description: Joi.string().trim().max(500).allow(''),
    price: Joi.number().min(0).required(),
    currency: Joi.string().trim().uppercase().length(3).default('INR'),
    billingCycle: Joi.string().valid('monthly', 'yearly', 'lifetime', 'free').required(),
    durationDays: Joi.number().integer().min(0).required(),
    monthlyCredits: Joi.number().integer().min(0).required(),
    maxUploadSizeMb: Joi.number().integer().min(1).max(200).default(15),
    features: Joi.array().items(Joi.string().trim()).default([]),
    allowedTools: Joi.array().items(toolIdentifier).default(IMAGE_TOOL_LIST),
    priorityQueue: Joi.boolean().default(false),
    isActive: Joi.boolean().default(true),
    sortOrder: Joi.number().integer().default(0),
  }),
};

export const updatePlanSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    name: Joi.string().trim().min(2).max(80),
    description: Joi.string().trim().max(500).allow(''),
    price: Joi.number().min(0),
    currency: Joi.string().trim().uppercase().length(3),
    billingCycle: Joi.string().valid('monthly', 'yearly', 'lifetime', 'free'),
    durationDays: Joi.number().integer().min(0),
    monthlyCredits: Joi.number().integer().min(0),
    maxUploadSizeMb: Joi.number().integer().min(1).max(200),
    features: Joi.array().items(Joi.string().trim()),
    allowedTools: Joi.array().items(toolIdentifier),
    priorityQueue: Joi.boolean(),
    sortOrder: Joi.number().integer(),
  }).min(1),
};

export const updatePlanStatusSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    isActive: Joi.boolean().required(),
  }),
};

export const refundPaymentSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    amount: Joi.number().positive().optional(),
    reason: Joi.string().trim().min(3).max(300).required(),
  }),
};

export const updateComplaintStatusSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    status: Joi.string().valid('open', 'in_progress', 'resolved', 'closed').required(),
    priority: Joi.string().valid('low', 'medium', 'high', 'urgent').optional(),
    assignedAdmin: objectId.allow(null).optional(),
  }),
};

export const createPromotionSchema = {
  body: Joi.object({
    code: Joi.string().trim().uppercase().min(3).max(32).required(),
    description: Joi.string().trim().max(300).allow(''),
    discountType: Joi.string().valid('percentage', 'fixed').required(),
    discountValue: Joi.number().positive().required(),
    maxDiscountAmount: Joi.number().min(0).allow(null),
    minOrderAmount: Joi.number().min(0).default(0),
    applicableTo: Joi.string().valid('all', 'subscription', 'credits').default('all'),
    usageLimit: Joi.number().integer().min(1).allow(null),
    perUserLimit: Joi.number().integer().min(1).default(1),
    startsAt: Joi.date().iso(),
    expiresAt: Joi.date().iso().required(),
    isActive: Joi.boolean().default(true),
  }),
};

export const updatePromotionSchema = {
  params: Joi.object({ id: objectId.required() }),
  body: Joi.object({
    description: Joi.string().trim().max(300).allow(''),
    discountType: Joi.string().valid('percentage', 'fixed'),
    discountValue: Joi.number().positive(),
    maxDiscountAmount: Joi.number().min(0).allow(null),
    minOrderAmount: Joi.number().min(0),
    applicableTo: Joi.string().valid('all', 'subscription', 'credits'),
    usageLimit: Joi.number().integer().min(1).allow(null),
    perUserLimit: Joi.number().integer().min(1),
    startsAt: Joi.date().iso(),
    expiresAt: Joi.date().iso(),
    isActive: Joi.boolean(),
  }).min(1),
};

export const updateSettingsSchema = {
  body: Joi.object({
    settings: Joi.object()
      .pattern(
        Joi.string().valid(
          'maintenanceMode',
          'initialFreeCredits',
          'creditPackPricePerCreditInr',
          'maxUploadSizeMb',
          'allowNewRegistrations',
          'toolCreditCosts'
        ),
        Joi.any()
      )
      .min(1)
      .required(),
  }),
};
