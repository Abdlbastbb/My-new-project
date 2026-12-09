import { redactSensitiveData } from '../../src/lib/sentinelEngine.ts';

export const OPENAI_MODELS_ENDPOINT = 'https://api.openai.com/v1/models';
const DEFAULT_TIMEOUT_MS = 8_000;

export type OpenAIConnectivityStatus =
  | 'configured_and_reachable'
  | 'missing_configuration'
  | 'authentication_failure'
  | 'insufficient_quota'
  | 'permission_denied'
  | 'rate_limited'
  | 'upstream_error'
  | 'network_error';

export interface OpenAIKeyConfigurationSummary {
  configured: boolean;
  reason: 'ok' | 'missing' | 'placeholder';
}

export interface OpenAIConnectivityResult {
  status: OpenAIConnectivityStatus;
  configured: boolean;
  reachable: boolean;
  httpStatus: number;
  modelCount?: number;
  errorCode?: string;
  message: string;
  checkedAtMs: number;
}

function normalizeEnvSecret(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  let trimmed = raw.trim();
  if (
    trimmed.length >= 2 &&
    ((trimmed.startsWith('"') && trimmed.endsWith('"')) ||
      (trimmed.startsWith("'") && trimmed.endsWith("'")))
  ) {
    trimmed = trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isPlaceholderSecret(value: string): boolean {
  if (!value) return false;
  if (/^MY_[A-Z0-9_]+$/i.test(value)) return true;
  if (/^<[^>]+>$/.test(value)) return true;
  if (/^(?:changeme|placeholder|replace_me|your[_-]openai[_-]api[_-]key.*)$/i.test(value)) {
    return true;
  }
  if (/^sk-(?:your|placeholder|example|replace)[a-z0-9_-]*$/i.test(value)) {
    return true;
  }
  return false;
}

function resolveOpenAIApiKeyInternal(
  env: Record<string, string | undefined> = process.env
): { ok: true; apiKey: string } | { ok: false; reason: 'missing' | 'placeholder' } {
  const normalized = normalizeEnvSecret(env.OPENAI_API_KEY);
  if (!normalized) {
    return { ok: false, reason: 'missing' };
  }
  if (isPlaceholderSecret(normalized) || /\s/.test(normalized)) {
    return { ok: false, reason: 'placeholder' };
  }
  return { ok: true, apiKey: normalized };
}

export function getOpenAIKeyConfigurationStatus(
  env: Record<string, string | undefined> = process.env
): OpenAIKeyConfigurationSummary {
  const resolved = resolveOpenAIApiKeyInternal(env);
  if (!resolved.ok) {
    return { configured: false, reason: resolved.reason };
  }
  return { configured: true, reason: 'ok' };
}

export function scrubOpenAISecret(input: string, rawKey?: string): string {
  let sanitized = redactSensitiveData(input);
  const candidates = [rawKey, normalizeEnvSecret(process.env.OPENAI_API_KEY)];
  for (const candidate of candidates) {
    if (candidate && candidate.length >= 6) {
      sanitized = sanitized.split(candidate).join('[REDACTED_OPENAI_API_KEY]');
    }
  }
  return sanitized;
}

export async function verifyOpenAIConnectivity(options?: {
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<OpenAIConnectivityResult> {
  const checkedAtMs = Date.now();
  const resolved = resolveOpenAIApiKeyInternal(options?.env ?? process.env);

  if (!resolved.ok) {
    return {
      status: 'missing_configuration',
      configured: false,
      reachable: false,
      httpStatus: 503,
      errorCode: resolved.reason === 'placeholder' ? 'INVALID_OPENAI_PLACEHOLDER' : 'MISSING_OPENAI_API_KEY',
      message:
        resolved.reason === 'placeholder'
          ? 'OPENAI_API_KEY contains a placeholder or malformed value.'
          : 'OPENAI_API_KEY is not configured in the server runtime environment.',
      checkedAtMs,
    };
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const timeoutMs =
    typeof options?.timeoutMs === 'number' && options.timeoutMs > 0
      ? Math.min(options.timeoutMs, 15_000)
      : DEFAULT_TIMEOUT_MS;

  try {
    const response = await fetchFn(OPENAI_MODELS_ENDPOINT, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${resolved.apiKey}`,
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });

    const rawText = await response.text();
    type OpenAIModelsApiPayload = {
      data?: unknown[];
      error?: { message?: unknown; type?: unknown; code?: unknown };
    };
    let parsed: OpenAIModelsApiPayload | null = null;
    try {
      parsed = rawText ? (JSON.parse(rawText) as OpenAIModelsApiPayload) : null;
    } catch {
      parsed = null;
    }

    if (response.ok) {
      if (!parsed || !Array.isArray(parsed.data)) {
        return {
          status: 'upstream_error',
          configured: true,
          reachable: false,
          httpStatus: 502,
          errorCode: 'INVALID_UPSTREAM_RESPONSE',
          message: 'OpenAI API returned HTTP 200 without a valid models list payload.',
          checkedAtMs,
        };
      }
      return {
        status: 'configured_and_reachable',
        configured: true,
        reachable: true,
        httpStatus: 200,
        modelCount: parsed.data.length,
        message: 'OpenAI API is configured and reachable.',
        checkedAtMs,
      };
    }

    const apiErr = parsed?.error;
    const rawCode = typeof apiErr?.code === 'string' ? apiErr.code.trim() : '';
    const rawType = typeof apiErr?.type === 'string' ? apiErr.type.trim() : '';
    const rawMsg =
      typeof apiErr?.message === 'string' && apiErr.message.trim()
        ? apiErr.message.trim()
        : `OpenAI API returned HTTP ${response.status}.`;
    const safeMsg = scrubOpenAISecret(rawMsg, resolved.apiKey).slice(0, 280);
    const safeCode = scrubOpenAISecret(rawCode || rawType || `HTTP_${response.status}`, resolved.apiKey).slice(
      0,
      80
    );

    if (response.status === 401) {
      return {
        status: 'authentication_failure',
        configured: true,
        reachable: false,
        httpStatus: 401,
        errorCode: safeCode || 'authentication_failure',
        message: safeMsg,
        checkedAtMs,
      };
    }

    if (response.status === 403) {
      return {
        status: 'permission_denied',
        configured: true,
        reachable: false,
        httpStatus: 403,
        errorCode: safeCode || 'permission_denied',
        message: safeMsg,
        checkedAtMs,
      };
    }

    if (response.status === 429) {
      const quotaExceeded =
        rawCode === 'insufficient_quota' ||
        rawType === 'insufficient_quota' ||
        /exceeded your current quota|insufficient quota/i.test(rawMsg);
      return {
        status: quotaExceeded ? 'insufficient_quota' : 'rate_limited',
        configured: true,
        reachable: false,
        httpStatus: 429,
        errorCode: safeCode || (quotaExceeded ? 'insufficient_quota' : 'rate_limited'),
        message: safeMsg,
        checkedAtMs,
      };
    }

    return {
      status: 'upstream_error',
      configured: true,
      reachable: false,
      httpStatus: response.status >= 400 ? response.status : 502,
      errorCode: safeCode,
      message: safeMsg,
      checkedAtMs,
    };
  } catch (err) {
    const rawError = err instanceof Error ? err.message : 'Network error reaching OpenAI API.';
    return {
      status: 'network_error',
      configured: true,
      reachable: false,
      httpStatus: 502,
      errorCode: 'OPENAI_NETWORK_ERROR',
      message: scrubOpenAISecret(rawError, resolved.apiKey).slice(0, 280),
      checkedAtMs,
    };
  }
}
