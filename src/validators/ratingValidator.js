import Joi from 'joi';

const positiveIntId = Joi.number().integer().positive().required().messages({
  'number.base': 'Invalid ID format',
  'number.integer': 'Invalid ID format',
  'number.positive': 'Invalid ID format',
});

export const ratingIdParamSchema = {
  params: Joi.object({
    id: positiveIntId,
  }),
};

export const createRatingSchema = {
  body: Joi.object({
    stars: Joi.number().integer().min(1).max(5).required().messages({
      'any.required': 'Please select a star rating between 1 and 5',
      'number.base': 'Star rating must be a number between 1 and 5',
      'number.integer': 'Star rating must be a whole number between 1 and 5',
      'number.min': 'Star rating must be at least 1',
      'number.max': 'Star rating cannot exceed 5',
    }),
    note: Joi.string().trim().max(2000).allow('').optional().messages({
      'string.max': 'Review note cannot exceed 2000 characters',
    }),
  }),
};

export const updateRatingSchema = {
  params: Joi.object({
    id: positiveIntId,
  }),
  body: Joi.object({
    stars: Joi.number().integer().min(1).max(5).optional().messages({
      'number.base': 'Star rating must be a number between 1 and 5',
      'number.integer': 'Star rating must be a whole number between 1 and 5',
      'number.min': 'Star rating must be at least 1',
      'number.max': 'Star rating cannot exceed 5',
    }),
    note: Joi.string().trim().max(2000).allow('').optional().messages({
      'string.max': 'Review note cannot exceed 2000 characters',
    }),
  })
    .min(1)
    .messages({
      'object.min': 'Provide at least stars or note to update the review',
    }),
};

export const listRatingsQuerySchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(10),
    stars: Joi.number().integer().min(1).max(5).optional(),
    userId: Joi.number().integer().positive().optional(),
    search: Joi.string().trim().max(120).allow('').optional(),
    sortBy: Joi.string().valid('createdAt', 'updatedAt', 'stars', '_id').default('createdAt'),
    sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
  }),
};

export const listRatingUsersQuerySchema = {
  query: Joi.object({
    page: Joi.number().integer().min(1).default(1),
    limit: Joi.number().integer().min(1).max(100).default(10),
    search: Joi.string().trim().max(120).allow('').optional(),
    sortBy: Joi.string()
      .valid('latestReviewAt', 'reviewCount', 'averageStars')
      .default('latestReviewAt'),
    sortOrder: Joi.string().valid('asc', 'desc').default('desc'),
  }),
};
