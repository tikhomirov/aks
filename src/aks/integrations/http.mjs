import { redact } from '../util.mjs';

const RETRYABLE_STATUS = new Set([408, 425, 429, 500, 502, 503, 504]);
const SENSITIVE_RESPONSE_HEADERS = new Set(['authorization', 'proxy-authorization', 'cookie', 'set-cookie']);
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_RETRIES = 3;
const DEFAULT_BUDGET_MS = 60000;
const BASE_BACKOFF_MS = 500;
const MAX_BACKOFF_MS = 8000;

const defaultSleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

export class HttpError extends Error {
  constructor(message, {
    status = null,
    method = null,
    url = null,
    attempts = 0,
    retryable = false,
    code = null,
    retryAfterMs = null,
  } = {}) {
    super(redact(message));
    this.name = 'HttpError';
    this.status = status;
    this.method = method;
    this.url = url == null ? null : redact(url);
    this.attempts = attempts;
    this.retryable = retryable;
    if (code) this.code = code;
    const delay = retryAfterMs === null || retryAfterMs === undefined ? NaN : Number(retryAfterMs);
    if (Number.isFinite(delay) && delay >= 0) this.retryAfterMs = Math.round(delay);
  }
}

function joinUrl(baseUrl, path) {
  const target = String(path ?? '');
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(target)) return target;
  const base = String(baseUrl ?? '').replace(/\/+$/, '');
  if (!base) return target;
  return `${base}/${target.replace(/^\/+/, '')}`;
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((key) => key.toLowerCase() === name);
}

function serializeBody(body, headers) {
  if (body === undefined || body === null) return undefined;
  if (typeof body === 'string' || body instanceof Uint8Array || body instanceof ArrayBuffer) return body;
  if (!hasHeader(headers, 'content-type')) headers['content-type'] = 'application/json';
  return JSON.stringify(body);
}

function headerValue(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const entry = Object.entries(headers).find(([key]) => key.toLowerCase() === name);
  return entry ? entry[1] : null;
}

function retryAfterMs(headers, at) {
  const raw = headerValue(headers, 'retry-after');
  if (raw == null || raw === '') return null;
  const text = String(raw).trim();
  if (/^\d+(?:\.\d+)?$/.test(text)) return Math.max(0, Math.round(Number(text) * 1000));
  const date = Date.parse(text);
  return Number.isNaN(date) ? null : Math.max(0, date - at);
}

function backoffMs(attempt, random) {
  const exponential = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * 2 ** (attempt - 1));
  const jitter = 0.5 + random();
  return Math.max(0, Math.round(exponential * jitter));
}

function sanitizeHeaders(headers) {
  if (!headers) return {};
  const entries = typeof headers.entries === 'function' ? [...headers.entries()] : Object.entries(headers);
  return Object.fromEntries(entries
    .filter(([key]) => !SENSITIVE_RESPONSE_HEADERS.has(String(key).toLowerCase()))
    .map(([key, value]) => [String(key).toLowerCase(), String(value)]));
}

async function readBody(response) {
  const text = typeof response.text === 'function' ? await response.text() : '';
  if (!text) return { text: '', data: null };
  const contentType = headerValue(response.headers, 'content-type') ?? '';
  if (/json/i.test(contentType)) {
    try {
      return { text, data: JSON.parse(text) };
    } catch {
      return { text, data: text };
    }
  }
  return { text, data: text };
}

async function discard(response) {
  try {
    await response.body?.cancel?.();
  } catch {
    // The body is intentionally dropped: it may contain secrets.
  }
}

function budgetError({ method, url, budgetMs, attempts }) {
  return new HttpError(`${method} ${url} failed: budget of ${budgetMs}ms exhausted after ${attempts} attempt(s)`, {
    method,
    url,
    attempts,
    retryable: false,
    code: 'BUDGET_EXHAUSTED',
  });
}

function requestFailure(cause, { method, url, signal, timeoutMs }) {
  if (signal?.aborted && signal.reason?.name === 'TimeoutError') {
    return new HttpError(`${method} ${url} timed out after ${timeoutMs}ms`, {
      method,
      url,
      code: 'ETIMEDOUT',
      retryable: true,
    });
  }
  if (signal?.aborted) {
    return new HttpError(`${method} ${url} aborted`, { method, url, code: 'ABORTED', retryable: false });
  }
  const code = cause?.cause?.code ?? cause?.code ?? null;
  return new HttpError(`${method} ${url} failed: network error${code ? ` (${code})` : ''}`, {
    method,
    url,
    code,
    retryable: true,
  });
}

export function createHttpClient({
  fetchImpl = globalThis.fetch,
  baseUrl = '',
  headers = {},
  timeoutMs = DEFAULT_TIMEOUT_MS,
  retries = DEFAULT_RETRIES,
  budgetMs = DEFAULT_BUDGET_MS,
  now = Date.now,
  sleep = defaultSleep,
  random = Math.random,
} = {}) {
  if (typeof fetchImpl !== 'function') throw new TypeError('fetchImpl must be a function');
  if (!(Number(timeoutMs) > 0)) throw new TypeError('timeoutMs must be positive');
  if (!(Number(budgetMs) > 0)) throw new TypeError('budgetMs must be positive');
  if (!(Number(retries) >= 0)) throw new TypeError('retries must be zero or positive');

  async function pause(delayMs, context) {
    const remaining = context.budgetMs - (context.now() - context.startedAt);
    if (delayMs >= remaining) {
      throw budgetError({
        method: context.method,
        url: context.url,
        budgetMs: context.budgetMs,
        attempts: context.attempt,
      });
    }
    await context.sleep(delayMs);
  }

  async function request(method, path, options = {}) {
    const httpMethod = String(method ?? 'GET').toUpperCase();
    const url = joinUrl(options.baseUrl ?? baseUrl, path);
    const startedAt = now();
    const maxAttempts = Math.max(1, Math.floor(Number(options.retries ?? retries)) + 1);
    const requestHeaders = { accept: 'application/json', ...headers, ...(options.headers ?? {}) };
    const body = serializeBody(options.body, requestHeaders);
    let attempt = 0;
    let lastError = null;

    while (attempt < maxAttempts) {
      const remaining = budgetMs - (now() - startedAt);
      if (remaining <= 0) {
        throw budgetError({ method: httpMethod, url, budgetMs, attempts: attempt });
      }
      attempt += 1;
      const attemptTimeout = Math.max(1, Math.min(Number(options.timeoutMs ?? timeoutMs), remaining));
      const timeoutSignal = AbortSignal.timeout(attemptTimeout);
      const signal = options.signal ? AbortSignal.any([options.signal, timeoutSignal]) : timeoutSignal;

      let response;
      try {
        response = await fetchImpl(url, { method: httpMethod, headers: { ...requestHeaders }, body, signal });
      } catch (cause) {
        lastError = requestFailure(cause, { method: httpMethod, url, signal, timeoutMs: attemptTimeout });
        if (!lastError.retryable || attempt >= maxAttempts) throw lastError;
        await pause(backoffMs(attempt, random), { attempt, startedAt, budgetMs, method: httpMethod, url, now, sleep });
        continue;
      }

      const status = Number(response.status);
      const ok = response.ok ?? (status >= 200 && status < 300);
      if (ok) {
        const { text, data } = await readBody(response);
        return { status, ok: true, headers: sanitizeHeaders(response.headers), data, text };
      }

      const statusText = response.statusText ? ` ${response.statusText}` : '';
      const retryAfter = retryAfterMs(response.headers, now());
      const retryable = RETRYABLE_STATUS.has(status) || (status === 403 && retryAfter !== null);
      lastError = new HttpError(`${httpMethod} ${url} failed: ${status}${statusText}`, {
        status,
        method: httpMethod,
        url,
        attempts: attempt,
        retryable,
        retryAfterMs: retryAfter,
      });
      await discard(response);
      if (!retryable || attempt >= maxAttempts) throw lastError;

      const delay = retryAfter ?? backoffMs(attempt, random);
      await pause(delay, { attempt, startedAt, budgetMs, method: httpMethod, url, now, sleep });
    }

    throw lastError ?? new HttpError(`${httpMethod} ${url} failed`, { method: httpMethod, url });
  }

  return {
    request,
    get: (path, options) => request('GET', path, options),
    post: (path, options) => request('POST', path, options),
    put: (path, options) => request('PUT', path, options),
    patch: (path, options) => request('PATCH', path, options),
    delete: (path, options) => request('DELETE', path, options),
  };
}
