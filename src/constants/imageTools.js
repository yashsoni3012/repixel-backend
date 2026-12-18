export const IMAGE_TOOLS = Object.freeze({
  IMAGE_UPSCALING: 'image_upscaling',
  COLOR_ENHANCEMENT: 'color_enhancement',
  OLD_PHOTO_RESTORATION: 'old_photo_restoration',
});

export const IMAGE_TOOL_LIST = Object.freeze(Object.values(IMAGE_TOOLS));

export const REMOVED_IMAGE_TOOLS = Object.freeze([
  'image_enhancement',
  'face_restoration',
  'background_removal',
]);

export const REMOVED_TOOL_SLUGS = Object.freeze([
  'enhance',
  'enhancement',
  'image-enhance',
  'image-enhancement',
  'image_enhancement',
  'face',
  'face-restore',
  'restore-face',
  'face-restoration',
  'face_restoration',
  'remove-bg',
  'bg-remove',
  'bg-removal',
  'remove-background',
  'background-removal',
  'background_removal',
  'background-remover',
]);

export const REMOVED_AI_ENDPOINTS = Object.freeze([
  '/api/ai/enhance',
  '/api/ai/restore-face',
  '/api/ai/remove-background',
  '/api/ai/denoise',
  '/api/ai/sharpen',
  '/api/ai/hdr',
  '/api/ai/colorize',
  '/api/ai/blur-background',
]);

export const REMOVED_MODEL_IDS = Object.freeze([
  'repixel-enhance-v2',
  'repixel-face-gfpgan',
  'repixel-bg-rmbg2',
]);

export const TOOL_SLUG_MAP = Object.freeze({
  upscale: IMAGE_TOOLS.IMAGE_UPSCALING,
  upscaling: IMAGE_TOOLS.IMAGE_UPSCALING,
  'image-upscale': IMAGE_TOOLS.IMAGE_UPSCALING,
  'image-upscaling': IMAGE_TOOLS.IMAGE_UPSCALING,
  image_upscaling: IMAGE_TOOLS.IMAGE_UPSCALING,

  color: IMAGE_TOOLS.COLOR_ENHANCEMENT,
  'color-enhance': IMAGE_TOOLS.COLOR_ENHANCEMENT,
  'color-enhancement': IMAGE_TOOLS.COLOR_ENHANCEMENT,
  color_enhancement: IMAGE_TOOLS.COLOR_ENHANCEMENT,

  restore: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  restoration: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'restore-photo': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'old-photo': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'old-photo-restoration': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  old_photo_restoration: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
});

export function normalizeToolName(rawTool) {
  if (!rawTool) return null;
  const key = String(rawTool).trim().toLowerCase();
  return TOOL_SLUG_MAP[key] || null;
}

export function isRemovedTool(rawTool) {
  if (!rawTool) return false;
  const key = String(rawTool).trim().toLowerCase();
  const snake = normalizeToolIdentifier(key);
  return (
    REMOVED_IMAGE_TOOLS.includes(key) ||
    REMOVED_IMAGE_TOOLS.includes(snake) ||
    REMOVED_TOOL_SLUGS.includes(key) ||
    REMOVED_MODEL_IDS.includes(key)
  );
}

export function isAllowedTool(rawTool) {
  if (!rawTool) return false;
  return IMAGE_TOOL_LIST.includes(String(rawTool).trim().toLowerCase());
}

export const DEFAULT_AI_MODELS = Object.freeze({
  [IMAGE_TOOLS.IMAGE_UPSCALING]: {
    id: 'repixel-upscale-realesrgan',
    name: 'Image Upscaler',
    tool: IMAGE_TOOLS.IMAGE_UPSCALING,
    description:
      'Upscale low-resolution images to 2x or 4x resolution with sharper details and natural-looking clarity.',
    version: '1.4.0',
    enabled: true,
    endpointPath: '/api/ai/upscale',
    defaultSettings: { scale: 2 },
    supportedScales: [2, 4],
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 2,
    timeoutMs: 180000,
  },
  [IMAGE_TOOLS.COLOR_ENHANCEMENT]: {
    id: 'repixel-color-enhance-v1',
    name: 'Color Enhancement',
    tool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
    description:
      'Enhance dull photos with balanced colors, improved lighting, natural contrast, and vibrant yet realistic tones.',
    version: '1.1.0',
    enabled: true,
    endpointPath: '/api/ai/color-enhance',
    defaultSettings: { mode: 'auto', strength: 100 },
    supportedModes: ['natural', 'vibrant', 'auto'],
    maxResolution: { width: 6000, height: 6000 },
    creditCost: 2,
    timeoutMs: 90000,
  },
  [IMAGE_TOOLS.OLD_PHOTO_RESTORATION]: {
    id: 'repixel-restore-scratch-v1',
    name: 'Old Photo Restoration',
    tool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
    description:
      'Restore damaged vintage photos by repairing scratches, removing dust and creases, and reducing fading.',
    version: '1.2.0',
    enabled: true,
    endpointPath: '/api/ai/restore-photo',
    defaultSettings: { scratchRemoval: true, strength: 75, colorize: false },
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 3,
    timeoutMs: 120000,
  },
});

export const AI_ENDPOINT_CATALOG = Object.freeze([
  {
    endpointPath: '/api/ai/upscale',
    label: 'Image Upscaler',
    suggestedTool: IMAGE_TOOLS.IMAGE_UPSCALING,
    defaultSettings: { scale: 2, preserveGrain: false },
  },
  {
    endpointPath: '/api/ai/color-enhance',
    label: 'Color Enhancement',
    suggestedTool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
    defaultSettings: { mode: 'auto', strength: 100 },
  },
  {
    endpointPath: '/api/ai/restore-photo',
    label: 'Old Photo Restoration',
    suggestedTool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
    defaultSettings: { scratchRemoval: true, strength: 75, colorize: false },
  },
]);

export function normalizeToolIdentifier(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

export function normalizeModelSlug(raw) {
  return String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function inferToolBlueprintFromName(rawName) {
  const lower = String(rawName || '').trim().toLowerCase();

  if (/restor|old|scratch|repair|damage|vintage|crease|dust|fad/.test(lower)) {
    return {
      tool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
      modelId: DEFAULT_AI_MODELS[IMAGE_TOOLS.OLD_PHOTO_RESTORATION].id,
      endpointPath: '/api/ai/restore-photo',
      version: '1.2.0',
      timeoutMs: 120000,
      maxResolution: { width: 4096, height: 4096 },
      defaultSettings: { ...DEFAULT_AI_MODELS[IMAGE_TOOLS.OLD_PHOTO_RESTORATION].defaultSettings },
    };
  }

  if (/color|tone|vibran|contrast|light|hdr|balance/.test(lower)) {
    return {
      tool: IMAGE_TOOLS.COLOR_ENHANCEMENT,
      modelId: DEFAULT_AI_MODELS[IMAGE_TOOLS.COLOR_ENHANCEMENT].id,
      endpointPath: '/api/ai/color-enhance',
      version: '1.0.0',
      timeoutMs: 90000,
      maxResolution: { width: 4096, height: 4096 },
      defaultSettings: { ...DEFAULT_AI_MODELS[IMAGE_TOOLS.COLOR_ENHANCEMENT].defaultSettings },
    };
  }

  return {
    tool: IMAGE_TOOLS.IMAGE_UPSCALING,
    modelId: DEFAULT_AI_MODELS[IMAGE_TOOLS.IMAGE_UPSCALING].id,
    endpointPath: '/api/ai/upscale',
    version: '1.4.0',
    timeoutMs: 180000,
    maxResolution: { width: 4096, height: 4096 },
    defaultSettings: { ...DEFAULT_AI_MODELS[IMAGE_TOOLS.IMAGE_UPSCALING].defaultSettings },
  };
}
