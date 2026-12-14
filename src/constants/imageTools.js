export const IMAGE_TOOLS = Object.freeze({
  IMAGE_ENHANCEMENT: 'image_enhancement',
  IMAGE_UPSCALING: 'image_upscaling',
  OLD_PHOTO_RESTORATION: 'old_photo_restoration',
  FACE_RESTORATION: 'face_restoration',
  BACKGROUND_REMOVAL: 'background_removal',
});

export const IMAGE_TOOL_LIST = Object.freeze(Object.values(IMAGE_TOOLS));

export const TOOL_SLUG_MAP = Object.freeze({
  enhance: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
  enhancement: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
  'image-enhance': IMAGE_TOOLS.IMAGE_ENHANCEMENT,
  'image-enhancement': IMAGE_TOOLS.IMAGE_ENHANCEMENT,
  image_enhancement: IMAGE_TOOLS.IMAGE_ENHANCEMENT,

  upscale: IMAGE_TOOLS.IMAGE_UPSCALING,
  upscaling: IMAGE_TOOLS.IMAGE_UPSCALING,
  'image-upscale': IMAGE_TOOLS.IMAGE_UPSCALING,
  'image-upscaling': IMAGE_TOOLS.IMAGE_UPSCALING,
  image_upscaling: IMAGE_TOOLS.IMAGE_UPSCALING,

  restore: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  restoration: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'restore-photo': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'old-photo': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  'old-photo-restoration': IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
  old_photo_restoration: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,

  face: IMAGE_TOOLS.FACE_RESTORATION,
  'face-restore': IMAGE_TOOLS.FACE_RESTORATION,
  'restore-face': IMAGE_TOOLS.FACE_RESTORATION,
  'face-restoration': IMAGE_TOOLS.FACE_RESTORATION,
  face_restoration: IMAGE_TOOLS.FACE_RESTORATION,

  'remove-bg': IMAGE_TOOLS.BACKGROUND_REMOVAL,
  'bg-remove': IMAGE_TOOLS.BACKGROUND_REMOVAL,
  'bg-removal': IMAGE_TOOLS.BACKGROUND_REMOVAL,
  'remove-background': IMAGE_TOOLS.BACKGROUND_REMOVAL,
  'background-removal': IMAGE_TOOLS.BACKGROUND_REMOVAL,
  background_removal: IMAGE_TOOLS.BACKGROUND_REMOVAL,
});

export function normalizeToolName(rawTool) {
  if (!rawTool) return null;
  const key = String(rawTool).trim().toLowerCase();
  return TOOL_SLUG_MAP[key] || null;
}

export const DEFAULT_AI_MODELS = Object.freeze({
  [IMAGE_TOOLS.IMAGE_ENHANCEMENT]: {
    id: 'repixel-enhance-v2',
    name: 'RePixel Enhance v2',
    tool: IMAGE_TOOLS.IMAGE_ENHANCEMENT,
    version: '2.0.0',
    enabled: true,
    endpointPath: '/api/ai/enhance',
    defaultSettings: { denoiseStrength: 0.4, colorCorrection: true, sharpen: 0.5 },
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 1,
    timeoutMs: 90000,
  },
  [IMAGE_TOOLS.IMAGE_UPSCALING]: {
    id: 'repixel-upscale-realesrgan',
    name: 'Real-ESRGAN Upscaler',
    tool: IMAGE_TOOLS.IMAGE_UPSCALING,
    version: '1.4.0',
    enabled: true,
    endpointPath: '/api/ai/upscale',
    defaultSettings: { scale: 2, faceEnhance: false },
    supportedScales: [2, 4],
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 2,
    timeoutMs: 120000,
  },
  [IMAGE_TOOLS.OLD_PHOTO_RESTORATION]: {
    id: 'repixel-restore-scratch-v1',
    name: 'Old Photo Restorer v1',
    tool: IMAGE_TOOLS.OLD_PHOTO_RESTORATION,
    version: '1.2.0',
    enabled: true,
    endpointPath: '/api/ai/restore-photo',
    defaultSettings: { scratchRemoval: true, colorize: false },
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 3,
    timeoutMs: 120000,
  },
  [IMAGE_TOOLS.FACE_RESTORATION]: {
    id: 'repixel-face-gfpgan',
    name: 'GFPGAN Face Restoration',
    tool: IMAGE_TOOLS.FACE_RESTORATION,
    version: '1.4.0',
    enabled: true,
    endpointPath: '/api/ai/restore-face',
    defaultSettings: { fidelityWeight: 0.7, upscaleBackground: true },
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 2,
    timeoutMs: 90000,
  },
  [IMAGE_TOOLS.BACKGROUND_REMOVAL]: {
    id: 'repixel-bg-rmbg2',
    name: 'RMBG Background Remover',
    tool: IMAGE_TOOLS.BACKGROUND_REMOVAL,
    version: '2.0.0',
    enabled: true,
    endpointPath: '/api/ai/remove-background',
    defaultSettings: { outputFormat: 'png', alphaMatting: true },
    maxResolution: { width: 4096, height: 4096 },
    creditCost: 1,
    timeoutMs: 60000,
  },
});

export const AI_ENDPOINT_CATALOG = Object.freeze([
  {
    endpointPath: '/api/ai/enhance',
    label: 'Image Enhancement',
    suggestedTool: 'image_enhancement',
    defaultSettings: { denoiseStrength: 0.4, colorCorrection: true, sharpen: 0.5 },
  },
  {
    endpointPath: '/api/ai/upscale',
    label: 'Super-Resolution Upscaler',
    suggestedTool: 'image_upscaling',
    defaultSettings: { scale: 2, faceEnhance: false },
  },
  {
    endpointPath: '/api/ai/restore-photo',
    label: 'Old Photo Restoration',
    suggestedTool: 'old_photo_restoration',
    defaultSettings: { scratchRemoval: true, colorize: false },
  },
  {
    endpointPath: '/api/ai/restore-face',
    label: 'Face Restoration',
    suggestedTool: 'face_restoration',
    defaultSettings: { fidelityWeight: 0.7, upscaleBackground: true },
  },
  {
    endpointPath: '/api/ai/remove-background',
    label: 'Background Removal',
    suggestedTool: 'background_removal',
    defaultSettings: { outputFormat: 'png', alphaMatting: true },
  },
  {
    endpointPath: '/api/ai/denoise',
    label: 'AI Noise Reduction',
    suggestedTool: 'noise_reduction',
    defaultSettings: { denoiseStrength: 0.6 },
  },
  {
    endpointPath: '/api/ai/sharpen',
    label: 'AI Detail Sharpening',
    suggestedTool: 'detail_sharpening',
    defaultSettings: { sharpen: 0.85, radius: 1.1 },
  },
  {
    endpointPath: '/api/ai/hdr',
    label: 'HDR Tone & Color Boost',
    suggestedTool: 'hdr_enhancement',
    defaultSettings: { hdrStrength: 0.75 },
  },
  {
    endpointPath: '/api/ai/colorize',
    label: 'AI Film Colorizer',
    suggestedTool: 'film_colorize',
    defaultSettings: { warmth: 0.55 },
  },
  {
    endpointPath: '/api/ai/blur-background',
    label: 'Portrait Bokeh / Background Blur',
    suggestedTool: 'background_blur',
    defaultSettings: { blurStrength: 25 },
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
  const slug = normalizeModelSlug(rawName) || 'custom-tool';
  let tool = normalizeToolIdentifier(rawName) || 'custom_tool';
  if (/^[0-9]/.test(tool)) {
    tool = `tool_${tool}`;
  }

  let defaultSettings = { denoiseStrength: 0.35, colorCorrection: true, sharpen: 0.5 };
  let timeoutMs = 90000;

  if (/upscal|4x|2x|super|resolu|zoom|enlarg/.test(lower)) {
    defaultSettings = { scale: /4x/.test(lower) ? 4 : 2, faceEnhance: /face|portrait/.test(lower) };
    timeoutMs = 120000;
  } else if (/blur|bokeh|depth|dof/.test(lower)) {
    defaultSettings = { blurStrength: 25 };
    timeoutMs = 90000;
  } else if (/remove|bg|background|cutout|transparent|eraser|isolat/.test(lower)) {
    defaultSettings = { outputFormat: 'png', alphaMatting: true };
    timeoutMs = 60000;
  } else if (/face|portrait|skin|selfie|beauty|retouch/.test(lower)) {
    defaultSettings = { fidelityWeight: 0.75, upscaleBackground: true };
    timeoutMs = 90000;
  } else if (/restor|old|scratch|repair|damage|vintage/.test(lower)) {
    defaultSettings = { scratchRemoval: true, colorize: /color/.test(lower) };
    timeoutMs = 120000;
  } else if (/color|warm|film|tint|sepia/.test(lower)) {
    defaultSettings = { warmth: 0.6 };
  } else if (/denois|noise|grain|clean|smooth/.test(lower)) {
    defaultSettings = { denoiseStrength: 0.6 };
  } else if (/sharp|crisp|detail|clarity|focus/.test(lower)) {
    defaultSettings = { sharpen: 0.85, radius: 1.1 };
  } else if (/hdr|contrast|light|bright|glow|exposure|vibran/.test(lower)) {
    defaultSettings = { hdrStrength: 0.75 };
  }

  return {
    tool,
    modelId: `repixel-${slug}`,
    endpointPath: `/api/ai/${slug}`,
    version: '1.0.0',
    timeoutMs,
    maxResolution: { width: 4096, height: 4096 },
    defaultSettings,
  };
}
