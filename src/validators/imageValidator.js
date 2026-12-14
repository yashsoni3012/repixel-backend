import Joi from 'joi';

const objectId = Joi.number().integer().positive();
const toolIdentifier = Joi.string()
  .trim()
  .lowercase()
  .pattern(/^[a-z0-9_-]{2,64}$/);
const settingsValue = Joi.alternatives().try(
  Joi.string().max(100),
  Joi.number(),
  Joi.boolean(),
  Joi.valid(null)
);

export const imageIdParamSchema = {
  params: Joi.object({
    id: objectId.required(),
  }),
};

export const toolParamSchema = {
  params: Joi.object({
    tool: toolIdentifier.required(),
  }),
};

export const createProcessingJobSchema = {
  body: Joi.object({
    imageId: objectId.required(),
    toolName: toolIdentifier.required(),
    settings: Joi.object()
      .pattern(Joi.string().max(60), settingsValue)
      .max(25)
      .default({}),
  }),
};

export const jobIdParamSchema = {
  params: Joi.object({
    id: objectId.required(),
  }),
};

export const listImagesQuerySchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1),
    limit: Joi.number().integer().min(1).max(100),
    kind: Joi.string().valid('original', 'processed'),
    status: Joi.string().valid('active', 'flagged', 'removed'),
    sortBy: Joi.string().valid('createdAt', 'updatedAt'),
    sortOrder: Joi.string().valid('asc', 'desc'),
  }),
};

export const listJobsQuerySchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1),
    limit: Joi.number().integer().min(1).max(100),
    status: Joi.string().valid('queued', 'processing', 'completed', 'failed', 'cancelled'),
    toolName: toolIdentifier,
    sortBy: Joi.string().valid('createdAt', 'updatedAt', 'status'),
    sortOrder: Joi.string().valid('asc', 'desc'),
  }),
};
