// Jira Server/Data Center adapter, REST API v2, plain text fields (no ADF).
// All HTTP goes through the shared client from ../http.mjs; no network logic
// lives here. Tests inject fetchImpl via the registry.

import { TrackerAdapter } from '../adapter.mjs';
import { redact } from '../../util.mjs';
import {
  AKS_STATUSES,
  normalizeJiraError,
  resolvePushStatus,
  resolveTransitionId,
} from '../mapping.mjs';

const SUMMARY_LIMIT = 255;
const DEFAULT_FIELDS = Object.freeze([
  'summary',
  'description',
  'status',
  'labels',
  'updated',
  'issuetype',
  'priority',
  'assignee',
  'resolution',
]);

function accountConfig(account) {
  try {
    const parsed = JSON.parse(account.config ?? '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function baseUrl(account) {
  return String(account?.base_url ?? '').replace(/\/+$/, '');
}

function browseUrl(account, key) {
  const base = baseUrl(account);
  return base ? `${base}/browse/${encodeURIComponent(key)}` : null;
}

function requireIssueKey(issueKey) {
  const key = String(issueKey ?? '').trim();
  if (!key) throw new Error('An issue key is required (issueKey)');
  return key;
}

function issuePath(key, suffix = '') {
  return `/rest/api/2/issue/${encodeURIComponent(key)}${suffix}`;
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
  const out = [];
  for (const item of list) {
    const label = normalizeLabel(item);
    if (!label || out.includes(label)) continue;
    out.push(label);
  }
  return out;
}

function fieldList(fields) {
  if (fields == null) return [...DEFAULT_FIELDS];
  const list = Array.isArray(fields) ? fields : [fields];
  const out = list.map((item) => String(item).trim()).filter(Boolean);
  return out.length ? out : [...DEFAULT_FIELDS];
}

function describeTransitions(transitions) {
  const described = transitions
    .map((transition) => `${transition.id} (${transition.name}) -> ${transition.to?.name ?? '?'}`)
    .join(', ');
  return described || 'none';
}

function matchTransitions(transitions, target) {
  const wanted = target.toLowerCase();
  const byStatus = transitions.filter((transition) => String(transition.to?.name ?? '').toLowerCase() === wanted);
  if (byStatus.length) return byStatus;
  return transitions.filter((transition) => String(transition.name ?? '').toLowerCase() === wanted);
}

function normalizeUser(user) {
  if (!user || typeof user !== 'object') return null;
  const name = user.name ?? null;
  const accountId = user.accountId ?? user.key ?? null;
  const identity = accountId ?? name ?? null;
  if (!identity && !name && !user.displayName) return null;
  return {
    identity: identity == null ? null : String(identity),
    name: name == null ? null : String(name),
    accountId: accountId == null ? null : String(accountId),
    displayName: user.displayName ?? null,
  };
}

function normalizeNamedRef(value) {
  if (!value || typeof value !== 'object') return null;
  const id = value.id == null ? null : String(value.id);
  const name = value.name ?? null;
  if (id === null && name === null) return null;
  return { id, name };
}

function normalizeIssue(data, account) {
  const fields = data.fields ?? {};
  const status = fields.status ?? {};
  const category = status.statusCategory?.name ?? status.statusCategory?.key ?? null;
  const categoryKey = status.statusCategory?.key ?? null;
  return {
    id: data.id == null ? null : String(data.id),
    key: data.key ?? null,
    summary: fields.summary ?? null,
    description: typeof fields.description === 'string' ? fields.description : '',
    status: {
      id: status.id == null ? null : String(status.id),
      name: status.name ?? null,
      category,
      categoryKey,
    },
    priority: normalizeNamedRef(fields.priority),
    assignee: normalizeUser(fields.assignee),
    resolution: normalizeNamedRef(fields.resolution),
    labels: Array.isArray(fields.labels) ? [...fields.labels] : [],
    updated: fields.updated ?? null,
    url: data.key ? browseUrl(account, data.key) : null,
  };
}

function normalizeComment(data, account, issueKey) {
  if (!data || typeof data !== 'object') throw new Error('Jira comment payload is invalid');
  const id = data.id == null ? null : String(data.id);
  const base = browseUrl(account, issueKey);
  return {
    id,
    issueKey,
    author: normalizeUser(data.author),
    body: typeof data.body === 'string' ? data.body : String(data.body ?? ''),
    created: data.created ?? null,
    updated: data.updated ?? null,
    url: base && id ? `${base}?focusedCommentId=${encodeURIComponent(id)}` : base,
  };
}

function assigneeField(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' || typeof value === 'number') {
    const name = String(value).trim();
    return name ? { name } : null;
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const key of ['name', 'id', 'key', 'accountId']) {
    const raw = value[key];
    if (raw !== null && raw !== undefined && String(raw).trim()) out[key] = String(raw).trim();
  }
  return Object.keys(out).length ? out : null;
}

export class JiraAdapter extends TrackerAdapter {
  constructor({ account, http, secret = null }) {
    super({ account, http });
    this.secret = secret;
  }

  get capabilities() {
    return ['issues', 'comments', 'statuses', 'labels', 'assignee', 'priority'];
  }

  get config() {
    return accountConfig(this.account);
  }

  async send(method, path, options = {}) {
    try {
      return await this.http[method](path, options);
    } catch (error) {
      const normalized = normalizeJiraError(error);
      const token = String(this.secret ?? '');
      let message = String(normalized.message ?? normalized);
      if (token.length >= 4) message = message.split(token).join('[REDACTED]');
      normalized.message = redact(message);
      throw normalized;
    }
  }

  async verify() {
    const response = await this.send('get', '/rest/api/2/myself');
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    return {
      deployment: this.config.deployment ?? 'server',
      apiVersion: '2',
      user: {
        name: data.name ?? data.accountId ?? null,
        displayName: data.displayName ?? null,
        emailAddress: data.emailAddress ?? null,
      },
    };
  }

  async resolveProject(external) {
    const key = String(external ?? '').trim();
    if (!key) throw new Error('resolveProject requires a project key');
    const response = await this.send('get', `/rest/api/2/project/${encodeURIComponent(key)}`);
    const data = response.data ?? {};
    return {
      id: data.id == null ? null : String(data.id),
      key: data.key ?? key,
      name: data.name ?? null,
    };
  }

  async getProjectStatuses({ projectKey } = {}) {
    const key = String(projectKey ?? '').trim();
    if (!key) throw new Error('getProjectStatuses requires projectKey');
    const response = await this.send('get', `/rest/api/2/project/${encodeURIComponent(key)}/statuses`);
    const issueTypes = Array.isArray(response.data) ? response.data : [];
    return issueTypes.map((type) => ({
      id: type?.id == null ? null : String(type.id),
      name: type?.name ?? null,
      statuses: Array.isArray(type?.statuses) ? type.statuses.map((status) => ({
        id: status?.id == null ? null : String(status.id),
        name: status?.name ?? null,
        category: status?.statusCategory?.name ?? null,
      })) : [],
    }));
  }

  async getTransitions({ issueKey } = {}) {
    const key = requireIssueKey(issueKey);
    const response = await this.send('get', issuePath(key, '/transitions'));
    const transitions = Array.isArray(response.data?.transitions) ? response.data.transitions : [];
    return transitions.map((transition) => ({
      id: transition?.id == null ? null : String(transition.id),
      name: transition?.name ?? null,
      to: transition?.to
        ? { id: transition.to.id == null ? null : String(transition.to.id), name: transition.to.name ?? null }
        : null,
    }));
  }

  async createIssue({
    projectKey,
    summary,
    description = '',
    issueType = 'Task',
    labels = [],
    priority = null,
    assignee = null,
    marker = null,
  } = {}) {
    const project = String(projectKey ?? '').trim();
    if (!project) throw new Error('createIssue requires projectKey');
    const title = String(summary ?? '').trim().slice(0, SUMMARY_LIMIT);
    if (!title) throw new Error('createIssue requires summary');
    const fields = {
      project: { key: project },
      summary: title,
      issuetype: { name: String(issueType || 'Task') },
    };
    let text = String(description ?? '');
    const tag = marker == null ? null : String(marker).trim();
    if (tag && !text.includes(tag)) text = text ? `${text}\n\n${tag}` : tag;
    if (text) fields.description = text;
    const cleanLabels = normalizeLabels(labels);
    if (cleanLabels.length) fields.labels = cleanLabels;
    if (priority) {
      fields.priority = /^\d+$/.test(String(priority)) ? { id: String(priority) } : { name: String(priority) };
    }
    const assigneeValue = assigneeField(assignee);
    if (assigneeValue) fields.assignee = assigneeValue;

    const response = await this.send('post', '/rest/api/2/issue', { body: { fields } });
    const data = response.data ?? {};
    if (!data.key) throw new Error('Jira createIssue response did not include a key');
    return {
      externalId: data.id == null ? null : String(data.id),
      key: data.key,
      url: browseUrl(this.account, data.key),
      version: null,
    };
  }

  async updateIssue({ issueKey, summary, labels, assignee } = {}) {
    const key = requireIssueKey(issueKey);
    const fields = {};
    if (summary !== undefined) fields.summary = String(summary ?? '').trim().slice(0, SUMMARY_LIMIT);
    if (labels !== undefined) fields.labels = normalizeLabels(labels);
    const assigneeValue = assigneeField(assignee);
    if (assigneeValue) fields.assignee = assigneeValue;
    if (!Object.keys(fields).length) {
      throw new Error('updateIssue requires at least one field: summary, labels or assignee');
    }
    await this.send('put', issuePath(key), { body: { fields } });
    return { key, url: browseUrl(this.account, key), version: null };
  }

  async transitionIssue({ issueKey, status, transitionId = null, mapping = null } = {}) {
    const key = requireIssueKey(issueKey);
    const rawStatus = String(status ?? '').trim();
    const wantedId = transitionId != null ? String(transitionId)
      : resolveTransitionId(mapping, rawStatus) ?? null;
    const rawStatusLower = rawStatus.toLowerCase();
    const isAksStatus = AKS_STATUSES.includes(rawStatusLower);
    const resolved = isAksStatus ? resolvePushStatus(mapping, rawStatus) : { status: rawStatus, resolution: null };
    const target = isAksStatus ? resolved.status : rawStatus;
    const mappedId = wantedId ?? resolveTransitionId(mapping, target);

    const list = await this.send('get', issuePath(key, '/transitions'));
    const transitions = Array.isArray(list.data?.transitions) ? list.data.transitions : [];
    let chosen;
    if (mappedId) {
      chosen = transitions.find((transition) => String(transition.id) === String(mappedId));
      if (!chosen) {
        throw new Error(`Transition ${mappedId} is not available for ${key}. Available: ${describeTransitions(transitions)}`);
      }
    } else {
      if (!target) throw new Error('transitionIssue requires status or transitionId');
      const matches = matchTransitions(transitions, target);
      if (matches.length === 0) {
        throw new Error(`No transition to "${target}" is available for ${key}. Available: ${describeTransitions(transitions)}`);
      }
      if (matches.length > 1) {
        const options = matches.map((transition) => transition.id).join(', ');
        throw new Error(`Transition to "${target}" is ambiguous for ${key}: ids ${options}. Pass transitionId or configure status.transitions.`);
      }
      chosen = matches[0];
    }

    const body = { transition: { id: String(chosen.id) } };
    if (resolved.resolution) body.fields = { resolution: { name: resolved.resolution } };
    await this.send('post', issuePath(key, '/transitions'), { body });
    return {
      id: String(chosen.id),
      name: chosen.name ?? null,
      to: chosen.to
        ? { id: chosen.to.id == null ? null : String(chosen.to.id), name: chosen.to.name ?? null }
        : null,
    };
  }

  async addComment({ issueKey, body, marker = null } = {}) {
    const key = requireIssueKey(issueKey);
    let text = String(body ?? '').trim();
    if (!text) throw new Error('addComment requires body');
    const tag = marker == null ? null : String(marker).trim();
    if (tag && !text.includes(tag)) text = `${text}\n\n${tag}`;
    const response = await this.send('post', issuePath(key, '/comment'), { body: { body: text } });
    const data = response.data ?? {};
    return {
      id: data.id == null ? null : String(data.id),
      created: data.created ?? null,
      body: data.body ?? text,
    };
  }

  async listComments({ issueKey, startAt = 0, maxResults = 50 } = {}) {
    const key = requireIssueKey(issueKey);
    const start = Math.max(0, Math.floor(Number(startAt) || 0));
    const max = Math.max(1, Math.floor(Number(maxResults) || 50));
    const query = new URLSearchParams({
      startAt: String(start),
      maxResults: String(max),
    });
    const response = await this.send('get', `${issuePath(key, '/comment')}?${query}`);
    const data = response.data && typeof response.data === 'object' ? response.data : {};
    if (!Array.isArray(data.comments)) {
      throw new Error('Jira comments response did not include a comments array');
    }
    return {
      comments: data.comments.map((comment) => normalizeComment(comment, this.account, key)),
      total: Number(data.total ?? data.comments.length),
      startAt: Number(data.startAt ?? start),
      maxResults: Number(data.maxResults ?? max),
    };
  }

  async getIssue({ issueKey, fields = null } = {}) {
    const key = requireIssueKey(issueKey);
    const query = new URLSearchParams({ fields: fieldList(fields).join(',') });
    const response = await this.send('get', `${issuePath(key)}?${query}`);
    return normalizeIssue(response.data ?? {}, this.account);
  }

  async searchIssues({ jql, limit = 50, startAt = 0, fields = null } = {}) {
    const text = String(jql ?? '').trim();
    if (!text) throw new Error('searchIssues requires jql');
    const maxResults = Math.max(1, Math.floor(Number(limit) || 50));
    const start = Math.max(0, Math.floor(Number(startAt) || 0));
    const params = new URLSearchParams({
      jql: text,
      startAt: String(start),
      maxResults: String(maxResults),
      fields: fieldList(fields).join(','),
    });
    const response = await this.send('get', `/rest/api/2/search?${params}`);
    const data = response.data ?? {};
    return {
      issues: Array.isArray(data.issues) ? data.issues.map((issue) => normalizeIssue(issue, this.account)) : [],
      total: Number(data.total ?? 0),
      startAt: Number(data.startAt ?? start),
      maxResults: Number(data.maxResults ?? maxResults),
    };
  }
}

export function createJiraAdapter({ account, http, secret = null }) {
  return new JiraAdapter({ account, http, secret });
}
