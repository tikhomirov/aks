// Pure status/label/payload mapping between AKS and Jira (Server/DC, REST v2).
// No network access and no imports from the HTTP layer: everything here is
// trivially testable.

export const AKS_STATUSES = Object.freeze([
  'planned',
  'in_progress',
  'blocked',
  'done',
  'not_done',
  'cancelled',
]);

// Defaults from Reports/AKS-22.md §5.8.
export const DEFAULT_PUSH = Object.freeze({
  planned: 'To Do',
  in_progress: 'In Progress',
  blocked: 'Blocked',
  done: 'Done',
  not_done: 'Done',
  cancelled: 'Done',
});

export const DEFAULT_RESOLUTIONS = Object.freeze({
  done: 'Done',
  not_done: "Won't Do",
  cancelled: "Won't Do",
});

export const DEFAULT_PULL = Object.freeze({
  'To Do': 'planned',
  'In Progress': 'in_progress',
  Blocked: 'blocked',
  Done: 'done',
});

const CATEGORY_PULL = Object.freeze({
  new: 'planned',
  'to do': 'planned',
  indeterminate: 'in_progress',
  'in progress': 'in_progress',
  done: 'done',
});

export const ASSIGNEE_POLICIES = Object.freeze(['none', 'map', 'owner']);

const SUMMARY_LIMIT = 255;

// Accepts the tracker entry from .ai/integrations.yml, its `status` object,
// or the direct mapping itself.
function statusConfig(config) {
  if (!config || typeof config !== 'object') return {};
  if (config.status && typeof config.status === 'object') return config.status;
  return config;
}

function normalizeLabel(value) {
  return String(value ?? '')
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^\p{L}\p{N}._:-]+/gu, '')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function resolvePushStatus(config, aksStatus) {
  const status = String(aksStatus ?? '').trim().toLowerCase();
  if (!AKS_STATUSES.includes(status)) {
    throw new Error(`Unknown AKS status: ${status || '(none)'} (known: ${AKS_STATUSES.join(', ')})`);
  }
  const push = statusConfig(config).push ?? {};
  const configured = push[status];
  let target = null;
  let resolution = null;
  if (typeof configured === 'string') {
    target = configured;
  } else if (configured && typeof configured === 'object') {
    target = configured.status ?? configured.name ?? null;
    resolution = configured.resolution ?? null;
  }
  target ??= DEFAULT_PUSH[status];
  resolution ??= statusConfig(config).resolutions?.[status] ?? DEFAULT_RESOLUTIONS[status] ?? null;
  return { status: target, resolution };
}

export function resolvePullStatus(config, jiraStatusName, category = null, statusId = null) {
  const status = statusConfig(config);
  const pull = status.pull && typeof status.pull === 'object' && !Array.isArray(status.pull)
    ? status.pull
    : {};
  const id = String(statusId ?? '').trim();
  if (id) {
    const byId = status.pullById && typeof status.pullById === 'object' && !Array.isArray(status.pullById)
      ? status.pullById[id]
      : undefined;
    if (typeof byId === 'string' && byId.trim()) return byId.trim();
    const directId = pull[id];
    if (typeof directId === 'string' && directId.trim()) return directId.trim();
  }
  const name = String(jiraStatusName ?? '').trim();
  if (name) {
    const configured = pull[name] ?? pull[name.toLowerCase()];
    if (typeof configured === 'string' && configured.trim()) return configured.trim();
    const direct = DEFAULT_PULL[name] ?? DEFAULT_PULL[name.toLowerCase()];
    if (direct) return direct;
  }
  if (!name && !id) return null;
  const normalizedCategory = String(category ?? '').trim().toLowerCase();
  if (normalizedCategory && CATEGORY_PULL[normalizedCategory]) return CATEGORY_PULL[normalizedCategory];
  return null;
}

function fieldsConfig(config) {
  if (config && typeof config === 'object' && config.fields && typeof config.fields === 'object' && !Array.isArray(config.fields)) {
    return config.fields;
  }
  return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
}

export function normalizeJiraAssignee(value) {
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

// Resolves the Jira assignee object for push according to fields.assignee:
// none (default) omits assignee, map uses fields.assignee_map for task.assignee,
// owner uses fields.owner (a human responsible for the project). It never maps
// role/verifier automatically.
export function resolvePushAssignee(config, task = {}) {
  const fields = fieldsConfig(config);
  const policy = String(fields.assignee ?? 'none').trim().toLowerCase() || 'none';
  if (policy === 'none') return null;
  if (policy === 'owner') return normalizeJiraAssignee(fields.owner);
  if (policy === 'map') {
    const map = fields.assignee_map;
    if (!map || typeof map !== 'object' || Array.isArray(map)) return null;
    const raw = task?.assignee;
    if (raw === null || raw === undefined) return null;
    const key = String(raw).trim();
    if (!key || !Object.prototype.hasOwnProperty.call(map, key)) return null;
    return normalizeJiraAssignee(map[key]);
  }
  return null;
}

function transitionsMap(mapping) {
  if (!mapping || typeof mapping !== 'object') return {};
  if (mapping.transitions && typeof mapping.transitions === 'object') return mapping.transitions;
  if (mapping.status?.transitions && typeof mapping.status.transitions === 'object') {
    return mapping.status.transitions;
  }
  return mapping;
}

export function resolveTransitionId(mapping, ...keys) {
  const map = transitionsMap(mapping);
  for (const key of keys) {
    const value = map[String(key ?? '').trim()];
    if (value != null && value !== '') return String(value);
  }
  return null;
}

export function buildLabels({
  projectCode,
  taskNumber,
  tags = [],
  kind = null,
  role = null,
  extra = [],
} = {}) {
  const labels = [];
  const push = (value) => {
    const label = normalizeLabel(value);
    if (!label) return;
    if (labels.some((existing) => existing.toLowerCase() === label.toLowerCase())) return;
    labels.push(label);
  };
  push('aks');
  if (projectCode && taskNumber != null) push(`aks-${projectCode}-${taskNumber}`);
  for (const item of [...(extra ?? []), ...(tags ?? [])]) push(item);
  push(kind);
  push(role);
  return labels;
}

export function buildIssuePayload({ task = {}, config = {}, marker = null } = {}) {
  const id = String(task.id ?? '').trim();
  const [codeFromId, numberFromId] = id.split('-');
  const projectKey = config.project ?? config.projectKey ?? config.external_project_key ?? null;
  const projectCode = config.project_code ?? config.projectCode ?? codeFromId ?? null;
  const taskNumber = task.number ?? (numberFromId ? Number(numberFromId) : null);
  const summary = String(task.description ?? '').trim().slice(0, SUMMARY_LIMIT);
  if (!summary) throw new Error('buildIssuePayload requires a task description for the summary');
  const lines = [`AKS: ${id || '(unknown)'}`];
  if (task.status) lines.push(`Status: ${task.status}`);
  if (task.role) lines.push(`Role: ${task.role}`);
  const tags = (task.tags ?? []).filter(Boolean);
  if (tags.length) lines.push(`Tags: ${tags.join(', ')}`);
  if (marker && !lines.includes(String(marker).trim())) lines.push(String(marker).trim());
  return {
    projectKey,
    summary,
    description: lines.join('\n'),
    issueType: config.issue_type ?? config.issueType ?? 'Task',
    labels: buildLabels({
      projectCode,
      taskNumber,
      tags: task.tags,
      kind: task.kind,
      role: task.role,
      extra: config.labels,
    }),
  };
}

const JIRA_ERROR_HINTS = Object.freeze({
  400: 'bad request: check the issue fields (project key, issue type, summary, labels)',
  401: 'authentication failed: check the PAT in secret_ref and that it has not expired',
  403: 'access denied: the token has no permission for this project or issue',
  404: 'not found: check the issue key, project key or Jira base URL',
});

export function normalizeJiraError(error) {
  const status = Number(error?.status);
  const hint = JIRA_ERROR_HINTS[status];
  if (!hint) return error instanceof Error ? error : new Error(String(error));
  const detail = error?.message ? `: ${error.message}` : '';
  const normalized = new Error(`Jira ${hint} (HTTP ${status})${detail}`);
  normalized.name = 'JiraError';
  normalized.status = status;
  if (error?.code) normalized.code = error.code;
  if (error?.retryable !== undefined) normalized.retryable = error.retryable;
  if (error?.attempts !== undefined) normalized.attempts = error.attempts;
  if (error?.retryAfterMs !== undefined) normalized.retryAfterMs = error.retryAfterMs;
  return normalized;
}
