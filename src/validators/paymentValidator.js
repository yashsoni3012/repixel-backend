import Joi from 'joi';

const objectId = Joi.number().integer().positive();

export const createOrderSchema = {
  body: Joi.object({
    purpose: Joi.string().valid('subscription', 'credits').required(),
    planId: Joi.when('purpose', {
      is: 'subscription',
      then: objectId.required(),
      otherwise: Joi.forbidden(),
    }),
    creditPackCredits: Joi.when('purpose', {
      is: 'credits',
      then: Joi.number().integer().min(10).max(100000).required(),
      otherwise: Joi.forbidden(),
    }),
    couponCode: Joi.string().trim().uppercase().min(3).max(32).optional(),
  }),
};

export const verifyPaymentSchema = {
  body: Joi.object({
    razorpay_order_id: Joi.string().trim().required(),
    razorpay_payment_id: Joi.string().trim().required(),
    razorpay_signature: Joi.string().trim().required(),
  }),
};

export const paymentFailureSchema = {
  body: Joi.object({
    razorpay_order_id: Joi.string().trim().required(),
    reason: Joi.string().trim().max(500).optional(),
  }),
};

export const subscribePlanSchema = {
  body: Joi.object({
    planId: objectId.required(),
    autoRenew: Joi.boolean().default(false),
  }),
};

export const cancelSubscriptionSchema = {
  body: Joi.object({
    reason: Joi.string().trim().max(300).optional(),
  }),
};

export const createComplaintSchema = {
  body: Joi.object({
    subject: Joi.string().trim().min(3).max(200).required(),
    description: Joi.string().trim().min(10).max(4000).required(),
    category: Joi.string()
      .valid('billing', 'processing', 'credits', 'account', 'bug', 'other')
      .default('other'),
    priority: Joi.string().valid('low', 'medium', 'high', 'urgent').default('medium'),
    relatedJob: objectId.optional(),
    relatedPayment: objectId.optional(),
  }),
};

export const complaintReplySchema = {
  body: Joi.object({
    message: Joi.string().trim().min(1).max(2000).required(),
  }),
};
