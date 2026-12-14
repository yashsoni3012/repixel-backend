import Joi from 'joi';

const objectId = Joi.number().integer().positive();
const passwordRule = Joi.string()
  .min(8)
  .max(72)
  .pattern(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).+$/)
  .messages({
    'string.pattern.base':
      'Password must include at least one uppercase letter, one lowercase letter, and one digit',
  });

export const registerSchema = {
  body: Joi.object({
    fullName: Joi.string().trim().min(2).max(100).required(),
    email: Joi.string().trim().email().lowercase().required(),
    password: passwordRule.required(),
  }),
};

export const loginSchema = {
  body: Joi.object({
    email: Joi.string().trim().email().lowercase().required(),
    password: Joi.string().required(),
  }),
};

export const googleAuthSchema = {
  body: Joi.object({
    idToken: Joi.string().trim().min(20),
    credential: Joi.string().trim().min(20),
    code: Joi.string().trim().min(10),
  }).or('idToken', 'credential', 'code'),
};

export const verifyEmailSchema = {
  body: Joi.object({
    token: Joi.string().trim().min(10).required(),
  }),
};

export const resendVerificationSchema = {
  body: Joi.object({
    email: Joi.string().trim().email().lowercase().required(),
  }),
};

export const forgotPasswordSchema = {
  body: Joi.object({
    email: Joi.string().trim().email().lowercase().required(),
  }),
};

export const resetPasswordSchema = {
  body: Joi.object({
    token: Joi.string().trim().min(10).required(),
    password: passwordRule.required(),
  }),
};

export const changePasswordSchema = {
  body: Joi.object({
    currentPassword: Joi.string().required(),
    newPassword: passwordRule.required(),
  }),
};

export const updateProfileSchema = {
  body: Joi.object({
    fullName: Joi.string().trim().min(2).max(100),
    profileImageUrl: Joi.string().uri().allow(null, ''),
  }).min(1),
};

export const deleteAccountSchema = {
  body: Joi.object({
    password: Joi.string().allow('', null),
    confirmation: Joi.string().valid('DELETE').required(),
  }),
};

export const adminLoginSchema = {
  body: Joi.object({
    email: Joi.string().trim().email().lowercase().required(),
    password: Joi.string().required(),
  }),
};

export const createAdminSchema = {
  body: Joi.object({
    fullName: Joi.string().trim().min(2).max(100).required(),
    email: Joi.string().trim().email().lowercase().required(),
    password: passwordRule.required(),
    role: Joi.string()
      .valid('super_admin', 'admin', 'support_admin', 'finance_admin')
      .required(),
    permissions: Joi.array().items(Joi.string()).default([]),
  }),
};

export const bootstrapSuperAdminSchema = {
  body: Joi.object({
    fullName: Joi.string().trim().min(2).max(100).required(),
    email: Joi.string().trim().email().lowercase().required(),
    password: passwordRule.required(),
  }),
};

export const idParamSchema = {
  params: Joi.object({
    id: objectId.required(),
  }),
};
