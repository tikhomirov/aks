// GitHub Issues adapter: REST API 2022-11-28, PAT/Bearer or GitHub App
// installation tokens. Every request goes through the shared HTTP client from
// ../http.mjs; tests inject fetchImpl via the registry and never hit the network.

import { createPrivateKey, createSign } from 'node:crypto';
import { TrackerAdapter } from '../adapter.mjs';
import { redact } from '../../util.mjs';
import { AKS_STATUSES } from '../mapping.mjs';
import {
  GITHUB_DEFAULT_BASE_URL,
  normalizeGithubRepository,
  resolveGithubRepository,
} from '../config.mjs';

const SUMMARY_LIMIT = 256;
const GITHUB_API_VERSION = '2022-11-28';
const TOKEN_REFRESH_MARGIN_MS = 60_000;
const DEFAULT_TOKEN_TTL_MS = 55 * 60_000;

const GITHUB_ERROR_HINTS = Object.freeze({
  400: 'bad request: check the issue fields (title, body, labels, milestone, state, assignees)',
  401: 'authentication failed: check the PAT or GitHub App credentials and secret_ref',
  403: 'access denied: the token or installation lacks permission for this repository (or rate limit exceeded)',
  404: 'not found: check the repository owner/repo, issue number or GitHub API base URL',
  422: 'validation failed: check the issue fields (title, body, labels, milestone, state, assignees) or repository',
  429: 'rate limit: retry after Retry-After or backoff',
});

const DEFAULT_GITHUB_TRANSITIONS = Object.freeze({
  planned: Object.freeze({ state: 'open', state_reason: null }),
  in_progress: Object.freeze({ state: 'open', state_reason: null }),
  blocked: Object.freeze({ state: 'open', state_reason: null }),
  done: Object.freeze({ state: 'closed', state_reason: 'completed' }),
  not_done: Object.freeze({ state: 'closed', state_reason: 'not_planned' }),
  cancelled: Object.freeze({ state: 'closed', state_reason: 'not_planned' }),
});

function accountConfig(account) {
  try {
    const parsed = JSON.parse(account.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function requireRepository(config) {
  let repository = null;
  try {
    repository = resolveGithubRepository(config);
  } catch (error) {
    throw new Error(error.message);
  }
  if (!repository) {
    throw new Error('GitHub adapter requires repository in account config (repository: "owner/repo" or owner+repo)');
  }
  return repository;
}

function repoPath(repository) {
  const [owner, repo] = String(repository).split('/');
  return `${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
}

function base64url(value) {
  return Buffer.from(value).toString('base64url');
}

function normalizeClock(now) {
  if (typeof now === 'function') return () => Number(now());
  if (now !== undefined && now !== null) return () => Number(now);
  return () => Date.now();
}

function normalizeLabel(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._:-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

function normalizeLabels(labels) {
  if (labels == null) return [];
  const list = Array.isArray(labels) ? labels : [labels];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const label = normalizeLabel(item);
    if (!label || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push(label);
  }
  return out;
}

function normalizeGithubAssigneeLogin(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number') {
    const login = String(value).trim();
    return login || null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  for (const key of ['login', 'name', 'accountId', 'id']) {
    const raw = value[key];
    if (raw !== null && raw !== undefined && String(raw).trim()) return String(raw).trim();
  }
  return null;
}

function normalizeGithubAssignees(value) {
  if (value === null || value === undefined) return [];
  const list = Array.isArray(value) ? value : [value];
  const out = [];
  for (const item of list) {
    const login = normalizeGithubAssigneeLogin(item);
    if (!login || out.includes(login)) continue;
    out.push(login);
  }
  return out;
}

function normalizeMilestoneNumber(value) {
  if (value && typeof value === 'object' && !Array.isArray(value) && value.number !== undefined) {
    return normalizeMilestoneNumber(value.number);
  }
  if (typeof value === 'number') {
    if (Number.isInteger(value) && value >= 1) return value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const number = Number(value.trim());
    if (Number.isSafeInteger(number) && number >= 1) return number;
  }
  throw new Error('GitHub milestone must be a positive number (GitHub REST expects milestone number)');
}

function normalizeStateReason(value, state) {
  const reason = String(value ?? '').trim().toLowerCase();
  if (!['completed', 'not_planned'].includes(reason)) {
    throw new Error(`Invalid GitHub state_reason: ${value} (expected completed|not_planned)`);
  }
  if (state !== 'closed') {
    throw new Error('GitHub state_reason requires state closed');
  }
  return reason;
}

function normalizeGithubUser(user) {
  if (!user || typeof user !== 'object') return null;
  const login = user.login ?? user.name ?? null;
  const accountId = user.id == null ? null : String(user.id);
  if (login === null && accountId === null) return null;
  const name = login === null ? null : String(login);
  return {
    identity: name ?? accountId,
    name,
    accountId,
    displayName: user.name ?? name,
  };
}

function normalizeGithubStatus(state) {
  const closed = String(state ?? '').trim().toLowerCase() === 'closed';
  return {
    id: closed ? 'closed' : 'open',
    name: closed ? 'Closed' : 'Open',
    category: closed ? 'Done' : 'To Do',
    categoryKey: closed ? 'done' : 'new',
  };
}

function normalizeLabelsFromIssue(labels) {
  if (!Array.isArray(labels)) return [];
  const out = [];
  for (const item of labels) {
    const name = typeof item === 'string' ? item : item?.name;
    if (typeof name === 'string' && name.trim() && !out.includes(name)) out.push(name);
  }
  return out;
}

function normalizeIssue(data, account, repository) {
  const number = data.number === null || data.number === undefined ? null : Number(data.number);
  const base = String(account?.base_url ?? GITHUB_DEFAULT_BASE_URL).replace(/\/+$/, '');
  const key = number === null ? null : formatIssueKey(repository, number);
  const assigneeSource = data.assignee ?? (Array.isArray(data.assignees) ? data.assignees[0] : null);
  const closed = String(data.state ?? '').trim().toLowerCase() === 'closed';
  const resolution = closed && data.state_reason
    ? { id: String(data.state_reason), name: String(data.state_reason) }
    : null;
  return {
    id: data.id === null || data.id === undefined ? null : String(data.id),
    key,
    summary: data.title ?? null,
    description: typeof data.body === 'string' ? data.body : String(data.body ?? ''),
    status: normalizeGithubStatus(data.state),
    priority: null,
    assignee: normalizeGithubUser(assigneeSource),
    resolution,
    labels: normalizeLabelsFromIssue(data.labels),
    updated: data.updated_at ?? null,
    url: data.html_url ?? (number === null ? null : `${base}/repos/${repoPath(repository)}/issues/${number}`),
  };
}

function normalizeComment(data, { issueKey, repository, issueNumber, baseUrl }) {
  if (!data || typeof data !== 'object') throw new Error('GitHub comment payload is invalid');
  const id = data.id === null || data.id === undefined ? null : String(data.id);
  const fallback = `${baseUrl}/repos/${repoPath(repository)}/issues/${issueNumber}`;
  return {
    id,
    issueKey,
    author: normalizeGithubUser(data.user ?? data.author),
    body: typeof data.body === 'string' ? data.body : String(data.body ?? ''),
    created: data.created_at ?? data.created ?? null,
    updated: data.updated_at ?? data.updated ?? null,
    url: data.html_url ?? (id ? `${fallback}#issuecomment-${id}` : fallback),
  };
}

function githubHeaders(extra = {}) {
  return {
    accept: 'application/vnd.github+json',
    'x-github-api-version': GITHUB_API_VERSION,
    ...extra,
  };
}

function githubMapping(config) {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return {};
  const status = config.status && typeof config.status === 'object' && !Array.isArray(config.status)
    ? config.status
    : null;
  const explicit = status?.github?.push ?? config.github?.push ?? config.githubPush;
  if (explicit && typeof explicit === 'object' && !Array.isArray(explicit)) return explicit;
  const push = status?.push ?? config.push;
  if (push && typeof push === 'object' && !Array.isArray(push)) return push;
  return {};
}

function normalizeGithubTransitionValue(value) {
  if (typeof value === 'string') {
    const state = value.trim().toLowerCase();
    if (state === 'open' || state === 'closed') return { state, state_reason: null };
    throw new Error(`GitHub transition mapping must be "open" or "closed" (got "${value}")`);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const state = String(value.state ?? value.status ?? '').trim().toLowerCase();
    if (state !== 'open' && state !== 'closed') {
      throw new Error('GitHub transition mapping object requires state "open" or "closed"');
    }
    const reasonRaw = value.state_reason ?? value.stateReason ?? value.reason ?? null;
    let reason = reasonRaw === null || reasonRaw === undefined || String(reasonRaw).trim() === ''
      ? null
      : String(reasonRaw).trim().toLowerCase();
    if (reason !== null && !['completed', 'not_planned', 'reopened'].includes(reason)) {
      throw new Error(`Invalid GitHub state_reason: ${reasonRaw} (expected completed|not_planned)`);
    }
    if (state !== 'closed') reason = null;
    return { state, state_reason: reason };
  }
  throw new Error('GitHub transition mapping must be "open", "closed" or a { state, state_reason } object');
}

export function resolveGithubTransition(status, { mapping = null, config = null } = {}) {
  const raw = String(status ?? '').trim();
  if (!raw) throw new Error('transitionIssue requires status');
  const lower = raw.toLowerCase();
  if (lower === 'open' || lower === 'closed') return { state: lower, state_reason: null };
  if (!AKS_STATUSES.includes(lower)) {
    throw new Error(`Unknown AKS status: ${raw} (known: ${AKS_STATUSES.join(', ')})`);
  }
  for (const source of [mapping, config]) {
    if (!source) continue;
    const map = githubMapping(source);
    if (Object.prototype.hasOwnProperty.call(map, lower) && map[lower] !== null && map[lower] !== undefined) {
      return normalizeGithubTransitionValue(map[lower]);
    }
  }
  const target = DEFAULT_GITHUB_TRANSITIONS[lower];
  return { state: target.state, state_reason: target.state_reason };
}

function parseQuotedJqlString(value) {
  return String(value ?? '').replace(/\\(["\\])/g, '$1');
}

function githubUpdatedQualifier(raw) {
  let text = String(raw ?? '').trim().replace(' ', 'T');
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) text = `${text}T00:00:00Z`;
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) text = `${text}:00Z`;
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(text)) text = `${text}Z`;
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d+$/.test(text)) text = `${text}Z`;
  return `updated:>=${text}`;
}

function translateJqlToGithubQuery(jql, repository) {
  const terms = [`repo:${repository}`, 'is:issue'];
  const text = String(jql ?? '');
  const labelPattern = /\blabels?\s*=\s*"((?:\\.|[^"])*)"/gi;
  for (const match of text.matchAll(labelPattern)) {
    const label = parseQuotedJqlString(match[1]).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    terms.push(`label:"${label}"`);
  }
  const updatedMatch = text.match(/\bupdated\s*>=\s*"([^"]+)"/i);
  if (updatedMatch) terms.push(githubUpdatedQualifier(updatedMatch[1]));
  return terms.join(' ');
}

export function formatIssueKey(repository, number) {
  return `${repository}#${number}`;
}

export function parseIssueKey(issueKey, { repository = null } = {}) {
  const raw = String(issueKey ?? '').trim();
  if (!raw) throw new Error('An issue key is required (issueKey)');
  let keyRepository = null;
  let numberText = null;
  const simple = raw.match(/^#?(\d+)$/);
  if (simple) {
    numberText = simple[1];
  } else {
    const qualified = raw.match(/^([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)#(\d+)$/);
    if (qualified) {
      keyRepository = normalizeGithubRepository(qualified[1]);
      numberText = qualified[2];
    }
  }
  if (numberText === null) {
    throw new Error(`Invalid GitHub issue key: ${raw} (expected #N, N or owner/repo#N)`);
  }
  const number = Number(numberText);
  if (!Number.isSafeInteger(number) || number < 1) {
    throw new Error(`Invalid GitHub issue number in key: ${raw}`);
  }
  const configuredRepository = repository ? normalizeGithubRepository(repository) : null;
  if (keyRepository && configuredRepository && keyRepository.toLowerCase() !== configuredRepository.toLowerCase()) {
    throw new Error(`GitHub issue key ${raw} does not belong to repository ${configuredRepository}`);
  }
  return { repository: configuredRepository ?? keyRepository, number };
}

function normalizeGithubError(error, scrub) {
  const status = Number(error?.status);
  const hint = GITHUB_ERROR_HINTS[status];
  const detail = error?.message ? `: ${error.message}` : '';
  const prefix = hint
    ? `GitHub ${hint} (HTTP ${status})`
    : `GitHub API error (HTTP ${Number.isFinite(status) && status > 0 ? status : 'unknown'})`;
  const normalized = new Error(scrub(`${prefix}${detail}`));
  normalized.name = 'GitHubError';
  if (Number.isFinite(status) && status > 0) normalized.status = status;
  if (error?.code) normalized.code = error.code;
  if (error?.retryable !== undefined) normalized.retryable = error.retryable;
  if (error?.attempts !== undefined) normalized.attempts = error.attempts;
  if (error?.retryAfterMs !== undefined) normalized.retryAfterMs = error.retryAfterMs;
  return normalized;
}

export class GitHubAdapter extends TrackerAdapter {
  constructor({ account, http, secret = null, now = Date.now }) {
    super({ account, http });
    this.secret = secret;
    this.clock = normalizeClock(now);
    this.authKind = String(account?.auth_kind ?? 'pat').trim().toLowerCase();
    if (!['pat', 'bearer', 'github-app'].includes(this.authKind)) {
      throw new Error(`Unsupported auth kind for github: ${this.authKind}`);
    }
    this.repository = requireRepository(this.config);
    this.baseUrl = String(account?.base_url || GITHUB_DEFAULT_BASE_URL).replace(/\/+$/, '');
    this.privateKey = null;
    this.tokenCache = null;
    this.sensitive = new Set();
  }

  get capabilities() {
    return ['issues', 'comments', 'statuses', 'labels', 'assignee'];
  }

  get config() {
    return accountConfig(this.account);
  }

  rememberSensitive(value) {
    if (typeof value === 'string' && value.length >= 4) this.sensitive.add(value);
  }

  scrub(message) {
    let text = String(message ?? '');
    const values = [this.secret, ...this.sensitive]
      .filter((value) => typeof value === 'string' && value.length >= 4)
      .sort((a, b) => b.length - a.length);
    for (const value of values) text = text.split(value).join('[REDACTED]');
    return redact(text);
  }

  async httpCall(method, path, options = {}) {
    try {
      return await this.http[method](path, options);
    } catch (error) {
      throw normalizeGithubError(error, (message) => this.scrub(message));
    }
  }

  async authorizationHeader() {
    if (this.authKind === 'pat' || this.authKind === 'bearer') {
      if (!this.secret) throw new Error('GitHub auth requires a token in secret_ref');
      return `Bearer ${this.secret}`;
    }
    if (this.authKind === 'github-app') return `Bearer ${await this.getInstallationToken()}`;
    throw new Error(`Unsupported auth kind for github: ${this.authKind}`);
  }

  async request(method, path, options = {}) {
    const authorization = await this.authorizationHeader();
    const headers = githubHeaders({ ...(options.headers ?? {}), authorization });
    return this.httpCall(method, path, { ...options, headers });
  }

  createJwt() {
    const config = this.config;
    const appId = config.app_id ?? config.appId;
    const installationId = config.installation_id ?? config.installationId;
    if (!appId) throw new Error('GitHub App auth requires app_id in the account config');
    if (!installationId) throw new Error('GitHub App auth requires installation_id in the account config');
    if (!this.secret) throw new Error('GitHub App auth requires a private key PEM in secret_ref');
    if (!this.privateKey) {
      try {
        this.privateKey = createPrivateKey({ key: String(this.secret), format: 'pem' });
      } catch {
        throw new Error('GitHub App private key is invalid (expected PEM in secret_ref)');
      }
    }
    const nowSeconds = Math.floor(this.clock() / 1000);
    const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const payload = base64url(JSON.stringify({
      iss: String(appId),
      iat: nowSeconds - 60,
      exp: nowSeconds + 600,
    }));
    const signingInput = `${header}.${payload}`;
    let signature = '';
    try {
      signature = createSign('RSA-SHA256').update(signingInput).sign(this.privateKey).toString('base64url');
    } catch {
      throw new Error('GitHub App private key could not sign the JWT');
    }
    const jwt = `${signingInput}.${signature}`;
    this.rememberSensitive(jwt);
    return { jwt, installationId: String(installationId) };
  }

  async getInstallationToken() {
    const nowMs = this.clock();
    if (this.tokenCache && nowMs < this.tokenCache.expiresAt - TOKEN_REFRESH_MARGIN_MS) {
      return this.tokenCache.token;
    }
    const { jwt, installationId } = this.createJwt();
    const response = await this.httpCall(
      'post',
      `/app/installations/${encodeURIComponent(installationId)}/access_tokens`,
      { headers: githubHeaders({ authorization: `Bearer ${jwt}` }) },
    );
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const token = typeof data.token === 'string' ? data.token.trim() : '';
    if (!token) throw new Error('GitHub App token exchange did not return an installation token');
    const parsedExpiry = Date.parse(String(data.expires_at ?? ''));
    const expiresAt = Number.isFinite(parsedExpiry) ? parsedExpiry : nowMs + DEFAULT_TOKEN_TTL_MS;
    this.rememberSensitive(token);
    this.tokenCache = { token, expiresAt };
    return token;
  }

  issuePath(issueKey, suffix = '') {
    const { number } = parseIssueKey(issueKey, { repository: this.repository });
    return `/repos/${repoPath(this.repository)}/issues/${number}${suffix}`;
  }

  issueFallbackUrl(number) {
    return `${this.baseUrl}/repos/${repoPath(this.repository)}/issues/${number}`;
  }

  async verify() {
    const response = await this.request('get', '/user');
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const login = data.login ?? null;
    const name = data.name ?? login;
    return {
      deployment: 'github',
      apiVersion: GITHUB_API_VERSION,
      repository: this.repository,
      user: {
        login,
        name,
        displayName: name,
        id: data.id === null || data.id === undefined ? null : String(data.id),
      },
    };
  }

  async resolveProject() {
    const response = await this.request('get', `/repos/${repoPath(this.repository)}`);
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const fullName = data.full_name ?? this.repository;
    return {
      id: data.id === null || data.id === undefined ? fullName : String(data.id),
      key: fullName,
      name: data.name ?? null,
      full_name: fullName,
      url: data.html_url ?? `${this.baseUrl}/${this.repository}`,
    };
  }

  async createIssue({
    summary,
    description = '',
    labels = [],
    milestone = undefined,
    assignee = null,
    assignees = undefined,
    marker = null,
  } = {}) {
    const title = String(summary ?? '').trim().slice(0, SUMMARY_LIMIT);
    if (!title) throw new Error('createIssue requires summary');
    let text = String(description ?? '');
    const tag = marker === null || marker === undefined ? null : String(marker).trim();
    if (tag && !text.includes(tag)) text = text ? `${text}\n\n${tag}` : tag;
    const payload = { title };
    if (text) payload.body = text;
    const cleanLabels = normalizeLabels(labels);
    if (cleanLabels.length) payload.labels = cleanLabels;
    const rawMilestone = milestone === undefined
      ? (this.config.milestone ?? this.config.default_milestone)
      : milestone;
    if (rawMilestone !== undefined && rawMilestone !== null) {
      payload.milestone = normalizeMilestoneNumber(rawMilestone);
    }
    const rawAssignees = assignees !== undefined ? assignees : assignee;
    const cleanAssignees = normalizeGithubAssignees(rawAssignees);
    if (cleanAssignees.length) payload.assignees = cleanAssignees;

    const response = await this.request('post', `/repos/${repoPath(this.repository)}/issues`, { body: payload });
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    if (data.number === null || data.number === undefined) {
      throw new Error('GitHub createIssue response did not include a number');
    }
    const number = Number(data.number);
    return {
      externalId: data.id === null || data.id === undefined ? null : String(data.id),
      key: formatIssueKey(this.repository, number),
      url: data.html_url ?? this.issueFallbackUrl(number),
      version: data.updated_at ?? null,
    };
  }

  async updateIssue({
    issueKey,
    summary,
    title: titleInput,
    description,
    body: bodyInput,
    labels,
    milestone,
    state,
    stateReason,
    state_reason: stateReasonSnake,
    assignees,
    assignee,
  } = {}) {
    const path = this.issuePath(issueKey);
    const patch = {};
    if (summary !== undefined || titleInput !== undefined) {
      const title = String(summary ?? titleInput ?? '').trim().slice(0, SUMMARY_LIMIT);
      if (!title) throw new Error('updateIssue title/summary must not be empty');
      patch.title = title;
    }
    if (description !== undefined || bodyInput !== undefined) {
      patch.body = String(description ?? bodyInput ?? '');
    }
    if (labels !== undefined) patch.labels = normalizeLabels(labels);
    if (milestone !== undefined) {
      patch.milestone = milestone === null ? null : normalizeMilestoneNumber(milestone);
    }
    if (state !== undefined) {
      const normalized = String(state ?? '').trim().toLowerCase();
      if (!['open', 'closed'].includes(normalized)) {
        throw new Error('updateIssue state must be open or closed');
      }
      patch.state = normalized;
      const reasonRaw = stateReason ?? stateReasonSnake;
      if (reasonRaw !== undefined && reasonRaw !== null) {
        patch.state_reason = normalizeStateReason(reasonRaw, normalized);
      }
    } else if (stateReason !== undefined || stateReasonSnake !== undefined) {
      throw new Error('updateIssue state_reason requires state');
    }
    if (assignees !== undefined) {
      patch.assignees = normalizeGithubAssignees(assignees);
    } else if (assignee !== undefined && assignee !== null) {
      patch.assignees = normalizeGithubAssignees(assignee);
    }
    if (!Object.keys(patch).length) {
      throw new Error('updateIssue requires at least one field: summary, description, labels, milestone, state or assignees');
    }
    const response = await this.request('patch', path, { body: patch });
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const { number } = parseIssueKey(issueKey, { repository: this.repository });
    return {
      key: formatIssueKey(this.repository, number),
      url: data.html_url ?? this.issueFallbackUrl(number),
      version: data.updated_at ?? null,
    };
  }

  async transitionIssue({ issueKey, status, mapping = null } = {}) {
    const target = resolveGithubTransition(status, { mapping, config: this.config });
    const path = this.issuePath(issueKey);
    const currentResponse = await this.request('get', path);
    const current = currentResponse.data && typeof currentResponse.data === 'object' ? currentResponse.data : {};
    const currentState = String(current.state ?? '').trim().toLowerCase();
    const currentReason = current.state_reason === null || current.state_reason === undefined
      || String(current.state_reason).trim() === ''
      ? null
      : String(current.state_reason).trim().toLowerCase();
    const sameReason = target.state !== 'closed'
      || target.state_reason === null
      || currentReason === target.state_reason;
    const already = currentState === target.state && sameReason;
    const label = target.state_reason ? `${target.state} (${target.state_reason})` : target.state;
    if (already) {
      return {
        id: target.state,
        name: label,
        to: { id: target.state, name: label },
        state: target.state,
        state_reason: target.state_reason ?? currentReason ?? null,
        changed: false,
        version: current.updated_at ?? null,
      };
    }
    const patch = { state: target.state };
    if (target.state === 'closed' && target.state_reason) patch.state_reason = target.state_reason;
    const response = await this.request('patch', path, { body: patch });
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    return {
      id: target.state,
      name: label,
      to: { id: target.state, name: label },
      state: target.state,
      state_reason: target.state_reason ?? null,
      changed: true,
      version: data.updated_at ?? null,
    };
  }

  async addComment({ issueKey, body, marker = null } = {}) {
    const path = this.issuePath(issueKey, '/comments');
    let text = String(body ?? '').trim();
    if (!text) throw new Error('addComment requires body');
    const tag = marker === null || marker === undefined ? null : String(marker).trim();
    if (tag && !text.includes(tag)) text = `${text}\n\n${tag}`;
    const response = await this.request('post', path, { body: { body: text } });
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    return {
      id: data.id === null || data.id === undefined ? null : String(data.id),
      created: data.created_at ?? null,
      body: data.body ?? text,
    };
  }

  async listComments({ issueKey, startAt = 0, maxResults = 50 } = {}) {
    const parsed = parseIssueKey(issueKey, { repository: this.repository });
    const path = `/repos/${repoPath(this.repository)}/issues/${parsed.number}/comments`;
    const start = Math.max(0, Math.floor(Number(startAt) || 0));
    const max = Math.max(1, Math.floor(Number(maxResults) || 50));
    const perPage = Math.min(100, max);
    const page = Math.floor(start / perPage) + 1;
    const query = new URLSearchParams({
      per_page: String(perPage),
      page: String(page),
    });
    const response = await this.request('get', `${path}?${query}`);
    const data = Array.isArray(response.data) ? response.data : [];
    const issueKeyCanonical = formatIssueKey(this.repository, parsed.number);
    return {
      comments: data.map((comment) => normalizeComment(comment, {
        issueKey: issueKeyCanonical,
        repository: this.repository,
        issueNumber: parsed.number,
        baseUrl: this.baseUrl,
      })),
      total: data.length,
      startAt: start,
      maxResults: perPage,
    };
  }

  async getIssue({ issueKey } = {}) {
    const path = this.issuePath(issueKey);
    const response = await this.request('get', path);
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    if (data.number === null || data.number === undefined) {
      throw new Error('GitHub issue response did not include a number');
    }
    return normalizeIssue(data, this.account, this.repository);
  }

  async searchIssues({ jql = null, q = null, query = null, limit = 50, startAt = 0 } = {}) {
    const explicit = q ?? query;
    const searchQuery = explicit !== null && explicit !== undefined && String(explicit).trim() !== ''
      ? String(explicit).trim()
      : translateJqlToGithubQuery(jql, this.repository);
    const parsedLimit = Number(limit);
    const perPage = Math.min(100, Math.max(1, Number.isFinite(parsedLimit) && parsedLimit >= 1 ? Math.floor(parsedLimit) : 50));
    const start = Math.max(0, Math.floor(Number(startAt) || 0));
    const page = Math.floor(start / perPage) + 1;
    const params = new URLSearchParams({
      q: searchQuery,
      per_page: String(perPage),
      page: String(page),
    });
    const response = await this.request('get', `/search/issues?${params}`);
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    if (!Array.isArray(data.items)) {
      throw new Error('GitHub search response did not include items');
    }
    const issues = data.items
      .filter((item) => item && typeof item === 'object' && !item.pull_request)
      .map((item) => normalizeIssue(item, this.account, this.repository));
    return {
      issues,
      total: Number(data.total_count ?? issues.length),
      startAt: start,
      maxResults: perPage,
    };
  }
}

export function createGithubAdapter({ account, http, secret = null, now = Date.now }) {
  return new GitHubAdapter({ account, http, secret, now });
}
