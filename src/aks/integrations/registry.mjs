import { paths } from '../paths.mjs';
import { redact } from '../util.mjs';
import { HttpError, createHttpClient } from './http.mjs';
import { resolveSecret } from './config.mjs';
import { KNOWN_PROVIDERS } from './adapter.mjs';
import { createJiraAdapter } from './providers/jira.mjs';

const FACTORIES = new Map([
  ['jira', createJiraAdapter],
]);

export function providerNames() {
  return [...FACTORIES.keys()];
}

export function knownProvider(name) {
  return KNOWN_PROVIDERS.includes(String(name ?? '').toLowerCase());
}

function accountConfig(account) {
  try {
    const parsed = JSON.parse(account.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

export function authHeaders(account, secret) {
  if (!secret) throw new Error(`Tracker ${account.id}: secret is empty`);
  const kind = String(account.auth_kind ?? 'pat').toLowerCase();
  if (kind === 'pat' || kind === 'bearer') return { authorization: `Bearer ${secret}` };
  if (kind === 'basic') {
    const email = accountConfig(account).email;
    if (!email) throw new Error(`Tracker ${account.id}: basic auth requires email in the account config`);
    return { authorization: `Basic ${Buffer.from(`${email}:${secret}`).toString('base64')}` };
  }
  throw new Error(`Unsupported auth kind for verify: ${kind}`);
}

export function createTrackerAdapter({
  account,
  secret,
  fetchImpl,
  timeoutMs,
  retries,
  budgetMs,
  now,
  sleep,
  random,
} = {}) {
  const provider = String(account?.provider ?? '').toLowerCase();
  const factory = FACTORIES.get(provider);
  if (!factory) {
    throw new Error(`Unknown tracker provider: ${provider || '(none)'}. Known: ${providerNames().join(', ')}`);
  }
  if (!account.base_url) throw new Error(`Tracker ${account.id}: base_url is missing`);
  if (!secret) throw new Error(`Tracker ${account.id}: no secret configured (secret_ref)`);
  const httpOptions = { baseUrl: account.base_url, headers: authHeaders(account, secret) };
  if (fetchImpl !== undefined) httpOptions.fetchImpl = fetchImpl;
  if (timeoutMs !== undefined) httpOptions.timeoutMs = timeoutMs;
  if (retries !== undefined) httpOptions.retries = retries;
  if (budgetMs !== undefined) httpOptions.budgetMs = budgetMs;
  if (now !== undefined) httpOptions.now = now;
  if (sleep !== undefined) httpOptions.sleep = sleep;
  if (random !== undefined) httpOptions.random = random;
  const http = createHttpClient(httpOptions);
  return factory({ account, http, secret });
}

function scrubSecret(message, secret) {
  let text = String(message ?? '');
  const token = String(secret ?? '');
  if (token.length >= 4) text = text.split(token).join('[REDACTED]');
  return redact(text);
}

export async function verifyTrackerAccount(account, {
  secret,
  p = paths(),
  env = process.env,
  fetchImpl,
  timeoutMs,
  retries,
  budgetMs,
  now,
  sleep,
  random,
} = {}) {
  if (!account) throw new Error('Tracker account is required');
  const token = secret ?? resolveSecret(account.secret_ref, { p, env });
  const adapter = createTrackerAdapter({
    account,
    secret: token,
    fetchImpl,
    timeoutMs,
    retries,
    budgetMs,
    now,
    sleep,
    random,
  });
  try {
    const details = await adapter.verify();
    return {
      ok: true,
      account: account.id,
      provider: account.provider,
      baseUrl: account.base_url,
      ...details,
    };
  } catch (error) {
    const message = scrubSecret(error?.message ?? String(error), token);
    if (error instanceof Error) {
      error.message = message;
      throw error;
    }
    throw new HttpError(message, { method: 'GET', url: account.base_url });
  }
}
