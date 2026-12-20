import crypto from 'crypto';
import net from 'net';
import env from '../config/env.js';
import AIModel from '../models/AIModel.js';
import {
  AI_ENDPOINT_CATALOG,
  DEFAULT_AI_MODELS,
  IMAGE_TOOL_LIST,
  REMOVED_AI_ENDPOINTS,
  REMOVED_IMAGE_TOOLS,
  isAllowedTool,
  isRemovedTool,
  normalizeToolIdentifier,
  normalizeToolName,
} from '../constants/imageTools.js';
import ApiError from '../utils/ApiError.js';
import logger from '../utils/logger.js';

export async function ensureDefaultAIModels() {
  const defaults = Object.values(DEFAULT_AI_MODELS);
  for (const model of defaults) {
    await AIModel.updateOne(
      { modelId: model.id },
      {
        $setOnInsert: {
          modelId: model.id,
          name: model.name,
          tool: model.tool,
          description: model.description || '',
          version: model.version,
          enabled: model.enabled,
          endpointPath: model.endpointPath,
          creditCost: model.creditCost,
          timeoutMs: model.timeoutMs,
          maxResolution: model.maxResolution,
          defaultSettings: model.defaultSettings,
        },
      },
      { upsert: true }
    );
  }

  // Safely disable any legacy models for removed tools without deleting historical records
  await AIModel.updateMany?.(
    {
      $or: [
        { tool: { $in: REMOVED_IMAGE_TOOLS } },
        { endpointPath: { $in: REMOVED_AI_ENDPOINTS } },
      ],
      enabled: true,
    },
    { $set: { enabled: false } }
  );
}

export async function resolveToolNameFromDB(rawTool) {
  if (isRemovedTool(rawTool)) {
    return null;
  }

  const mapped = normalizeToolName(rawTool);
  if (mapped) {
    return mapped;
  }

  const raw = String(rawTool || '').trim().toLowerCase();
  if (!raw) return null;
  const snake = normalizeToolIdentifier(raw);

  const model = await AIModel.findOne({
    $or: [{ tool: raw }, { tool: snake }, { modelId: raw }, { aliases: raw }],
  }).lean();

  if (!model || isRemovedTool(model.tool) || !isAllowedTool(model.tool)) {
    return null;
  }

  return model.tool;
}

export async function getAvailableAIEndpoints(timeoutMs = 2000) {
  const catalogByPath = new Map(
    AI_ENDPOINT_CATALOG.map((entry) => [entry.endpointPath, entry])
  );

  let aiServiceAvailable = false;
  let livePaths = [];
  let serviceMessage = null;

  if (env.aiService.url) {
    try {
      const res = await fetch(`${env.aiService.url}/health`, {
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.ok) {
        const data = await res.json();
        aiServiceAvailable = data?.status === 'ok';
        if (Array.isArray(data?.endpoints)) {
          livePaths = data.endpoints;
        } else if (Array.isArray(data?.tools)) {
          livePaths = data.tools.map((t) => `/api/ai/${t}`);
        }
      }
    } catch (err) {
      serviceMessage = err?.message || 'AI service unreachable';
    }
  }

  const liveSet = new Set(livePaths);
  const allowedPaths = AI_ENDPOINT_CATALOG.map((e) => e.endpointPath);

  const endpoints = allowedPaths.map((endpointPath) => {
    const meta = catalogByPath.get(endpointPath);
    return {
      endpointPath,
      label: meta?.label || endpointPath.replace('/api/ai/', '').replace(/-/g, ' '),
      suggestedTool:
        meta?.suggestedTool ||
        normalizeToolIdentifier(endpointPath.replace('/api/ai/', '')),
      defaultSettings: meta?.defaultSettings || {},
      live: aiServiceAvailable ? liveSet.has(endpointPath) : null,
    };
  });

  return {
    aiServiceAvailable,
    serviceUrl: env.aiService.url || null,
    message: serviceMessage,
    endpoints,
  };
}

export async function assertSupportedAIEndpoint(endpointPath) {
  const normalized = String(endpointPath || '').trim();
  const allowedPaths = new Set(AI_ENDPOINT_CATALOG.map((entry) => entry.endpointPath));
  if (!/^\/api\/ai\/[a-z0-9-]+$/.test(normalized)) {
    throw ApiError.badRequest(
      'Invalid endpointPath. Expected format: /api/ai/<tool-endpoint>'
    );
  }
  if (!allowedPaths.has(normalized)) {
    throw ApiError.badRequest(
      `Unsupported or removed AI endpoint "${normalized}". Allowed endpoints: ${[...allowedPaths].join(', ')}`
    );
  }

  return normalized;
}

export async function getModelForTool(toolName) {
  if (isRemovedTool(toolName) || !IMAGE_TOOL_LIST.includes(toolName)) {
    throw ApiError.badRequest(`AI tool "${toolName}" is not available or has been removed`);
  }

  let model = await AIModel.findOne({ tool: toolName }).lean();
  if (!model) {
    const fallback = DEFAULT_AI_MODELS[toolName];
    if (!fallback) {
      throw ApiError.badRequest(`Unsupported AI tool: ${toolName}`);
    }
    await ensureDefaultAIModels();
    model = await AIModel.findOne({ tool: toolName }).lean();
  }

  if (!model || !model.enabled) {
    throw ApiError.serviceUnavailable(`AI model for tool "${toolName}" is currently disabled`);
  }

  return model;
}

export function buildAIServiceSignature(payloadString, timestamp) {
  if (!env.aiService.secret) {
    return null;
  }
  return crypto
    .createHmac('sha256', env.aiService.secret)
    .update(`${timestamp}.${payloadString}`)
    .digest('hex');
}

export function verifyAIServiceCallbackSignature(rawBody, timestamp, signature) {
  if (!env.aiService.secret || !signature || !timestamp) {
    return false;
  }

  const expected = buildAIServiceSignature(rawBody, timestamp);
  const sigBuf = Buffer.from(String(signature));
  const expBuf = Buffer.from(String(expected));
  if (sigBuf.length !== expBuf.length) {
    return false;
  }
  return crypto.timingSafeEqual(sigBuf, expBuf);
}

export async function checkAIServiceReachable(timeoutMs = 8000) {
  if (!env.aiService.url || !env.aiService.secret) {
    return {
      available: false,
      code: 'AI_SERVICE_NOT_CONFIGURED',
      message: 'AI processing service is not configured on the server',
    };
  }

  let parsed;
  try {
    parsed = new URL(env.aiService.url);
  } catch {
    return {
      available: false,
      code: 'AI_SERVICE_INVALID_URL',
      message: 'Configured AI_SERVICE_URL is invalid',
    };
  }

  const host = parsed.hostname;
  const port = parsed.port
    ? Number(parsed.port)
    : parsed.protocol === 'https:'
      ? 443
      : 80;

  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let settled = false;

    const finish = (result) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(result);
    };

    socket.setTimeout(timeoutMs);
    socket.on('connect', () => finish({ available: true }));
    socket.on('timeout', () =>
      finish({
        available: false,
        code: 'AI_SERVICE_UNAVAILABLE',
        message: `AI processing service at ${env.aiService.url} is unreachable (timed out). Please start the Python AI service.`,
      })
    );
    socket.on('error', (err) =>
      finish({
        available: false,
        code: 'AI_SERVICE_UNAVAILABLE',
        message: `AI processing service at ${env.aiService.url} is unreachable (${err.code || err.message}). Please start the Python AI service.`,
      })
    );
  });
}

export async function assertAIServiceAvailable(timeoutMs = 8000) {
  const status = await checkAIServiceReachable(timeoutMs);
  if (!status.available) {
    throw ApiError.serviceUnavailable(status.message, [
      { field: 'aiService', message: status.message },
    ]);
  }
  return status;
}

async function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function wakeAIServiceIfSleeping(maxWaitMs = 25000) {
  if (!env.aiService.url) return false;
  try {
    const res = await fetch(`${env.aiService.url}/health`, {
      method: 'GET',
      signal: AbortSignal.timeout(maxWaitMs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/**
 * Invokes the external Python AI service.
 * Never fakes or simulates AI output: if the service is unconfigured, unreachable,
 * times out, or returns an error, throws a structured error so the job fails cleanly
 * and reserved credits are refunded.
 * In non-test environments, automatically wakes sleeping hosts via /health and retries
 * transient cold-start/network/502/503/504 errors before failing.
 */
export async function invokePythonAIService({
  job,
  inputImageUrl,
  modelConfig,
}) {
  if (!env.aiService.url || !env.aiService.secret) {
    const err = new Error('AI processing service is not configured');
    err.code = 'AI_SERVICE_NOT_CONFIGURED';
    err.retryable = false;
    throw err;
  }

  const endpoint = `${env.aiService.url}${modelConfig.endpointPath}`;
  const requestBody = JSON.stringify({
    jobId: String(job._id),
    userId: String(job.user),
    toolName: job.toolName,
    modelId: modelConfig.modelId,
    inputImageUrl,
    settings: {
      ...(modelConfig.defaultSettings || {}),
      ...(job.settings || {}),
    },
  });

  const timeoutMs = Math.max(Number(modelConfig.timeoutMs || 0), env.aiService.timeoutMs);
  const safeEndpointPath = modelConfig.endpointPath;
  const maxTransientRetries = env.isTest ? 0 : 2;
  let lastError = null;

  for (let attempt = 0; attempt <= maxTransientRetries; attempt += 1) {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = buildAIServiceSignature(requestBody, timestamp);
    const requestStartMs = Date.now();

    logger.info('Sending request to Python AI service', {
      jobId: String(job._id),
      toolName: job.toolName,
      endpointPath: safeEndpointPath,
      timeoutMs,
      attempt: attempt + 1,
    });

    let response;
    try {
      response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-AI-Timestamp': timestamp,
          'X-AI-Signature': signature,
          'X-Internal-Service': 'repixel-node-api',
        },
        body: requestBody,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (networkErr) {
      const durationMs = Date.now() - requestStartMs;
      const isTimeout = networkErr?.name === 'TimeoutError' || networkErr?.name === 'AbortError';
      const err = new Error(
        isTimeout
          ? `AI processing timed out after ${timeoutMs}ms`
          : `AI service unreachable: ${networkErr.message}`
      );
      err.code = isTimeout ? 'AI_PROCESSING_TIMEOUT' : 'AI_SERVICE_UNAVAILABLE';
      err.retryable = true;
      lastError = err;

      logger.error('Python AI service request failed', {
        jobId: String(job._id),
        toolName: job.toolName,
        endpointPath: safeEndpointPath,
        attempt: attempt + 1,
        durationMs,
        errorType: networkErr?.name || 'NetworkError',
        code: err.code,
        message: err.message,
      });

      if (attempt < maxTransientRetries && !isTimeout) {
        await sleep((attempt + 1) * 2000);
        await wakeAIServiceIfSleeping(25000);
        continue;
      }
      throw err;
    }

    const durationMs = Date.now() - requestStartMs;
    const contentType = String(response.headers?.get?.('content-type') || '').toLowerCase();
    let data = null;
    if (!contentType || contentType.includes('application/json')) {
      try {
        data = await response.json();
      } catch {
        data = null;
      }
    }

    logger.info('Received response from Python AI service', {
      jobId: String(job._id),
      toolName: job.toolName,
      endpointPath: safeEndpointPath,
      attempt: attempt + 1,
      statusCode: response.status,
      durationMs,
      contentType: contentType || 'unknown',
      engine: data?.engine ?? null,
      processingMethod: data?.processingMethod ?? null,
      isAIEnhanced: typeof data?.isAIEnhanced === 'boolean' ? data.isAIEnhanced : null,
      rssBeforeMb: data?.resources?.rssBeforeMb ?? null,
      rssAfterMb: data?.resources?.rssAfterMb ?? null,
    });

    if (!response.ok) {
      const isBadGateway = response.status === 502;
      const isGatewayTimeout = response.status === 504;
      const fallbackMessage = isBadGateway
        ? 'AI service returned HTTP 502 (worker crashed, restarted, or ran out of memory/timeout on host)'
        : isGatewayTimeout
          ? 'AI service returned HTTP 504 (gateway timeout during processing)'
          : `AI service returned HTTP ${response.status}`;

      const err = new Error(data?.message || fallbackMessage);
      err.code =
        data?.code ||
        (isBadGateway
          ? 'AI_SERVICE_BAD_GATEWAY'
          : isGatewayTimeout
            ? 'AI_PROCESSING_TIMEOUT'
            : 'AI_SERVICE_ERROR');
      err.upstreamStatus = response.status;
      err.retryable =
        typeof data?.retryable === 'boolean'
          ? data.retryable
          : response.status >= 500 || response.status === 429;
      lastError = err;

      logger.error('Python AI service returned error response', {
        jobId: String(job._id),
        toolName: job.toolName,
        endpointPath: safeEndpointPath,
        attempt: attempt + 1,
        statusCode: response.status,
        durationMs,
        code: err.code,
        retryable: err.retryable,
        message: err.message,
      });

      const isTransientStatus =
        err.retryable && (response.status === 502 || response.status === 503 || response.status === 504);
      if (attempt < maxTransientRetries && isTransientStatus) {
        await sleep((attempt + 1) * 2500);
        await wakeAIServiceIfSleeping(25000);
        continue;
      }
      throw err;
    }

    if (!data || (!data.outputBase64 && !data.outputUrl)) {
      const err = new Error('AI service returned an invalid response without output image');
      err.code = 'AI_INVALID_RESPONSE';
      err.retryable = false;
      throw err;
    }

    return data;
  }

  throw lastError;
}
