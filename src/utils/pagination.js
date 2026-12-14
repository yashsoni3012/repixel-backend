export const DEFAULT_PAGE_SIZE = 20;

export function parsePagination(query = {}, options = {}) {
  const defaultLimit = options.defaultLimit || DEFAULT_PAGE_SIZE;
  const maxLimit = options.maxLimit || 100;
  const defaultSortBy = options.defaultSortBy || 'createdAt';
  const allowedSortFields = options.allowedSortFields || [
    'createdAt',
    'updatedAt',
    'status',
    'amount',
    'credits',
    'price',
    'sortOrder',
    '_id',
  ];

  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const requestedLimit = parseInt(query.limit, 10) || defaultLimit;
  const limit = Math.min(Math.max(1, requestedLimit), maxLimit);
  const skip = (page - 1) * limit;

  const sortBy = allowedSortFields.includes(query.sortBy) ? query.sortBy : defaultSortBy;
  const sortOrder = query.sortOrder === 'asc' ? 1 : -1;
  const sort = { [sortBy]: sortOrder, _id: sortOrder };

  return { page, limit, skip, sort };
}

export function buildPaginationMeta(total, page, limit) {
  const totalPages = Math.max(1, Math.ceil(total / limit));
  return {
    total,
    page,
    limit,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

export function withSequentialIds(items = [], page = 1, limit = DEFAULT_PAGE_SIZE) {
  const startIndex = (Math.max(1, page) - 1) * Math.max(1, limit);
  return items.map((item, idx) => {
    const obj = typeof item?.toJSON === 'function' ? item.toJSON() : { ...item };
    const numericId =
      typeof obj._id === 'number'
        ? obj._id
        : typeof obj.id === 'number'
          ? obj.id
          : startIndex + idx + 1;

    const clean = { id: numericId, ...obj };
    delete clean._id;
    return clean;
  });
}

export function buildPaginatedResult(items = [], total = 0, page = 1, limit = DEFAULT_PAGE_SIZE) {
  return {
    items: withSequentialIds(items, page, limit),
    pagination: buildPaginationMeta(total, page, limit),
  };
}
