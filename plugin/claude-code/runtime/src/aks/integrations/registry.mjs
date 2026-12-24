import { paths } from '../paths.mjs';
import { redact } from '../util.mjs';
import { HttpError, createHttpClient } from './http.mjs';
import { GITHUB_DEFAULT_BASE_URL, resolveSecret, validateBaseUrl } from './config.mjs';
import { KNOWN_PROVIDERS } from './adapter.mjs';
import { createJiraAdapter } from './providers/jira.mjs';
import { createGithubAdapter } from './providers/github.mjs';
import { createConfluenceAdapter } from './providers/confluence.mjs';
import { isAtlassianCloudGateway, readAtlassianCloudObject, verifyAtlassianCloud } from './providers/atlassian-cloud-verify.mjs';

const FACTORIES = new Map([
  ['jira', createJiraAdapter],
  ['github', createGithubAdapter],
]);

const DOC_FACTORIES = new Map([
  ['confluence', createConfluenceAdapter],
]);

export function providerNames() {
  return [...FACTORIES.keys()];
}

export function docProviderNames() {
  return [...DOC_FACTORIES.keys()];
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
  const kind = String(account.auth_kind ?? 'pat').trim().toLowerCase();
  const provider = String(account.provider ?? '').trim().toLowerCase();
  if (kind === 'github-app') {
    if (provider && provider !== 'github') {
      throw new Error(`Unsupported auth kind for ${provider}: ${kind}`);
    }
    const config = accountConfig(account);
    if (!config.app_id || !config.installation_id) {
      throw new Error(`Tracker ${account.id}: github-app auth requires app_id and installation_id in the account config`);
    }
    // The PEM private key is only used locally to sign the RS256 JWT; it must
    // never be sent as a Bearer token on API requests.
    return {};
  }
  if (provider === 'github') {
    if (kind === 'pat' || kind === 'bearer') return { authorization: `Bearer ${secret}` };
    throw new Error(`Unsupported auth kind for github: ${kind}`);
  }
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
  if (isAtlassianCloudGateway(account)) {
    throw new Error('Atlassian Cloud accounts are verify-only; sync is not supported yet');
  }
  const provider = String(account?.provider ?? '').toLowerCase();
  const factory = FACTORIES.get(provider);
  if (!factory) {
    throw new Error(`Unknown tracker provider: ${provider || '(none)'}. Known: ${providerNames().join(', ')}`);
  }
  const baseUrl = String(account.base_url ?? '').trim()
    || (provider === 'github' ? GITHUB_DEFAULT_BASE_URL : '');
  if (!baseUrl) throw new Error(`Tracker ${account.id}: base_url is missing`);
  if (!secret) throw new Error(`Tracker ${account.id}: no secret configured (secret_ref)`);
  const clock = typeof now === 'function'
    ? now
    : (now !== undefined && now !== null ? () => Number(now) : Date.now);
  const httpOptions = { baseUrl, headers: authHeaders(account, secret) };
  if (fetchImpl !== undefined) httpOptions.fetchImpl = fetchImpl;
  if (timeoutMs !== undefined) httpOptions.timeoutMs = timeoutMs;
  if (retries !== undefined) httpOptions.retries = retries;
  if (budgetMs !== undefined) httpOptions.budgetMs = budgetMs;
  if (now !== undefined && now !== null) httpOptions.now = clock;
  if (sleep !== undefined) httpOptions.sleep = sleep;
  if (random !== undefined) httpOptions.random = random;
  const http = createHttpClient(httpOptions);
  return factory({ account, http, secret, now: clock });
}

export function createDocAdapter({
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
  if (isAtlassianCloudGateway(account)) {
    throw new Error('Atlassian Cloud accounts are verify-only; sync is not supported yet');
  }
  const provider = String(account?.provider ?? '').toLowerCase();
  const factory = DOC_FACTORIES.get(provider);
  if (!factory) {
    throw new Error(`Unknown doc provider: ${provider || '(none)'}. Known: ${docProviderNames().join(', ')}`);
  }
  const rawBaseUrl = String(account.base_url ?? '').trim();
  if (!rawBaseUrl) throw new Error(`Tracker ${account.id}: base_url is missing`);
  const baseUrl = validateBaseUrl(rawBaseUrl);
  if (!secret) throw new Error(`Tracker ${account.id}: no secret configured (secret_ref)`);
  const clock = typeof now === 'function'
    ? now
    : (now !== undefined && now !== null ? () => Number(now) : Date.now);
  const httpOptions = { baseUrl, headers: authHeaders(account, secret) };
  if (fetchImpl !== undefined) httpOptions.fetchImpl = fetchImpl;
  if (timeoutMs !== undefined) httpOptions.timeoutMs = timeoutMs;
  if (retries !== undefined) httpOptions.retries = retries;
  if (budgetMs !== undefined) httpOptions.budgetMs = budgetMs;
  if (now !== undefined && now !== null) httpOptions.now = clock;
  if (sleep !== undefined) httpOptions.sleep = sleep;
  if (random !== undefined) httpOptions.random = random;
  const http = createHttpClient(httpOptions);
  return factory({ account, http, secret, now: clock });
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
  const provider = String(account.provider ?? '').toLowerCase();
  if (isAtlassianCloudGateway(account)) {
    if (String(account.auth_kind ?? '').trim().toLowerCase() !== 'basic') {
      throw new Error('Atlassian Cloud verification requires Basic email and a scoped API token');
    }
    const { authorization } = authHeaders(account, token);
    const details = await verifyAtlassianCloud(account, { secret: token, authorization, fetchImpl, timeoutMs });
    return { ok: true, account: account.id, provider: account.provider, baseUrl: account.base_url, ...details };
  }
  const createAdapter = DOC_FACTORIES.has(provider) ? createDocAdapter : createTrackerAdapter;
  const adapter = createAdapter({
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


export async function readTrackerCloudObject(account, reference, {
  secret,
  p = paths(),
  env = process.env,
  fetchImpl,
  timeoutMs,
} = {}) {
  if (!isAtlassianCloudGateway(account)) throw new Error('Reading a Cloud object requires an Atlassian Cloud gateway account');
  if (String(account.auth_kind ?? '').trim().toLowerCase() !== 'basic') {
    throw new Error('Atlassian Cloud verification requires Basic email and a scoped API token');
  }
  const token = secret ?? resolveSecret(account.secret_ref, { p, env });
  const { authorization } = authHeaders(account, token);
  const item = await readAtlassianCloudObject(account, reference, { secret: token, authorization, fetchImpl, timeoutMs });
  return { ok: true, account: account.id, provider: account.provider, item };
}
