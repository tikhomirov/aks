// Confluence Server/Data Center document adapter (REST API v1).
// Every request goes through the shared HTTP client from ../http.mjs, so
// timeout/retry/Retry-After/budget/redaction stay centralised. Tests inject
// fetchImpl via createDocAdapter and never touch the real network.

import { DocAdapter } from '../adapter.mjs';
import { redact } from '../../util.mjs';
import { markdownToStorage } from '../confluence-format.mjs';

const PAGE_EXPAND = 'version,space,body.storage,metadata.labels,ancestors';
const DEFAULT_PAGE_LIMIT = 50;
const MAX_PAGE_LIMIT = 100;
const MAX_PAGINATION_REQUESTS = 1000;

const CONFLUENCE_ERROR_HINTS = Object.freeze({
  400: 'bad request: check the Confluence page payload and base URL',
  401: 'authentication failed: check the Confluence PAT/Bearer token or Basic email+password/API token and secret_ref',
  403: 'access denied: the account lacks permission for this Confluence space/page (or is not licensed)',
  404: 'not found: check the Confluence base URL, space key, root_page or page id',
  409: 'version conflict: the page was modified remotely; refresh or resolve the conflict before pushing',
  422: 'validation failed: check the page title, space key, parent/root page id, storage body or labels',
  429: 'rate limit: retry after Retry-After or backoff',
});

function accountConfig(account) {
  try {
    const parsed = JSON.parse(account.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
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
  if (labels === null || labels === undefined) return [];
  const list = Array.isArray(labels) ? labels : [labels];
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const label = normalizeLabel(item);
    if (!label) continue;
    const key = label.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(label);
  }
  return out;
}

function pageUrl(data, account) {
  const base = String(account?.base_url ?? '').replace(/\/+$/, '');
  const links = data?._links && typeof data._links === 'object' ? data._links : {};
  const webui = typeof links.webui === 'string' ? links.webui.trim() : '';
  if (webui) {
    if (/^https?:\/\//i.test(webui)) return webui;
    if (base) return `${base}${webui.startsWith('/') ? webui : `/${webui}`}`;
    return webui;
  }
  const id = data?.id === null || data?.id === undefined ? null : String(data.id);
  if (id && base) return `${base}/pages/viewpage.action?pageId=${encodeURIComponent(id)}`;
  return null;
}

function extractLabels(data) {
  const source = data?.metadata?.labels?.results
    ?? data?.metadata?.labels
    ?? data?.labels
    ?? [];
  if (!Array.isArray(source)) return [];
  const out = [];
  for (const item of source) {
    const name = typeof item === 'string' ? item : item?.name;
    if (typeof name === 'string' && name.trim() && !out.includes(name.trim())) {
      out.push(name.trim());
    }
  }
  return out;
}

function extractStorage(data) {
  if (!data || typeof data !== 'object') return '';
  const body = data.body;
  if (body && typeof body === 'object') {
    const storage = body.storage;
    if (storage && typeof storage === 'object') {
      if (typeof storage.value === 'string') return storage.value;
    } else if (typeof storage === 'string') {
      return storage;
    }
  }
  if (typeof data.storage === 'string') return data.storage;
  if (typeof body === 'string') return body;
  return '';
}

function extractParentId(data) {
  const ancestors = Array.isArray(data?.ancestors) ? data.ancestors : [];
  if (ancestors.length) {
    const last = ancestors[ancestors.length - 1];
    if (last?.id !== null && last?.id !== undefined) return String(last.id);
  }
  for (const value of [data?.parentId, data?.parent?.id]) {
    if (value !== null && value !== undefined && String(value).trim()) return String(value).trim();
  }
  return null;
}

function normalizePage(data, account) {
  if (!data || typeof data !== 'object') throw new Error('Confluence page payload is invalid');
  const id = data.id === null || data.id === undefined ? null : String(data.id);
  const versionSource = data.version;
  const versionNumber = versionSource && typeof versionSource === 'object'
    ? versionSource.number
    : versionSource;
  const version = versionNumber === null || versionNumber === undefined || String(versionNumber).trim() === ''
    ? null
    : Number(versionNumber);
  const spaceKey = data.space?.key ?? data.spaceKey ?? data.space?.key ?? null;
  const storage = extractStorage(data);
  return {
    id,
    externalId: id,
    title: data.title ?? null,
    spaceKey: spaceKey === null || spaceKey === undefined ? null : String(spaceKey),
    space: spaceKey === null || spaceKey === undefined ? null : String(spaceKey),
    version: Number.isFinite(version) ? version : null,
    body: storage,
    storage,
    representation: 'storage',
    labels: extractLabels(data),
    url: pageUrl(data, account),
    parentId: extractParentId(data),
    status: data.status ?? null,
  };
}

function normalizeConfluenceError(error, scrub) {
  const status = Number(error?.status);
  const hint = CONFLUENCE_ERROR_HINTS[status];
  const detail = error?.message ? `: ${error.message}` : '';
  const prefix = hint
    ? `Confluence ${hint} (HTTP ${status})`
    : `Confluence API error (HTTP ${Number.isFinite(status) && status > 0 ? status : 'unknown'})`;
  const normalized = new Error(scrub(`${prefix}${detail}`));
  normalized.name = 'ConfluenceError';
  if (Number.isFinite(status) && status > 0) normalized.status = status;
  if (error?.code) normalized.code = error.code;
  if (error?.retryable !== undefined) normalized.retryable = error.retryable;
  if (error?.attempts !== undefined) normalized.attempts = error.attempts;
  if (error?.retryAfterMs !== undefined) normalized.retryAfterMs = error.retryAfterMs;
  return normalized;
}

function bodyMode(options = {}) {
  const raw = options.bodyFormat ?? options.format ?? 'markdown';
  const mode = String(raw ?? 'markdown').trim().toLowerCase();
  if (mode === 'storage') return 'storage';
  if (mode === 'markdown') return 'markdown';
  throw new Error(`Unsupported Confluence body format: ${raw} (expected markdown or storage)`);
}

export class ConfluenceAdapter extends DocAdapter {
  constructor({ account, http, secret = null, now = Date.now }) {
    super({ account, http });
    this.secret = secret;
    this.clock = typeof now === 'function' ? () => Number(now()) : () => Number(now ?? Date.now());
    this.authKind = String(account?.auth_kind ?? 'pat').trim().toLowerCase();
    if (!['pat', 'bearer', 'basic'].includes(this.authKind)) {
      throw new Error(`Unsupported auth kind for confluence: ${this.authKind}`);
    }
    this.baseUrl = String(account?.base_url ?? '').replace(/\/+$/, '');
    this.sensitive = new Set();
    if (this.authKind === 'basic' && secret) {
      const email = accountConfig(account).email;
      if (email) this.rememberSensitive(Buffer.from(`${email}:${secret}`).toString('base64'));
    }
  }

  get capabilities() {
    return ['documents'];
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

  async send(method, path, options = {}) {
    try {
      return await this.http[method](path, options);
    } catch (error) {
      throw normalizeConfluenceError(error, (message) => this.scrub(message));
    }
  }

  async verify() {
    const response = await this.send('get', '/rest/api/user/current');
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    const username = data.username ?? data.name ?? null;
    const displayName = data.displayName ?? username;
    const email = data.email ?? data.emailAddress ?? null;
    return {
      deployment: 'server',
      apiVersion: '1',
      user: {
        name: username,
        username,
        displayName,
        email,
        emailAddress: email,
        key: data.userKey ?? data.key ?? null,
        accountId: null,
      },
    };
  }

  async getPage({ pageId } = {}) {
    const id = String(pageId ?? '').trim();
    if (!id) throw new Error('getPage requires pageId');
    const query = new URLSearchParams({ expand: PAGE_EXPAND });
    const response = await this.send('get', `/rest/api/content/${encodeURIComponent(id)}?${query}`);
    const page = normalizePage(response.data ?? {}, this.account);
    if (!page.id) throw new Error('Confluence page response did not include an id');
    return page;
  }

  async listPages({ space, rootPage = null, root_page = undefined, limit = DEFAULT_PAGE_LIMIT } = {}) {
    const spaceKey = String(space ?? '').trim();
    const rootRaw = rootPage !== null && rootPage !== undefined ? rootPage : root_page;
    const rootId = rootRaw === null || rootRaw === undefined || String(rootRaw).trim() === ''
      ? null
      : String(rootRaw).trim();
    if (rootId !== null && !/^\d+$/.test(rootId)) {
      throw new Error('listPages rootPage must be numeric (Confluence page id)');
    }
    if (!rootId && !spaceKey) throw new Error('listPages requires space or rootPage');
    const rawLimit = Number(limit);
    if (!Number.isFinite(rawLimit) || rawLimit < 1) {
      throw new Error('listPages limit must be a positive integer');
    }
    const max = Math.min(MAX_PAGE_LIMIT, Math.max(1, Math.floor(rawLimit)));
    const pages = [];
    const seen = new Set();
    let start = 0;
    for (let requestNo = 0; requestNo < MAX_PAGINATION_REQUESTS && pages.length < max; requestNo += 1) {
      const pageSize = Math.min(MAX_PAGE_LIMIT, max - pages.length);
      const query = new URLSearchParams({
        start: String(start),
        limit: String(pageSize),
        expand: PAGE_EXPAND,
      });
      let requestPath;
      if (rootId) {
        requestPath = `/rest/api/content/${encodeURIComponent(rootId)}/child/page?${query}`;
      } else {
        query.set('type', 'page');
        query.set('spaceKey', spaceKey);
        requestPath = `/rest/api/content?${query}`;
      }
      const response = await this.send('get', requestPath);
      const data = response.data;
      const results = Array.isArray(data?.results)
        ? data.results
        : (Array.isArray(data) ? data : []);
      if (!results.length) break;
      let added = 0;
      for (const item of results) {
        if (pages.length >= max) break;
        if (!item || typeof item !== 'object') continue;
        const page = normalizePage(item, this.account);
        if (!page.id || seen.has(page.id)) continue;
        if (rootId && !page.parentId) page.parentId = rootId;
        seen.add(page.id);
        pages.push(page);
        added += 1;
      }
      if (pages.length >= max || added === 0) break;
      const hasNextLink = Boolean(data?._links?.next);
      const fullPage = results.length >= pageSize;
      start += results.length;
      if (!fullPage && !hasNextLink) break;
    }
    return pages;
  }

  async findPage({ space, title, parentId = null } = {}) {
    const spaceKey = String(space ?? '').trim();
    const pageTitle = String(title ?? '').trim();
    if (!spaceKey) throw new Error('findPage requires space');
    if (!pageTitle) throw new Error('findPage requires title');
    const query = new URLSearchParams({
      type: 'page',
      spaceKey,
      title: pageTitle,
      expand: PAGE_EXPAND,
    });
    const response = await this.send('get', `/rest/api/content?${query}`);
    const data = response.data;
    const results = Array.isArray(data?.results) ? data.results : (Array.isArray(data) ? data : []);
    const pages = results
      .filter((item) => item && typeof item === 'object')
      .map((item) => normalizePage(item, this.account))
      .filter((page) => page.id);
    const exactTitle = pages.filter((page) => page.title === null || page.title === pageTitle);
    const candidates = exactTitle.length ? exactTitle : pages;
    if (parentId !== null && parentId !== undefined && String(parentId).trim() !== '') {
      const wantedParent = String(parentId).trim();
      return candidates.find((page) => page.parentId === wantedParent) ?? null;
    }
    return candidates[0] ?? null;
  }

  async ensureLabels(pageId, labels, existing = null) {
    const wanted = normalizeLabels(labels);
    let current = existing;
    if (current === null || current === undefined) {
      const response = await this.send('get', `/rest/api/content/${encodeURIComponent(pageId)}/label?limit=200`);
      const data = response.data;
      const items = Array.isArray(data) ? data : (Array.isArray(data?.results) ? data.results : []);
      current = items
        .map((item) => (typeof item === 'string' ? item : item?.name))
        .filter((name) => typeof name === 'string' && name.trim());
    }
    const currentNames = normalizeLabels(current);
    const existingKeys = new Set(currentNames.map((label) => label.toLowerCase()));
    const missing = wanted.filter((label) => !existingKeys.has(label.toLowerCase()));
    if (missing.length) {
      await this.send('post', `/rest/api/content/${encodeURIComponent(pageId)}/label`, {
        body: missing.map((name) => ({ prefix: 'global', name })),
      });
    }
    const merged = [...currentNames];
    for (const label of wanted) {
      if (!merged.some((item) => item.toLowerCase() === label.toLowerCase())) merged.push(label);
    }
    return { labels: merged, added: missing, existing: currentNames };
  }

  async createPage({
    space,
    parentId = null,
    title,
    body = '',
    labels = [],
    format = undefined,
    bodyFormat = undefined,
  } = {}) {
    const spaceKey = String(space ?? '').trim();
    if (!spaceKey) throw new Error('createPage requires space');
    const pageTitle = String(title ?? '').trim();
    if (!pageTitle) throw new Error('createPage requires title');
    const mode = bodyMode({ format, bodyFormat });
    const storage = mode === 'storage' ? String(body ?? '') : markdownToStorage(String(body ?? ''));
    const payload = {
      type: 'page',
      title: pageTitle,
      space: { key: spaceKey },
      body: { storage: { value: storage, representation: 'storage' } },
    };
    if (parentId !== null && parentId !== undefined && String(parentId).trim() !== '') {
      payload.ancestors = [{ id: String(parentId).trim() }];
    }
    const response = await this.send('post', '/rest/api/content', { body: payload });
    const page = normalizePage(response.data ?? {}, this.account);
    if (!page.id) throw new Error('Confluence createPage response did not include an id');
    const labelResult = await this.ensureLabels(page.id, labels, []);
    const finalBody = page.storage || storage;
    return {
      externalId: page.id,
      id: page.id,
      version: page.version ?? 1,
      url: page.url,
      title: page.title ?? pageTitle,
      labels: labelResult.labels.length ? labelResult.labels : normalizeLabels(labels),
      spaceKey: page.spaceKey ?? spaceKey,
      body: finalBody,
      storage: finalBody,
      parentId: page.parentId ?? (parentId !== null && parentId !== undefined ? String(parentId) : null),
    };
  }

  async updatePage({
    pageId,
    title,
    body = '',
    labels = undefined,
    expectedVersion = undefined,
    version = undefined,
    existingLabels = undefined,
    existing_labels: existingLabelsSnake = undefined,
    format = undefined,
    bodyFormat = undefined,
    space = undefined,
  } = {}) {
    const id = String(pageId ?? '').trim();
    if (!id) throw new Error('updatePage requires pageId');
    const expectedInput = expectedVersion !== undefined ? expectedVersion : version;
    let current = null;
    if (expectedInput === undefined || expectedInput === null || String(expectedInput).trim() === '') {
      current = await this.getPage({ pageId: id });
    }
    const expected = current ? Number(current.version) : Number(expectedInput);
    if (!Number.isFinite(expected) || expected < 1) {
      throw new Error('updatePage expectedVersion must be a positive number');
    }
    const hasTitle = title !== undefined && title !== null;
    const nextTitle = hasTitle ? String(title).trim() : String(current?.title ?? '').trim();
    if (!nextTitle) throw new Error('updatePage requires title');
    const mode = bodyMode({ format, bodyFormat });
    const storage = mode === 'storage' ? String(body ?? '') : markdownToStorage(String(body ?? ''));
    const payload = {
      id,
      type: 'page',
      title: nextTitle,
      version: { number: expected + 1 },
      body: { storage: { value: storage, representation: 'storage' } },
    };
    if (space !== undefined && space !== null && String(space).trim()) {
      payload.space = { key: String(space).trim() };
    }
    const response = await this.send('put', `/rest/api/content/${encodeURIComponent(id)}`, { body: payload });
    const page = normalizePage(response.data ?? {}, this.account);
    const finalId = page.id ?? id;
    let finalLabels = page.labels;
    if (labels !== undefined && labels !== null) {
      let knownExisting;
      if (existingLabels !== undefined) knownExisting = existingLabels;
      else if (existingLabelsSnake !== undefined) knownExisting = existingLabelsSnake;
      else if (current) knownExisting = current.labels;
      else if (page.labels && page.labels.length) knownExisting = page.labels;
      else knownExisting = null;
      const result = await this.ensureLabels(finalId, labels, knownExisting);
      const wanted = normalizeLabels(labels);
      finalLabels = wanted.length || !knownExisting ? result.labels : normalizeLabels(knownExisting);
    } else if (current) {
      finalLabels = current.labels;
    } else if (!Array.isArray(finalLabels)) {
      finalLabels = [];
    }
    const finalBody = page.storage || storage;
    const finalVersion = page.version ?? (expected + 1);
    return {
      externalId: finalId,
      id: finalId,
      version: finalVersion,
      url: page.url ?? current?.url ?? null,
      title: page.title ?? nextTitle,
      labels: finalLabels ?? [],
      spaceKey: page.spaceKey ?? current?.spaceKey ?? null,
      body: finalBody,
      storage: finalBody,
      parentId: page.parentId ?? current?.parentId ?? null,
    };
  }
}

export function createConfluenceAdapter({ account, http, secret = null, now = Date.now }) {
  return new ConfluenceAdapter({ account, http, secret, now });
}
