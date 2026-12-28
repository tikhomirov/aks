import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from '../../../../vendor/yaml/dist/index.js';
import { transaction } from '../../db.mjs';
import { enqueueTrackerEvent } from '../../integrations/outbox.mjs';
import { currentProject, projectById } from '../projects/index.mjs';
import {
  artifactSnapshot,
  executeCommand,
  publicEnvironment,
  redFailureIsEnvironment,
  redReasonMatches,
} from '../quality/evidence.mjs';
import { blockingDecisionMessages, openBlockingDecisions } from '../governance/index.mjs';
import { hashText, now, parseId, redact, withFileLock, writeFileAtomic } from '../../util.mjs';

export const TASK_STATUSES = {
  planned: 'planned',
  in_progress: 'in progress',
  blocked: 'blocked',
  done: 'done',
  not_done: 'not done',
  cancelled: 'cancelled',
};

export const TASK_TRANSITIONS = {
  planned: ['in_progress', 'cancelled'],
  in_progress: ['blocked', 'done', 'not_done', 'cancelled'],
  blocked: ['in_progress', 'done', 'not_done', 'cancelled'],
  done: [],
  not_done: [],
  cancelled: [],
};

export const DESCRIPTION_LIMIT = 100;
export const DEFAULT_PASS_SCORE = 5;
export const REPAIR_LIMIT = 3;
export const DEFAULT_DOR_FIELDS = ['acceptance_criteria', 'test_plan', 'dependencies', 'constraints'];
import { defaults as assistantDefaults } from '../assistants/index.mjs';
export const TASK_ROLES = [...Object.keys(assistantDefaults.roles), 'human'];
export const TASK_KINDS = ['code', 'docs', 'non-code'];
export const TEST_TYPES = ['unit', 'integration', 'e2e', 'contract'];
export const DEFAULT_TEST_TYPE = 'unit';
export const DEFAULT_CHECK_STATUSES = ['passed', 'failed'];

export const QUALITY_LEVEL_RULES = {
  1: { coverage_min: 80, mutation_score_min: 60, require_test_types: ['unit'], extra_gates: [] },
  2: {
    coverage_min: 85,
    mutation_score_min: 70,
    require_test_types: ['unit', 'integration'],
    extra_gates: ['mutation_score', 'checks_passed', 'test_types'],
  },
  3: {
    coverage_min: 90,
    mutation_score_min: 80,
    require_test_types: ['unit', 'integration', 'contract'],
    extra_gates: ['mutation_score', 'checks_passed', 'test_types'],
  },
};

export function normalizeTestType(value, fallback = DEFAULT_TEST_TYPE) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  const aliases = { u: 'unit', int: 'integration', integration_test: 'integration', e2e: 'e2e', contract: 'contract' };
  const type = aliases[raw] ?? raw;
  if (!TEST_TYPES.includes(type)) {
    throw new Error(`Unknown test type: ${value}. Allowed: ${TEST_TYPES.join(', ')}`);
  }
  return type;
}

function qualityLevelRules(level) {
  const number = Number(level);
  const clamped = Number.isFinite(number) ? Math.max(1, Math.min(3, Math.trunc(number))) : 1;
  return QUALITY_LEVEL_RULES[clamped];
}

function normalizeNameList(value, { maxLength = 40 } = {}) {
  const raw = Array.isArray(value) ? value : String(value ?? '').split(/[,\s]+/);
  return [...new Set(raw
    .map((item) => String(item).trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '_').replace(/^_+|_+$/g, ''))
    .filter((item) => item.length > 0 && item.length <= maxLength))];
}

function normalizeChecks(value) {
  const entries = [];
  const add = (name, rawValue) => {
    const key = normalizeNameList(name)[0];
    if (!key) return;
    let command = null;
    let required = true;
    if (typeof rawValue === 'string') {
      command = rawValue.trim() || null;
    } else if (rawValue && typeof rawValue === 'object' && !Array.isArray(rawValue)) {
      if (rawValue.command !== undefined && rawValue.command !== null) command = String(rawValue.command).trim() || null;
      if (rawValue.required === false) required = false;
    }
    const existing = entries.find((entry) => entry.name === key);
    if (existing) {
      if (command) existing.command = command;
      existing.required = required;
      return;
    }
    entries.push({ name: key, command, required });
  };
  if (Array.isArray(value)) {
    for (const item of value) {
      if (typeof item === 'string') add(item, null);
      else if (item && typeof item === 'object' && !Array.isArray(item)) {
        add(item.name ?? item.check ?? item.id, item);
      }
    }
  } else if (value && typeof value === 'object') {
    for (const [name, rawValue] of Object.entries(value)) add(name, rawValue);
  }
  return entries;
}

export function normalizeRole(value) {
  if (value === undefined || value === null) return null;
  const role = String(value).trim().toLowerCase();
  if (!role) return null;
  if (role.length > 40 || !/^[a-z][a-z0-9-]*$/.test(role)) throw new Error(`Invalid task role: ${value}`);
  return role;
}

export function normalizeAssignee(value) {
  if (value === undefined || value === null) return null;
  const assignee = String(value).trim();
  if (!assignee) return null;
  if (assignee.length > 120) throw new Error('Task assignee is too long (max 120 characters)');
  return assignee;
}

export function normalizeKind(value) {
  if (value === undefined || value === null) return null;
  const kind = String(value).trim().toLowerCase();
  if (!kind) return null;
  if (!TASK_KINDS.includes(kind)) throw new Error(`Unknown task kind: ${value}. Allowed: ${TASK_KINDS.join(', ')}`);
  return kind;
}

const DEFAULT_TDD = {
  enabled: true,
  required: true,
  applies_to: ['code'],
  failing_test_exists: true,
  tests_pass: true,
  mutation_score_min: 60,
  min_adherence: 0.8,
  penalties: { failing_test_exists: 2, tests_pass: 3, mutation_score: 1 },
};

const DEFAULT_DOR = {
  enabled: true,
  applies_to: ['code'],
  required: DEFAULT_DOR_FIELDS,
};

const DEFAULT_DOD = {
  enabled: true,
  applies_to: ['code'],
  require_tests: true,
  coverage_min: 80,
  require_report: true,
  require_verifier: true,
  require_test_types: [],
  require_mutation: false,
};

export function isFinalStatus(status) {
  return ['done', 'not_done', 'cancelled'].includes(status);
}

export function normalizeDescription(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

export function validateDescription(value) {
  const description = normalizeDescription(value);
  if (!description) throw new Error('Task description is required: aks task start "short description"');
  if (description.length > DESCRIPTION_LIMIT) {
    throw new Error(`Task description is longer than ${DESCRIPTION_LIMIT} characters (${description.length}). Shorten to one line.`);
  }
  return description;
}

export function taskProject(db, { cwd = process.cwd(), project = null } = {}) {
  const found = project ? projectById(db, project) : currentProject(db, { cwd, create: false });
  if (!found) throw new Error('Project not registered. First: aks project init --code ABC');
  if (!found.code) throw new Error(`Project ${found.name} has no code. Run: aks project init --code ABC`);
  return found;
}

function parseJson(value, fallback) {
  if (Array.isArray(value) || (value && typeof value === 'object')) return value;
  try {
    const parsed = JSON.parse(value ?? '');
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

export function normalizeTags(value) {
  const raw = Array.isArray(value)
    ? value
    : String(value ?? '').split(/[,\s]+/);
  return [...new Set(raw
    .map((tag) => String(tag).trim().toLowerCase())
    .filter((tag) => tag.length > 0 && tag.length <= 40 && /^[a-z0-9_-]+$/.test(tag)))];
}

export function taskTags(task) {
  return normalizeTags(parseJson(task?.tags, []));
}

export function taskDor(task) {
  const parsed = parseJson(task?.dor, {});
  return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function findTask(db, project, taskId) {
  const id = String(taskId ?? '').trim().toUpperCase();
  if (!/^[A-Z]{3}-\d+$/.test(id)) throw new Error(`Need task ID like ${project.code}-1 (got: ${taskId ?? '—'})`);
  const task = db.prepare('SELECT * FROM tasks WHERE id = ? AND project_id = ?').get(id, project.id);
  if (!task) throw new Error(`Task not found: ${id}`);
  return task;
}

function recordEvent(db, task, action, { from = null, to = null, score = null, note = null, origin = 'local' } = {}) {
  const info = db.prepare('INSERT INTO task_events(task_id, action, from_status, to_status, score, note, origin, created_at) VALUES(?,?,?,?,?,?,?,?)')
    .run(task.id, action, from, to, score, note, origin, now());
  enqueueTrackerEvent(db, task, action, {
    from,
    to,
    score,
    note,
    origin,
    eventId: Number(info.lastInsertRowid),
  });
}

// Apply tracker-originated changes directly without DoR/TDD/DoD gates and
// without enqueueing outbox echo operations (origin='remote' is suppressed in
// enqueueTrackerEvent). The caller (pull/conflict resolution) is responsible
// for gate protection on closing statuses.
export function applyRemoteTaskUpdate(db, taskId, {
  description = undefined,
  status = undefined,
  note = null,
  timestamp = null,
} = {}) {
  const id = String(taskId ?? '').trim();
  if (!id) throw new Error('applyRemoteTaskUpdate requires taskId');
  return transaction(db, () => {
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (!task) throw new Error(`Task not found: ${id}`);
    const ts = timestamp === null || timestamp === undefined ? now() : Number(timestamp);
    const sets = [];
    const params = [];
    let descriptionChanged = false;
    let statusChanged = false;

    if (description !== undefined) {
      const text = normalizeDescription(description);
      if (!text) throw new Error(`Cannot apply empty description to task ${id}`);
      if (text !== task.description) {
        descriptionChanged = true;
        sets.push('description = ?');
        params.push(text);
      }
    }
    if (status !== undefined && status !== null) {
      const nextStatus = String(status).trim();
      if (!TASK_STATUSES[nextStatus]) {
        throw new Error(`Unknown task status: ${nextStatus}. Allowed: ${Object.keys(TASK_STATUSES).join(', ')}`);
      }
      if (nextStatus !== task.status) {
        statusChanged = true;
        sets.push('status = ?');
        params.push(nextStatus);
        sets.push('closed_at = ?');
        params.push(isFinalStatus(nextStatus) ? ts : null);
      }
    }
    if (!descriptionChanged && !statusChanged) return task;
    sets.push('updated_at = ?', 'revision = revision + 1');
    params.push(ts, id);
    db.prepare(`UPDATE tasks SET ${sets.join(', ')} WHERE id = ?`).run(...params);
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    if (statusChanged) {
      recordEvent(db, updated, `status:${updated.status}`, {
        from: task.status,
        to: updated.status,
        note,
        origin: 'remote',
      });
    }
    if (descriptionChanged) {
      recordEvent(db, updated, 'updated', {
        note: note ?? 'description from tracker',
        origin: 'remote',
      });
    }
    return updated;
  });
}

function normalizeSection(raw, defaults) {
  const value = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const merged = { ...defaults, ...value };
  if (value.penalties && typeof value.penalties === 'object') {
    merged.penalties = { ...defaults.penalties, ...value.penalties };
  }
  if (value.required) {
    merged.required = (Array.isArray(value.required) ? value.required : String(value.required).split(/[,\s]+/))
      .map((item) => String(item).trim().toLowerCase())
      .filter(Boolean);
  }
  for (const key of ['applies_to', 'appliesTo']) {
    if (value[key] !== undefined) {
      merged.applies_to = (Array.isArray(value[key]) ? value[key] : String(value[key]).split(/[,\s]+/))
        .map((item) => String(item).trim().toLowerCase())
        .filter(Boolean);
    }
  }
  return merged;
}

function sectionApplies(config, tags) {
  if (config.enforce === true) return true;
  if (config.enforce === false) return false;
  const applies = Array.isArray(config.applies_to) ? config.applies_to : ['code'];
  if (applies.includes('*') || applies.includes('all')) return true;
  return applies.some((tag) => tags.includes(String(tag).toLowerCase()));
}

export function descriptionRequiresTdd(description) {
  return /\btdd\s*:\s*required\b/i.test(String(description ?? ''));
}

export function tddRequiredFor(quality, tags, explicit = undefined, description = null) {
  if (explicit === false) return false;
  if (explicit === true) return true;
  if (descriptionRequiresTdd(description)) return true;
  if (tags.includes('tdd')) return true;
  if (quality?.tdd?.enabled === false || quality?.tdd?.required === false) return false;
  return sectionApplies(quality?.tdd ?? DEFAULT_TDD, tags);
}

export function dorRequiredFor(quality, tags, explicit = undefined) {
  if (explicit === false) return false;
  if (explicit === true) return true;
  if (!quality?.dor?.configured && quality?.dor?.enforce !== true) return false;
  if (quality?.dor?.enabled === false) return false;
  return sectionApplies(quality.dor, tags);
}

export function dodRequiredFor(quality, tags) {
  if (!quality?.dod?.configured && quality?.dod?.enforce !== true) return false;
  if (quality?.dod?.enabled === false) return false;
  return sectionApplies(quality.dod, tags);
}

function emptyQuality(file, { exists = false, level = 1, pass = DEFAULT_PASS_SCORE, max = 10 } = {}) {
  return {
    file,
    level,
    pass,
    max,
    groups: [],
    repair_limit: REPAIR_LIMIT,
    tdd: { ...DEFAULT_TDD, penalties: { ...DEFAULT_TDD.penalties }, configured: false },
    dor: { ...DEFAULT_DOR, required: [...DEFAULT_DOR_FIELDS], configured: false },
    dod: { ...DEFAULT_DOD, require_test_types: [], configured: false },
    checks: [],
    quality_gates: null,
    human_review_required_for: [],
    security_checks_required_for: [],
    security_checks: [],
    missing: ['tdd', 'test', 'dor', 'dod', 'quality_gates', 'human_review_required_for', 'checks', 'security_checks_required_for', 'security_checks'],
    exists,
  };
}

export function qualitySettings(root) {
  const ymlFile = root ? path.join(root, '.ai', 'quality.yml') : null;
  const mdFile = root ? path.join(root, '.ai', 'quality.md') : null;
  let file = ymlFile ?? path.join('.ai', 'quality.yml');
  let text = '';
  let exists = false;
  const expectedSections = [
    'tdd', 'test', 'dor', 'dod', 'quality_gates', 'human_review_required_for',
    'checks', 'security_checks_required_for', 'security_checks',
  ];
  if (ymlFile) {
    try {
      text = fs.readFileSync(ymlFile, 'utf8');
      exists = true;
    } catch {
      try {
        text = fs.readFileSync(mdFile, 'utf8');
        file = mdFile;
        exists = true;
      } catch {
        exists = false;
      }
    }
  }
  if (exists && file === ymlFile) {
    const parsed = parseYaml(text) ?? {};
    const rawLevel = Number(parsed.quality_level ?? parsed.qualityLevel ?? 1);
    const level = Number.isFinite(rawLevel) ? Math.max(1, Math.trunc(rawLevel)) : 1;
    const rules = qualityLevelRules(level);
    const testSection = parsed.test && typeof parsed.test === 'object' ? parsed.test : {};
    const rawTdd = parsed.tdd && typeof parsed.tdd === 'object' ? { ...parsed.tdd } : {};
    if (rawTdd.mutation_score_min === undefined && testSection.mutation_score !== undefined) {
      rawTdd.mutation_score_min = testSection.mutation_score;
    }
    const tdd = normalizeSection(rawTdd, { ...DEFAULT_TDD, mutation_score_min: rules.mutation_score_min });
    tdd.mutation_score_min = Math.max(Number(tdd.mutation_score_min ?? 0), rules.mutation_score_min);
    tdd.configured = Boolean(parsed.tdd && typeof parsed.tdd === 'object');
    const dor = normalizeSection(parsed.dor, DEFAULT_DOR);
    dor.configured = Boolean(parsed.dor && typeof parsed.dor === 'object');
    const rawDodSource = parsed.dod ?? parsed.definition_of_done;
    const rawDod = rawDodSource && typeof rawDodSource === 'object' ? { ...rawDodSource } : {};
    if (rawDod.coverage_min === undefined && testSection.coverage !== undefined) {
      rawDod.coverage_min = testSection.coverage;
    }
    const dod = normalizeSection(rawDod, {
      ...DEFAULT_DOD,
      coverage_min: rules.coverage_min,
      require_test_types: [...rules.require_test_types],
    });
    dod.coverage_min = Math.max(Number(dod.coverage_min ?? 0), rules.coverage_min);
    const configuredTypes = normalizeNameList(rawDod.require_test_types ?? []).map((item) => normalizeTestType(item));
    dod.require_test_types = [...new Set([...rules.require_test_types, ...configuredTypes])];
    dod.configured = Boolean(rawDodSource && typeof rawDodSource === 'object');
    const rawGates = parsed.quality_gates ?? rawDod.checks;
    let quality_gates = rawGates === undefined || rawGates === null
      ? null
      : [...new Set((Array.isArray(rawGates) ? rawGates : String(rawGates).split(/[,\s]+/))
        .map((item) => String(item).trim().toLowerCase())
        .filter(Boolean))];
    if (quality_gates) quality_gates = [...new Set([...quality_gates, ...rules.extra_gates])];
    if (dod.require_verifier === undefined && quality_gates?.includes('verifier')) dod.require_verifier = true;
    const rawReview = parsed.human_review_required_for ?? parsed.review?.human_required ?? [];
    const human_review_required_for = normalizeNameList(rawReview);
    const checks = normalizeChecks(parsed.checks ?? parsed.quality_checks);
    const security_checks_required_for = normalizeNameList(parsed.security_checks_required_for ?? []);
    const security_checks = normalizeNameList(parsed.security_checks ?? []);
    const rawRepairLimit = Number(parsed.repair_limit ?? REPAIR_LIMIT);
    const repair_limit = Number.isFinite(rawRepairLimit)
      ? Math.max(1, Math.min(20, Math.trunc(rawRepairLimit)))
      : REPAIR_LIMIT;
    const missing = expectedSections.filter((key) => {
      if (key === 'dod') return parsed.dod === undefined && parsed.definition_of_done === undefined;
      if (key === 'human_review_required_for') {
        return parsed.human_review_required_for === undefined && parsed.review?.human_required === undefined;
      }
      if (key === 'checks') return parsed.checks === undefined && parsed.quality_checks === undefined;
      return parsed[key] === undefined;
    });
    return {
      file,
      level,
      pass: Number(parsed.pass ?? DEFAULT_PASS_SCORE),
      max: Number(parsed.max ?? 10),
      groups: Array.isArray(parsed.groups) ? parsed.groups : [],
      repair_limit,
      tdd,
      dor,
      dod,
      checks,
      quality_gates,
      human_review_required_for,
      security_checks_required_for,
      security_checks,
      missing,
      exists: true,
    };
  }
  if (exists) {
    // Legacy quality.md fallback.
    const level = Number(text.match(/^quality-level:\s*(\d+)/m)?.[1] ?? 1);
    const pass = Number(text.match(/^pass:\s*(\d+)/m)?.[1] ?? DEFAULT_PASS_SCORE);
    const max = Number(text.match(/^max:\s*(\d+)/m)?.[1] ?? 10);
    return emptyQuality(file, { exists: true, level, pass, max });
  }
  return emptyQuality(file);
}

export function defaultGatingEnabled(quality) {
  if (quality?.tdd?.enabled === false || quality?.tdd?.required === false) return false;
  return true;
}

const GATING_OPT_OUT_TAGS = new Set(['docs', 'doc', 'non-code', 'noncode']);

export function projectPathError(project) {
  return new Error(`AKS project ${project.id} has no path. Bind BB project source path or run aks project init --code ${project.code ?? 'ABC'} in the project directory.`);
}

function requireProjectPath(project) {
  if (!project.path) throw projectPathError(project);
  return project.path;
}

function requireQualityProjectPath(project) {
  if (!project.path && project.code) throw projectPathError(project);
}

export function tddStatus(db, task, quality = null, projectOverride = null) {
  const config = quality ?? qualitySettings(null);
  const tags = taskTags(task);
  const project = projectOverride ?? db.prepare('SELECT * FROM projects WHERE id = ?').get(task.project_id) ?? null;
  let artifact = null;
  if (project) {
    try { artifact = artifactSnapshot(project); } catch { artifact = null; }
  }
  const artifactId = artifact?.id ?? null;
  const epoch = Number(task.evidence_epoch ?? 0);
  const legacyTests = db.prepare('SELECT * FROM task_tests WHERE task_id = ? ORDER BY id').all(task.id);
  const repairs = db.prepare('SELECT * FROM test_repairs WHERE task_id = ? ORDER BY attempt, id').all(task.id);
  let checkRows = [];
  try {
    checkRows = db.prepare('SELECT * FROM task_checks WHERE task_id = ? ORDER BY name').all(task.id);
  } catch { /* older database opened read-only */ }
  let runs = [];
  try {
    runs = db.prepare('SELECT * FROM task_runs WHERE task_id = ? ORDER BY id').all(task.id);
  } catch { /* older database opened read-only */ }
  const epochRuns = runs.filter((run) => Number(run.epoch ?? 0) === epoch);
  const verifications = db.prepare('SELECT * FROM task_verifications WHERE task_id = ? ORDER BY id DESC').all(task.id);
  const currentVerification = (role) => verifications.find((row) => (
    row.role === role
    && Number(row.epoch ?? 0) === epoch
    && (row.artifact_id ?? null) === artifactId
  )) ?? null;
  const verification = currentVerification('verifier');
  const humanReview = currentVerification('human');
  const storedRequired = task.tdd_required;
  const required = storedRequired === null || storedRequired === undefined
    ? tddRequiredFor(config, tags, undefined, task.description)
    : Boolean(storedRequired);

  const testRuns = epochRuns.filter((run) => run.kind === 'test');
  const testNames = new Set([...legacyTests.map((entry) => entry.name), ...testRuns.map((run) => run.name)]);
  const tests = [...testNames].map((name) => {
    const legacy = legacyTests.find((entry) => entry.name === name) ?? null;
    const nameRuns = testRuns.filter((run) => run.name === name);
    const latest = nameRuns[nameRuns.length - 1] ?? null;
    const currentGreen = latest
      && latest.expected === 'pass'
      && latest.status === 'passed'
      && Number(latest.env_ok) === 1
      && artifactId !== null
      && latest.artifact_id === artifactId
      ? latest
      : null;
    const validRed = nameRuns.filter((run) => (
      run.expected === 'fail'
      && run.status === 'failed'
      && Number(run.reason_ok) === 1
      && Number(run.env_ok) === 1
    )).pop() ?? null;
    let status = 'unverified';
    if (currentGreen) status = 'passing';
    else if (latest?.expected === 'fail' && latest.status === 'failed') status = 'failing';
    else if (latest?.status === 'failed') status = 'failing';
    else if (latest) status = 'stale';
    else if (legacy?.status === 'passing') status = 'unverified';
    else if (legacy?.status === 'failing') status = 'failing';
    return {
      name,
      type: latest?.type || legacy?.type || DEFAULT_TEST_TYPE,
      status,
      verified: Boolean(currentGreen),
      ever_failed: Boolean(validRed || Number(legacy?.ever_failed ?? 0) === 1),
      red_verified: Boolean(validRed),
      run_id: latest?.run_id ?? null,
      artifact_id: latest?.artifact_id ?? null,
      updated_at: latest?.created_at ?? legacy?.updated_at ?? null,
    };
  });
  const failingTest = tests.some((entry) => entry.status === 'failing');
  const failing_test_exists = tests.some((entry) => entry.red_verified);
  const tests_pass = tests.length > 0 && tests.every((entry) => entry.verified && entry.status === 'passing');
  const mutation_score = task.mutation_score === null || task.mutation_score === undefined ? null : Number(task.mutation_score);
  const mutationMin = Number(config.tdd?.mutation_score_min ?? 60);
  const mutationOk = mutation_score === null || mutation_score >= mutationMin;
  const checkRuns = epochRuns.filter((run) => run.kind === 'check');
  const currentCheckRun = (name) => {
    const latest = checkRuns.filter((run) => run.name === name).pop() ?? null;
    if (!latest) return null;
    return latest.expected === 'pass'
      && latest.status === 'passed'
      && Number(latest.env_ok) === 1
      && artifactId !== null
      && latest.artifact_id === artifactId
      ? latest
      : null;
  };
  const checkRowsByName = new Map(checkRows.map((row) => [row.name, row]));
  const requiredChecks = (config.checks ?? []).filter((entry) => entry.required !== false);
  const securityRequired = tags.some((tag) => (config.security_checks_required_for ?? []).includes(tag));
  const requiredSecurityChecks = securityRequired ? (config.security_checks ?? []) : [];
  const requiredCheckNames = [...new Set([...requiredChecks.map((entry) => entry.name), ...requiredSecurityChecks])];
  const checkNames = [...new Set([...requiredCheckNames, ...checkRows.map((row) => row.name), ...checkRuns.map((run) => run.name)])];
  const checks = checkNames.map((name) => {
    const row = checkRowsByName.get(name);
    const run = currentCheckRun(name);
    const latestRun = checkRuns.filter((entry) => entry.name === name).pop() ?? null;
    const configEntry = requiredChecks.find((entry) => entry.name === name);
    return {
      name,
      status: run ? 'passed' : (latestRun?.status === 'failed' ? 'failed' : (row?.status === 'failed' ? 'failed' : (row ? 'unverified' : 'missing'))),
      verified: Boolean(run),
      command: latestRun?.command ?? row?.command ?? configEntry?.command ?? null,
      output: latestRun?.output_excerpt ?? row?.output ?? null,
      run_id: run?.run_id ?? latestRun?.run_id ?? null,
      artifact_id: latestRun?.artifact_id ?? null,
      required: requiredCheckNames.includes(name),
      updated_at: latestRun?.created_at ?? row?.updated_at ?? null,
    };
  });
  const checks_passed = requiredCheckNames.every((name) => Boolean(currentCheckRun(name)));
  const required_test_types = Array.isArray(config.dod?.require_test_types) ? config.dod.require_test_types : [];
  const test_types = [...new Set(tests.map((entry) => entry.type || DEFAULT_TEST_TYPE))];
  const missing_test_types = required_test_types.filter(
    (type) => !tests.some((entry) => (entry.type || DEFAULT_TEST_TYPE) === type && entry.verified && entry.status === 'passing'),
  );
  const issues = [];
  if (required) {
    if (!failing_test_exists) issues.push('failing_test_exists: no verified failing run recorded');
    if (!tests_pass) issues.push('tests_pass: tests are missing, unverified, or not all passing on the current artifact');
  }
  if (required && mutation_score !== null && !mutationOk) {
    issues.push(`mutation_score: ${mutation_score} < ${mutationMin}`);
  }
  const checksConfigured = requiredCheckNames.length > 0;
  if (required && checksConfigured && !checks_passed) {
    const failing = checks.filter((entry) => entry.required && entry.status !== 'passed')
      .map((entry) => `${entry.name}=${entry.status}`);
    issues.push(`checks_passed: ${failing.join(', ')}`);
  }
  if (required && missing_test_types.length) {
    issues.push(`test_types: no passing tests of type ${missing_test_types.join(', ')}`);
  }
  const penalties = config.tdd?.penalties ?? DEFAULT_TDD.penalties;
  let score_penalty = 0;
  if (required) {
    if (!failing_test_exists) score_penalty += Number(penalties.failing_test_exists ?? 2);
    if (!tests_pass) score_penalty += Number(penalties.tests_pass ?? 3);
    if (mutation_score !== null && !mutationOk) score_penalty += Number(penalties.mutation_score ?? 1);
  }
  const baseScore = task.score === null || task.score === undefined ? Number(config.max ?? 10) : Number(task.score);
  return {
    task_id: task.id,
    artifact_id: artifactId,
    evidence_epoch: epoch,
    required,
    failing_test_exists,
    failing_test_present: failingTest,
    tests_pass,
    mutation_score,
    mutation_score_min: mutationMin,
    coverage_percent: task.coverage_percent === null || task.coverage_percent === undefined ? null : Number(task.coverage_percent),
    repair_attempts: Number(task.repair_attempts ?? 0),
    repair_limit: Number(config.repair_limit ?? REPAIR_LIMIT),
    tests,
    test_types,
    required_test_types,
    missing_test_types,
    checks,
    required_checks: requiredCheckNames,
    checks_passed,
    runs: runs.map((run) => ({
      run_id: run.run_id,
      name: run.name,
      kind: run.kind,
      type: run.type,
      expected: run.expected,
      status: run.status,
      exit_code: run.exit_code,
      valid: run.expected === 'fail'
        ? run.status === 'failed' && Number(run.reason_ok) === 1 && Number(run.env_ok) === 1
        : run.status === 'passed' && Number(run.env_ok) === 1 && artifactId !== null && run.artifact_id === artifactId,
      current: run.artifact_id === artifactId && Number(run.epoch ?? 0) === epoch,
      artifact_id: run.artifact_id,
      executor: run.executor,
      created_at: run.created_at,
    })),
    repairs: repairs.map((entry) => ({
      attempt: entry.attempt,
      error: entry.error,
      created_at: entry.created_at,
    })),
    verifier: verification
      ? { status: verification.status, note: verification.note, role: verification.role, actor: verification.actor ?? null, artifact_id: verification.artifact_id ?? null, created_at: verification.created_at }
      : null,
    human_review: humanReview
      ? { status: humanReview.status, note: humanReview.note, role: humanReview.role, actor: humanReview.actor ?? null, artifact_id: humanReview.artifact_id ?? null, created_at: humanReview.created_at }
      : null,
    issues,
    score_penalty,
    adjusted_score: Math.max(0, baseScore - score_penalty),
  };
}

export function adjustedScore(base, tdd) {
  return Math.max(0, Number(base) - Number(tdd?.score_penalty ?? 0));
}

function runTaskOperation(db, { operationId = null, action, request, taskId = null, expectedRevision = undefined, shouldRecord = null }, fn) {
  const requestHash = hashText(JSON.stringify({ action, request, expectedRevision: expectedRevision ?? null }));
  return transaction(db, () => {
    if (operationId) {
      const previous = db.prepare('SELECT * FROM task_operations WHERE id = ?').get(operationId);
      if (previous) {
        if (previous.request_hash !== requestHash) throw new Error('Operation ID already used with a different request');
        return JSON.parse(previous.result);
      }
    }
    if (expectedRevision !== undefined && expectedRevision !== null) {
      if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('expectedRevision must be a positive integer');
      if (!taskId) throw new Error('expectedRevision requires a task ID');
      const current = db.prepare('SELECT revision FROM tasks WHERE id = ?').get(taskId);
      if (!current) throw new Error(`Task not found: ${taskId}`);
      if (Number(current.revision) !== expectedRevision) {
        throw new Error(`Revision conflict: task ${taskId} is at revision ${current.revision} (expected ${expectedRevision})`);
      }
    }
    const result = fn();
    if (operationId && (!shouldRecord || shouldRecord(result))) {
      db.prepare('INSERT INTO task_operations(id, request_hash, result, created_at) VALUES(?,?,?,?)')
        .run(operationId, requestHash, JSON.stringify(result), now());
    }
    return result;
  });
}

export function allocateTaskNumber(db, project) {
  const sequence = db.prepare('SELECT next_number FROM project_sequences WHERE project_id = ?').get(project.id);
  const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(project.id).value);
  let number = Math.max(Number(sequence?.next_number ?? 1), max + 1);
  while (db.prepare('SELECT 1 AS found FROM tasks WHERE id = ?').get(`${project.code}-${number}`)) number += 1;
  db.prepare(`
    INSERT INTO project_sequences(project_id, next_number, last_issued, updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      next_number = excluded.next_number,
      last_issued = excluded.last_issued,
      updated_at = excluded.updated_at
  `).run(project.id, number + 1, number, now());
  return number;
}

const EXTERNAL_KEY_NUMBER = /^[A-Za-z][A-Za-z0-9_]*-(\d+)$/;

export function externalKeyNumber(externalKey) {
  const match = String(externalKey ?? '').trim().match(EXTERNAL_KEY_NUMBER);
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isSafeInteger(value) && value >= 1 ? value : null;
}

export function importConflictError(conflicts) {
  const list = Array.isArray(conflicts) ? conflicts : [];
  const details = list.map((conflict) => conflict.message).join('; ');
  const error = new Error(`Import conflict: ${details || 'unknown conflict'}`);
  error.code = 'IMPORT_CONFLICT';
  error.conflicts = list;
  return error;
}

function advanceSequenceForPreservedNumber(db, project, number) {
  const existing = db.prepare('SELECT next_number, last_issued FROM project_sequences WHERE project_id = ?').get(project.id);
  const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(project.id).value);
  const nextNumber = Math.max(Number(existing?.next_number ?? 1), max + 1, number + 1);
  const lastIssued = Math.max(Number(existing?.last_issued ?? 0), number);
  const timestamp = now();
  db.prepare(`
    INSERT INTO project_sequences(project_id, next_number, last_issued, updated_at)
    VALUES(?,?,?,?)
    ON CONFLICT(project_id) DO UPDATE SET
      next_number = MAX(project_sequences.next_number, excluded.next_number),
      last_issued = MAX(COALESCE(project_sequences.last_issued, 0), excluded.last_issued),
      updated_at = excluded.updated_at
  `).run(project.id, nextNumber, lastIssued, timestamp);
}

// Import a tracker issue directly into the planned backlog. Unlike startTask,
// this bypasses DoR/TDD gates and never enqueues outbox operations.
export function importTask(db, project, {
  description,
  externalId,
  externalKey,
  externalUrl = null,
  remoteVersion = null,
  syncSnapshot = {},
  trackerProjectId,
  preserveNumber = false,
  tags = [],
  role = null,
  assignee = null,
  kind = null,
} = {}) {
  if (!project?.id || !project?.code) throw new Error('importTask requires a project with code');
  const bindingId = Number(trackerProjectId);
  if (!Number.isInteger(bindingId) || bindingId < 1) {
    throw new Error('importTask requires trackerProjectId');
  }
  const extId = String(externalId ?? '').trim();
  const extKey = String(externalKey ?? '').trim();
  if (!extId) throw new Error('importTask requires externalId');
  if (!extKey) throw new Error('importTask requires externalKey');
  const text = normalizeDescription(description).slice(0, DESCRIPTION_LIMIT);
  if (!text) throw new Error('importTask requires description');
  const binding = db.prepare('SELECT * FROM tracker_projects WHERE id = ?').get(bindingId);
  if (!binding) throw new Error(`Tracker binding not found: ${bindingId}`);
  if (binding.project_id !== project.id) {
    throw new Error(`Tracker binding ${bindingId} does not belong to project ${project.code}`);
  }
  const importTags = normalizeTags(tags);
  const importRole = normalizeRole(role);
  const importAssignee = normalizeAssignee(assignee);
  const importKind = normalizeKind(kind);
  const snapshot = typeof syncSnapshot === 'string'
    ? syncSnapshot
    : JSON.stringify(syncSnapshot ?? {});
  const remote = remoteVersion === null || remoteVersion === undefined ? null : String(remoteVersion);
  const url = externalUrl === null || externalUrl === undefined ? null : String(externalUrl);

  return transaction(db, () => {
    const existingLink = db.prepare(`SELECT * FROM task_tracker_links
      WHERE tracker_project_id = ? AND external_id = ?`).get(bindingId, extId);
    if (existingLink) {
      const existingTask = db.prepare('SELECT * FROM tasks WHERE id = ?').get(existingLink.task_id);
      return { task: existingTask, link: existingLink, created: false, duplicate: true };
    }

    let number;
    if (preserveNumber) {
      const parsed = externalKeyNumber(extKey);
      if (parsed === null) {
        throw importConflictError([{
          type: 'invalid_external_key',
          task_id: null,
          external_id: extId,
          external_key: extKey,
          message: `${extKey}: cannot derive a task number from external key`,
        }]);
      }
      const taskId = `${project.code}-${parsed}`;
      if (db.prepare('SELECT id FROM tasks WHERE id = ?').get(taskId)) {
        throw importConflictError([{
          type: 'task_exists',
          task_id: taskId,
          external_id: extId,
          external_key: extKey,
          message: `${taskId} already exists (external key ${extKey})`,
        }]);
      }
      number = parsed;
    } else {
      number = allocateTaskNumber(db, project);
    }
    const id = `${project.code}-${number}`;
    if (db.prepare('SELECT id FROM tasks WHERE id = ?').get(id)) {
      throw importConflictError([{
        type: 'task_exists',
        task_id: id,
        external_id: extId,
        external_key: extKey,
        message: `${id} already exists (external key ${extKey})`,
      }]);
    }
    const timestamp = now();
    db.prepare(`INSERT INTO tasks(id, project_id, number, description, role, assignee, kind, status, tags, tdd_required, dor, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,'planned',?,0,'{}',?,?)`).run(
      id,
      project.id,
      number,
      text,
      importRole,
      importAssignee,
      importKind,
      JSON.stringify(importTags),
      timestamp,
      timestamp,
    );
    if (preserveNumber) advanceSequenceForPreservedNumber(db, project, number);
    const task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
    recordEvent(db, task, 'imported', { to: 'planned', note: `Imported from ${extKey}` });
    const linkInfo = db.prepare(`INSERT INTO task_tracker_links(
        task_id, tracker_project_id, external_id, external_key, external_url,
        remote_version, sync_snapshot, sync_state, last_synced_at, last_error, created_at, updated_at
      ) VALUES(?,?,?,?,?,?,?,'linked',?,NULL,?,?)`).run(
      id,
      bindingId,
      extId,
      extKey,
      url,
      remote,
      snapshot,
      timestamp,
      timestamp,
      timestamp,
    );
    const link = db.prepare('SELECT * FROM task_tracker_links WHERE id = ?').get(Number(linkInfo.lastInsertRowid));
    return { task, link, created: true, duplicate: false };
  });
}

export function projectNumbering(db, project) {
  const sequence = db.prepare('SELECT * FROM project_sequences WHERE project_id = ?').get(project.id);
  const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(project.id).value);
  return {
    project: project.code,
    next_number: Math.max(Number(sequence?.next_number ?? 1), max + 1),
    last_issued: sequence?.last_issued ?? null,
    max_task_number: max,
  };
}

export function setProjectNumbering(db, project, start) {
  const value = typeof start === 'boolean' || start === undefined || start === null ? NaN : Number(start);
  if (!Number.isInteger(value) || value < 1) throw new Error('--start must be a positive integer');
  const max = Number(db.prepare('SELECT COALESCE(MAX(number), 0) AS value FROM tasks WHERE project_id = ?').get(project.id).value);
  if (value <= max) throw new Error(`--start must be greater than the highest existing task number ${max} (use ${max + 1} or more)`);
  db.prepare(`
    INSERT INTO project_sequences(project_id, next_number, last_issued, updated_at)
    VALUES(?,?,NULL,?)
    ON CONFLICT(project_id) DO UPDATE SET next_number = excluded.next_number, updated_at = excluded.updated_at
  `).run(project.id, value, now());
  return projectNumbering(db, project);
}

export function startTask(db, {
  project,
  description,
  tags = [],
  taskId = null,
  requireFailingTest = undefined,
  requireDor = undefined,
  role = null,
  assignee = null,
  kind = null,
  operationId = null,
  expectedRevision = undefined,
}) {
  if (!project.code) throw new Error(`Project ${project.name} has no code. Run: aks project init --code ABC`);
  requireQualityProjectPath(project);
  if (requireFailingTest === false) throw new Error('Cannot disable the required failing test gate');
  if (requireDor === false) throw new Error('Cannot disable the DoR gate');
  if (expectedRevision !== undefined && expectedRevision !== null && !taskId) {
    throw new Error('expectedRevision requires taskId');
  }
  const quality = qualitySettings(project.path ?? null);
  const taskRole = normalizeRole(role);
  const taskAssignee = normalizeAssignee(assignee);
  const taskKind = normalizeKind(kind);
  let inputTags = normalizeTags(tags);
  if (!taskId && defaultGatingEnabled(quality) && !inputTags.some((tag) => GATING_OPT_OUT_TAGS.has(tag)) && !inputTags.includes('code')) {
    inputTags = normalizeTags([...inputTags, 'code']);
  }
  const requestedTaskId = taskId ? String(taskId).trim().toUpperCase() : null;
  const outcome = runTaskOperation(db, {
    operationId,
    action: 'task_start',
    request: {
      taskId: requestedTaskId,
      description: description ?? null,
      tags: inputTags,
      requireFailingTest: requireFailingTest ?? null,
      requireDor: requireDor ?? null,
      role: taskRole,
      assignee: taskAssignee,
      kind: taskKind,
    },
    taskId: requestedTaskId,
    expectedRevision,
    shouldRecord: (result) => !result.blocked,
  }, () => {
    let task = null;
    let created = false;
    let descriptionText = '';
    const decisionBlockers = openBlockingDecisions(db, project.id);
    const decisionMessages = blockingDecisionMessages(decisionBlockers);
    if (requestedTaskId) {
      task = findTask(db, project, requestedTaskId);
      if (taskRole !== null || taskAssignee !== null || taskKind !== null) {
        db.prepare('UPDATE tasks SET role = COALESCE(?, role), assignee = COALESCE(?, assignee), kind = COALESCE(?, kind), updated_at = ? WHERE id = ?')
          .run(taskRole, taskAssignee, taskKind, now(), task.id);
        task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
      }
      if (task.status === 'in_progress') return { task, blocked: false, messages: [] };
      if (task.status === 'blocked') {
        const startedBefore = db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND to_status = 'in_progress' LIMIT 1").get(task.id);
        if (startedBefore) throw new Error(`Task ${task.id} is already blocked and cannot be started again`);
      } else if (task.status !== 'planned') {
        throw new Error(`Task ${task.id} is already ${TASK_STATUSES[task.status]} and cannot be started again`);
      }
    } else {
      descriptionText = validateDescription(description);
      const planned = db.prepare(`SELECT t.* FROM tasks t
        WHERE t.project_id = ? AND t.status IN ('planned', 'blocked') AND t.description = ?
          AND NOT EXISTS (SELECT 1 FROM task_events e WHERE e.task_id = t.id AND e.to_status = 'in_progress')
        ORDER BY t.number LIMIT 1`).get(project.id, descriptionText);
      if (planned) {
        task = planned;
      } else {
        const previewTags = inputTags;
        const previewTdd = tddRequiredFor(quality, previewTags, requireFailingTest, descriptionText);
        const previewDor = dorRequiredFor(quality, previewTags, requireDor);
        const number = allocateTaskNumber(db, project);
        const id = `${project.code}-${number}`;
        const timestamp = now();
        if (!previewTdd && !previewDor && !decisionMessages.length) {
          db.prepare(`INSERT INTO tasks(id, project_id, number, description, role, assignee, kind, status, tags, tdd_required, dor, created_at, updated_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            id, project.id, number, descriptionText, taskRole, taskAssignee, taskKind, 'in_progress', JSON.stringify(inputTags), 0, '{}', timestamp, timestamp,
          );
          task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
          recordEvent(db, task, 'created', { to: 'in_progress' });
          return { task, blocked: false, messages: [] };
        }
        db.prepare(`INSERT INTO tasks(id, project_id, number, description, role, assignee, kind, status, tags, tdd_required, dor, created_at, updated_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          id, project.id, number, descriptionText, taskRole, taskAssignee, taskKind, 'planned', JSON.stringify(inputTags), previewTdd ? 1 : 0, '{}', timestamp, timestamp,
        );
        task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(id);
        created = true;
        recordEvent(db, task, 'planned', { to: 'planned' });
      }
    }

    if (taskRole !== null || taskAssignee !== null || taskKind !== null) {
      db.prepare('UPDATE tasks SET role = COALESCE(?, role), assignee = COALESCE(?, assignee), kind = COALESCE(?, kind), updated_at = ? WHERE id = ?')
        .run(taskRole, taskAssignee, taskKind, now(), task.id);
      task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    }
    const mergedTags = normalizeTags([...taskTags(task), ...inputTags]);
    if (JSON.stringify(mergedTags) !== task.tags) {
      db.prepare('UPDATE tasks SET tags = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(mergedTags), now(), task.id);
      task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    }

    const tddRequired = tddRequiredFor(quality, mergedTags, requireFailingTest, task.description);
    const dorRequired = dorRequiredFor(quality, mergedTags, requireDor);
    if (Number(task.tdd_required) !== (tddRequired ? 1 : 0)) {
      db.prepare('UPDATE tasks SET tdd_required = ?, updated_at = ? WHERE id = ?').run(tddRequired ? 1 : 0, now(), task.id);
      task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    }
    const messages = [...decisionMessages];

    if (dorRequired) {
      const dor = taskDor(task);
      const requiredFields = quality.dor.required?.length ? quality.dor.required : DEFAULT_DOR_FIELDS;
      const missing = requiredFields.filter((field) => !String(dor[field] ?? '').trim());
      if (missing.length) {
        messages.push(`DoR incomplete for task ${task.id}. Missing fields: ${missing.join(', ')}. Fill with: aks task set-dor --task ${task.id} --field <name> --value <value>`);
      }
    }
    if (tddRequired) {
      const failing = db.prepare("SELECT 1 FROM task_tests WHERE task_id = ? AND status = 'failing' LIMIT 1").get(task.id);
      if (!failing) {
        messages.push(`TDD violation: no failing test recorded for task ${task.id}. Create a test and mark it failing before starting implementation.`);
      }
    }

    if (messages.length) {
      if (task.status !== 'blocked') {
        const timestamp = now();
        const previous = task.status;
        db.prepare("UPDATE tasks SET status = 'blocked', updated_at = ?, revision = revision + 1 WHERE id = ?").run(timestamp, task.id);
        task = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
        recordEvent(db, task, 'blocked', { from: previous, to: 'blocked', note: messages.join('; ').slice(0, 500) });
      }
      return { task, blocked: true, messages };
    }

    const timestamp = now();
    const previous = task.status;
    db.prepare("UPDATE tasks SET status = 'in_progress', updated_at = ?, revision = revision + 1 WHERE id = ?").run(timestamp, task.id);
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    recordEvent(db, updated, created ? 'created' : 'started', { from: previous === 'in_progress' ? null : previous, to: 'in_progress' });
    return { task: updated, blocked: false, messages: [] };
  });

  if (outcome.blocked) throw new Error(outcome.messages.join('\n'));
  return outcome.task;
}

export function taskAssign(db, { project, taskId, role = undefined, assignee = undefined, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  if (role === undefined && assignee === undefined) throw new Error('role or assignee is required');
  const nextRole = role === undefined ? undefined : normalizeRole(role);
  const nextAssignee = assignee === undefined ? undefined : normalizeAssignee(assignee);
  return runTaskOperation(db, {
    operationId,
    action: 'task_assign',
    request: { taskId: task.id, role: nextRole ?? null, assignee: nextAssignee ?? null, roleSet: role !== undefined, assigneeSet: assignee !== undefined },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    const roleValue = role === undefined ? current.role : nextRole;
    const assigneeValue = assignee === undefined ? current.assignee : nextAssignee;
    db.prepare('UPDATE tasks SET role = ?, assignee = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run(roleValue ?? null, assigneeValue ?? null, now(), current.id);
    recordEvent(db, current, 'assigned', {
      note: [roleValue ? `role=${roleValue}` : null, assigneeValue ? `assignee=${assigneeValue}` : null].filter(Boolean).join(', ').slice(0, 500) || null,
    });
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
  });
}

export function listTasks(db, project, { status = null } = {}) {
  if (status && !TASK_STATUSES[status]) throw new Error(`Unknown status: ${status}. Allowed: ${Object.keys(TASK_STATUSES).join(', ')}`);
  const rows = status
    ? db.prepare('SELECT * FROM tasks WHERE project_id = ? AND status = ? ORDER BY number').all(project.id, status)
    : db.prepare('SELECT * FROM tasks WHERE project_id = ? ORDER BY number').all(project.id);
  return rows;
}

function taskTrackerLinks(db, taskId) {
  const rows = db.prepare(`SELECT l.*, tp.tracker_id AS tracker_id, ta.provider AS provider
    FROM task_tracker_links l
    JOIN tracker_projects tp ON tp.id = l.tracker_project_id
    LEFT JOIN tracker_accounts ta ON ta.id = tp.tracker_id
    WHERE l.task_id = ?
    ORDER BY l.id`).all(taskId);
  return rows.map((row) => ({
    id: row.id,
    task_id: row.task_id,
    tracker_project_id: row.tracker_project_id,
    tracker_id: row.tracker_id ?? null,
    provider: row.provider ?? null,
    external_id: row.external_id,
    external_key: row.external_key,
    external_url: row.external_url ?? null,
    url: row.external_url ?? null,
    sync_state: row.sync_state,
    last_synced_at: row.last_synced_at ?? null,
    last_error: row.last_error == null ? null : redact(row.last_error),
    created_at: row.created_at,
    updated_at: row.updated_at,
  }));
}

export function getTask(db, project, taskId) {
  const task = findTask(db, project, taskId);
  const events = db.prepare('SELECT * FROM task_events WHERE task_id = ? ORDER BY id').all(task.id);
  const quality = qualitySettings(project.path ?? null);
  return {
    ...task,
    tags: taskTags(task),
    dor: taskDor(task),
    tracker_links: taskTrackerLinks(db, task.id),
    tdd: tddStatus(db, task, quality, project),
    events,
  };
}

function applyStatus(db, task, status, { score = null, reportPath = null, qualityLevel = null, breakdown = null, note = null } = {}) {
  if (!TASK_STATUSES[status]) throw new Error(`Unknown status: ${status}. Allowed: ${Object.keys(TASK_STATUSES).join(', ')}`);
  if (task.status === status) {
    if (score !== null || reportPath !== null) {
      db.prepare('UPDATE tasks SET score = ?, report_path = ?, quality_level = ?, score_breakdown = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
        .run(score, reportPath ?? task.report_path, qualityLevel ?? task.quality_level, breakdown ?? task.score_breakdown, now(), task.id);
      return db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    }
    throw new Error(`Task ${task.id} is already ${TASK_STATUSES[status]}`);
  }
  const allowed = TASK_TRANSITIONS[task.status] ?? [];
  if (!allowed.includes(status)) {
    const tail = isFinalStatus(task.status) ? ` Reopen with: aks task reopen ${task.id}` : '';
    throw new Error(`Cannot move ${task.id} from «${TASK_STATUSES[task.status]}» to «${TASK_STATUSES[status]}».${tail}`);
  }
  const timestamp = now();
  const closedAt = isFinalStatus(status) ? timestamp : null;
  db.prepare(`UPDATE tasks SET status = ?, score = ?, report_path = ?, quality_level = ?, score_breakdown = ?, closed_at = ?, updated_at = ?, revision = revision + 1 WHERE id = ?`)
    .run(
      status,
      score ?? task.score,
      reportPath ?? task.report_path,
      qualityLevel ?? task.quality_level,
      breakdown ?? task.score_breakdown,
      closedAt,
      timestamp,
      task.id,
    );
  const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  recordEvent(db, updated, `status:${status}`, { from: task.status, to: status, score, note });
  return updated;
}

export function setTaskStatus(db, { project, taskId, status, note = null, operationId = null, expectedRevision = undefined }) {
  return runTaskOperation(db, {
    operationId,
    action: 'task_status',
    request: { project: project?.id ?? null, taskId, status, note },
    taskId,
    expectedRevision,
  }, () => {
    const task = findTask(db, project, taskId);
    if (status === 'done' || status === 'not_done') {
      throw new Error(`Cannot set ${task.id} to ${status} via task status. Use aks task done for gated completion.`);
    }
    if (status === 'in_progress') {
      const blockers = blockingDecisionMessages(openBlockingDecisions(db, project.id));
      if (blockers.length) throw new Error(`Cannot move ${task.id} to in_progress: ${blockers.join('; ')}`);
    }
    return applyStatus(db, task, status, { note });
  });
}

export function reopenTask(db, { project, taskId, note = null, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  return runTaskOperation(db, {
    operationId,
    action: 'task_reopen',
    request: { taskId: task.id, note: note ?? null },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (!isFinalStatus(current.status)) throw new Error(`Task ${current.id} is not closed: ${TASK_STATUSES[current.status]}`);
    const blockers = blockingDecisionMessages(openBlockingDecisions(db, project.id));
    if (blockers.length) throw new Error(`Cannot reopen ${current.id}: ${blockers.join('; ')}`);
    const timestamp = now();
    db.prepare('UPDATE tasks SET status = ?, score = NULL, score_breakdown = NULL, closed_at = NULL, evidence_epoch = evidence_epoch + 1, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run('in_progress', timestamp, current.id);
    recordEvent(db, current, 'reopened', { from: current.status, to: 'in_progress', note });
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
  });
}

function reportFile(project, taskId) {
  const root = requireProjectPath(project);
  return path.join(root, '.ai', 'reports', `${taskId}.md`);
}

function legacyReportFile(project, taskId) {
  const root = requireProjectPath(project);
  return path.join(root, 'Reports', `${taskId}.md`);
}

function resolveReportFile(project, taskId) {
  const canonical = reportFile(project, taskId);
  if (fs.existsSync(canonical)) return canonical;
  const legacy = legacyReportFile(project, taskId);
  if (fs.existsSync(legacy)) return legacy;
  return canonical;
}

export function recordTest(db, { project, taskId, name, status, type = DEFAULT_TEST_TYPE, operationId = null, expectedRevision = undefined }) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('Test name is required: --name <test_name>');
  if (!['failing', 'passing'].includes(status)) throw new Error('Test status must be failing or passing');
  const testType = normalizeTestType(type);
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  const result = runTaskOperation(db, {
    operationId,
    action: 'test_record',
    request: { taskId: task.id, name: cleanName, status, type: testType },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) {
      throw new Error(`Cannot record test for closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    }
    const timestamp = now();
    const existing = db.prepare('SELECT * FROM task_tests WHERE task_id = ? AND name = ?').get(current.id, cleanName);
    if (existing && existing.status === status && (existing.type || DEFAULT_TEST_TYPE) === testType) {
      return { task: current, test: existing, tdd: tddStatus(db, current, quality) };
    }
    if (existing) {
      db.prepare('UPDATE task_tests SET status = ?, type = ?, ever_failed = MAX(ever_failed, ?), updated_at = ? WHERE id = ?')
        .run(status, testType, status === 'failing' ? 1 : 0, timestamp, existing.id);
    } else {
      db.prepare('INSERT INTO task_tests(task_id, name, type, status, ever_failed, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(current.id, cleanName, testType, status, status === 'failing' ? 1 : 0, timestamp, timestamp);
    }
    db.prepare('UPDATE tasks SET updated_at = ?, revision = revision + 1 WHERE id = ?').run(timestamp, current.id);
    recordEvent(db, current, `test:${status}`, { note: `${cleanName} [${testType}]` });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    const test = db.prepare('SELECT * FROM task_tests WHERE task_id = ? AND name = ?').get(current.id, cleanName);
    return { task: updated, test, tdd: tddStatus(db, updated, quality) };
  });
  return result;
}

export function recordRun(db, {
  project,
  taskId,
  name,
  kind = 'test',
  type = DEFAULT_TEST_TYPE,
  command,
  expect = 'pass',
  reason = null,
  timeoutMs = 120_000,
  executor = 'cli',
  operationId = null,
  expectedRevision = undefined,
  env = process.env,
} = {}) {
  const cleanName = String(name ?? '').trim();
  if (!cleanName) throw new Error('Run name is required: --name <test_or_check_name>');
  const cleanKind = String(kind ?? 'test').trim().toLowerCase();
  if (!['test', 'check'].includes(cleanKind)) throw new Error('Run kind must be test or check');
  const testType = cleanKind === 'test' ? normalizeTestType(type) : DEFAULT_TEST_TYPE;
  const cleanExpect = String(expect ?? 'pass').trim().toLowerCase();
  if (!['pass', 'fail'].includes(cleanExpect)) throw new Error('Run expect must be pass or fail');
  const cleanReason = reason === null || reason === undefined ? null : String(reason).trim();
  if (cleanExpect === 'fail' && !cleanReason) {
    throw new Error('RED run requires --reason: the expected failure reason must be recorded');
  }
  const cleanCommand = String(command ?? '').trim();
  if (!cleanCommand) throw new Error('Run command is required: --command <command>');
  const cleanExecutor = String(executor ?? '').trim();
  if (!cleanExecutor) throw new Error('Run executor is required: --actor <id>');
  const timeout = Number(timeoutMs);
  if (!Number.isFinite(timeout) || timeout < 1 || timeout > 3_600_000) throw new Error('Run timeout must be 1..3600000 ms');
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const request = {
    taskId: task.id,
    name: cleanName,
    kind: cleanKind,
    type: testType,
    command: cleanCommand,
    expect: cleanExpect,
    reason: cleanReason,
    timeoutMs: timeout,
    executor: cleanExecutor,
  };
  const requestHash = hashText(JSON.stringify({ action: 'task_run', request, expectedRevision: expectedRevision ?? null }));
  if (operationId) {
    const previous = db.prepare('SELECT * FROM task_operations WHERE id = ?').get(operationId);
    if (previous) {
      if (previous.request_hash !== requestHash) throw new Error('Operation ID already used with a different request');
      return JSON.parse(previous.result);
    }
  }
  const precheck = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
  if (isFinalStatus(precheck.status)) throw new Error(`Cannot run evidence for closed task ${precheck.id}: ${TASK_STATUSES[precheck.status]}`);
  if (expectedRevision !== undefined && expectedRevision !== null) {
    if (!Number.isInteger(expectedRevision) || expectedRevision < 1) throw new Error('expectedRevision must be a positive integer');
    if (Number(precheck.revision) !== expectedRevision) {
      throw new Error(`Revision conflict: task ${precheck.id} is at revision ${precheck.revision} (expected ${expectedRevision})`);
    }
  }
  const quality = qualitySettings(project.path ?? null);
  const artifact = artifactSnapshot(project);
  const execution = executeCommand({ project, command: cleanCommand, timeoutMs: timeout, env });
  const envFailure = redFailureIsEnvironment(execution.output, execution.exitCode, execution.signal, execution.error);
  const envOk = execution.status !== 'error' && execution.exitCode !== null && !execution.signal && !execution.error && !envFailure;
  const reasonOk = cleanExpect === 'fail' ? redReasonMatches(execution.output, cleanReason) : true;
  const valid = cleanExpect === 'fail'
    ? execution.status === 'failed' && envOk && reasonOk
    : execution.status === 'passed' && envOk;
  const runId = `run_${Date.now().toString(36)}_${crypto.randomUUID().slice(0, 8)}`;
  const runRoot = project.path ?? process.cwd();
  const outputPath = path.join(runRoot, '.ai', 'runs', `${task.id}-${runId}.log`);
  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  writeFileAtomic(outputPath, execution.output);
  const relativeOutput = path.relative(runRoot, outputPath).split(path.sep).join('/');
  const timestamp = now();
  const result = transaction(db, () => {
    if (operationId) {
      const previous = db.prepare('SELECT * FROM task_operations WHERE id = ?').get(operationId);
      if (previous) {
        if (previous.request_hash !== requestHash) throw new Error('Operation ID already used with a different request');
        return JSON.parse(previous.result);
      }
    }
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) throw new Error(`Cannot run evidence for closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    if (expectedRevision !== undefined && expectedRevision !== null && Number(current.revision) !== expectedRevision) {
      throw new Error(`Revision conflict: task ${current.id} is at revision ${current.revision} (expected ${expectedRevision})`);
    }
    const attempt = Number(current.repair_attempts ?? 0);
    const inserted = db.prepare(`
      INSERT INTO task_runs(run_id, task_id, epoch, attempt, name, kind, type, expected, status, exit_code, signal,
        reason, reason_ok, env_ok, command, cwd, environment, artifact_id, artifact, output_path, output_digest,
        output_excerpt, executor, duration_ms, created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
    `).run(
      runId,
      current.id,
      Number(current.evidence_epoch ?? 0),
      attempt,
      cleanName,
      cleanKind,
      testType,
      cleanExpect,
      execution.status,
      execution.exitCode,
      execution.signal,
      cleanReason,
      reasonOk ? 1 : 0,
      envOk ? 1 : 0,
      cleanCommand,
      project.path,
      JSON.stringify(publicEnvironment(execution.env)),
      artifact.id,
      JSON.stringify(artifact),
      relativeOutput,
      execution.outputDigest,
      execution.output.slice(0, 4000),
      cleanExecutor,
      execution.durationMs,
      timestamp,
    );
    const run = db.prepare('SELECT * FROM task_runs WHERE id = ?').get(Number(inserted.lastInsertRowid));
    if (valid && cleanKind === 'test') {
      const status = cleanExpect === 'fail' ? 'failing' : 'passing';
      const existing = db.prepare('SELECT * FROM task_tests WHERE task_id = ? AND name = ?').get(current.id, cleanName);
      if (existing) {
        db.prepare('UPDATE task_tests SET status = ?, type = ?, ever_failed = MAX(ever_failed, ?), updated_at = ? WHERE id = ?')
          .run(status, testType, cleanExpect === 'fail' ? 1 : 0, timestamp, existing.id);
      } else {
        db.prepare('INSERT INTO task_tests(task_id, name, type, status, ever_failed, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
          .run(current.id, cleanName, testType, status, cleanExpect === 'fail' ? 1 : 0, timestamp, timestamp);
      }
    }
    if (valid && cleanKind === 'check') {
      const existing = db.prepare('SELECT * FROM task_checks WHERE task_id = ? AND name = ?').get(current.id, cleanName);
      if (existing) {
        db.prepare('UPDATE task_checks SET status = ?, command = ?, output = ?, updated_at = ? WHERE id = ?')
          .run(cleanExpect === 'fail' ? 'failed' : 'passed', cleanCommand, execution.output.slice(0, 4000), timestamp, existing.id);
      } else {
        db.prepare('INSERT INTO task_checks(task_id, name, status, command, output, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
          .run(current.id, cleanName, cleanExpect === 'fail' ? 'failed' : 'passed', cleanCommand, execution.output.slice(0, 4000), timestamp, timestamp);
      }
    }
    db.prepare('UPDATE tasks SET updated_at = ?, revision = revision + 1 WHERE id = ?').run(timestamp, current.id);
    const label = cleanKind === 'check' ? 'check' : 'test';
    const outcome = valid ? (cleanExpect === 'fail' ? 'red' : (cleanKind === 'check' ? 'passed' : 'green')) : 'invalid';
    recordEvent(db, current, `run:${label}:${outcome}`, { note: `${cleanName} (${runId})` });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    const response = {
      run: { ...run, valid },
      task: updated,
      tdd: tddStatus(db, updated, quality, project),
    };
    if (operationId) {
      db.prepare('INSERT INTO task_operations(id, request_hash, result, created_at) VALUES(?,?,?,?)')
        .run(operationId, requestHash, JSON.stringify(response), timestamp);
    }
    return response;
  });
  return result;
}

export function recordCheck(db, {
  project,
  taskId,
  name,
  status,
  command = null,
  output = null,
  operationId = null,
  expectedRevision = undefined,
}) {
  const cleanName = normalizeNameList(name)[0];
  if (!cleanName) throw new Error('Check name is required: --name <check_name>');
  const cleanStatus = String(status ?? '').trim().toLowerCase();
  if (!DEFAULT_CHECK_STATUSES.includes(cleanStatus)) {
    throw new Error('Check status must be passed or failed');
  }
  const cleanCommand = command === null || command === undefined ? null : String(command).trim().slice(0, 500) || null;
  const cleanOutput = output === null || output === undefined ? null : String(output).trim().slice(0, 4000) || null;
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  return runTaskOperation(db, {
    operationId,
    action: 'task_check',
    request: { taskId: task.id, name: cleanName, status: cleanStatus, command: cleanCommand, output: cleanOutput },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) {
      throw new Error(`Cannot record check for closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    }
    const timestamp = now();
    const existing = db.prepare('SELECT * FROM task_checks WHERE task_id = ? AND name = ?').get(current.id, cleanName);
    if (
      existing
      && existing.status === cleanStatus
      && (existing.command ?? null) === cleanCommand
      && (existing.output ?? null) === cleanOutput
    ) {
      return { task: current, check: existing, tdd: tddStatus(db, current, quality) };
    }
    if (existing) {
      db.prepare('UPDATE task_checks SET status = ?, command = ?, output = ?, updated_at = ? WHERE id = ?')
        .run(cleanStatus, cleanCommand, cleanOutput, timestamp, existing.id);
    } else {
      db.prepare('INSERT INTO task_checks(task_id, name, status, command, output, created_at, updated_at) VALUES(?,?,?,?,?,?,?)')
        .run(current.id, cleanName, cleanStatus, cleanCommand, cleanOutput, timestamp, timestamp);
    }
    db.prepare('UPDATE tasks SET updated_at = ?, revision = revision + 1 WHERE id = ?').run(timestamp, current.id);
    recordEvent(db, current, `check:${cleanStatus}`, { note: cleanName });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    const check = db.prepare('SELECT * FROM task_checks WHERE task_id = ? AND name = ?').get(current.id, cleanName);
    return { task: updated, check, tdd: tddStatus(db, updated, quality) };
  });
}

export function setTaskDor(db, { project, taskId, field, value, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  const allowed = quality.dor.required?.length ? quality.dor.required : DEFAULT_DOR_FIELDS;
  const name = String(field ?? '').trim().toLowerCase();
  if (!allowed.includes(name)) {
    throw new Error(`Unknown DoR field: ${field ?? '—'}. Allowed: ${allowed.join(', ')}`);
  }
  const text = String(value ?? '').trim();
  if (!text) throw new Error(`DoR field ${name} cannot be empty`);
  return runTaskOperation(db, {
    operationId,
    action: 'task_dor',
    request: { taskId: task.id, field: name, value: text },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    const dor = { ...taskDor(current), [name]: text };
    db.prepare('UPDATE tasks SET dor = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run(JSON.stringify(dor), now(), current.id);
    recordEvent(db, current, `dor:${name}`, { note: text.slice(0, 200) });
    return db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
  });
}

function writeRepairReport(project, task, attempts) {
  if (!project.path) return null;
  const file = reportFile(project, task.id);
  const base = fs.existsSync(file)
    ? fs.readFileSync(file, 'utf8').trimEnd()
    : `# ${task.id}. ${task.description}`;
  const lines = [
    '',
    '## Repair escalation',
    '',
    `Repair limit reached after ${attempts.length} attempts. Task escalated to human.`,
    '',
    ...attempts.map((entry) => `- Attempt ${entry.attempt}: ${entry.error ? String(entry.error).replace(/\s+/g, ' ').trim() : 'no error details'} (${new Date(entry.created_at).toISOString()})`),
    '',
  ];
  const content = `${base}\n${lines.join('\n')}`;
  writeFileAtomic(file, content);
  return path.posix.join('.ai', 'reports', `${task.id}.md`);
}

export function recordRepair(db, { project, taskId, error = null, limit = undefined, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  const configuredLimit = Number(quality.repair_limit ?? REPAIR_LIMIT);
  const requestedLimit = limit === undefined || limit === null ? configuredLimit : Number(limit);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 20) {
    throw new Error('Repair limit must be an integer 1..20');
  }
  const effectiveLimit = Math.max(1, Math.min(20, Number.isInteger(configuredLimit) ? configuredLimit : REPAIR_LIMIT));
  const resolvedLimit = limit === undefined || limit === null ? effectiveLimit : Math.min(requestedLimit, effectiveLimit);
  return runTaskOperation(db, {
    operationId,
    action: 'test_repair',
    request: { taskId: task.id, error: error === null || error === undefined ? null : String(error), limit: resolvedLimit },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) throw new Error(`Cannot repair closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    const attempt = Number(current.repair_attempts ?? 0) + 1;
    const timestamp = now();
    db.prepare('INSERT INTO test_repairs(task_id, attempt, error, created_at) VALUES(?,?,?,?)')
      .run(current.id, attempt, error === null || error === undefined ? null : String(error), timestamp);
    db.prepare('UPDATE tasks SET repair_attempts = ?, updated_at = ? WHERE id = ?')
      .run(attempt, timestamp, current.id);
    recordEvent(db, current, 'test_repair', { note: `attempt ${attempt}/${resolvedLimit}${error ? `: ${String(error).slice(0, 200)}` : ''}` });
    let updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    if (attempt >= resolvedLimit) {
      if (updated.status !== 'blocked') {
        updated = applyStatus(db, updated, 'blocked', { note: `repair limit ${resolvedLimit} reached` });
      } else {
        db.prepare('UPDATE tasks SET revision = revision + 1 WHERE id = ?').run(updated.id);
        updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
      }
      const attempts = db.prepare('SELECT * FROM test_repairs WHERE task_id = ? ORDER BY attempt, id').all(current.id);
      const reportPath = writeRepairReport(project, updated, attempts);
      if (reportPath) {
        db.prepare('UPDATE tasks SET report_path = COALESCE(report_path, ?) WHERE id = ?').run(reportPath, updated.id);
        updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
      }
      return {
        task: updated,
        repair_attempts: attempt,
        limit: resolvedLimit,
        blocked: true,
        escalated: true,
        report_path: reportPath,
        attempts: attempts.map((entry) => ({ attempt: entry.attempt, error: entry.error, created_at: entry.created_at })),
        message: `Repair limit reached for task ${current.id}. Escalating to human.`,
      };
    }
    db.prepare('UPDATE tasks SET revision = revision + 1 WHERE id = ?').run(updated.id);
    updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    return {
      task: updated,
      repair_attempts: attempt,
      limit: resolvedLimit,
      blocked: false,
      escalated: false,
      message: `Repair attempt ${attempt}/${resolvedLimit} recorded for task ${current.id}.`,
    };
  });
}

export function unblockTask(db, { project, taskId, note = null, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  return runTaskOperation(db, {
    operationId,
    action: 'task_unblock',
    request: { taskId: task.id, note: note ?? null },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (current.status !== 'blocked') throw new Error(`Task ${current.id} is not blocked: ${TASK_STATUSES[current.status]}`);
    const blockers = blockingDecisionMessages(openBlockingDecisions(db, project.id));
    if (blockers.length) throw new Error(`Cannot unblock task ${current.id}: ${blockers.join('; ')}`);
    if (Number(current.repair_attempts ?? 0) > 0 && !String(note ?? '').trim()) {
      throw new Error(`Unblocking task ${current.id} after failed repairs requires an explicit note`);
    }
    const tags = taskTags(current);
    const everStarted = db.prepare("SELECT 1 FROM task_events WHERE task_id = ? AND to_status = 'in_progress' LIMIT 1").get(current.id);
    if (!everStarted) {
      const messages = [];
      const dorRequired = dorRequiredFor(quality, tags);
      if (dorRequired) {
        const dor = taskDor(current);
        const requiredFields = quality.dor.required?.length ? quality.dor.required : DEFAULT_DOR_FIELDS;
        const missing = requiredFields.filter((field) => !String(dor[field] ?? '').trim());
        if (missing.length) messages.push(`DoR incomplete. Missing fields: ${missing.join(', ')}`);
      }
      const tddRequired = current.tdd_required === null || current.tdd_required === undefined
        ? tddRequiredFor(quality, tags)
        : Boolean(current.tdd_required);
      if (tddRequired) {
        const failing = db.prepare("SELECT 1 FROM task_tests WHERE task_id = ? AND status = 'failing' LIMIT 1").get(current.id);
        if (!failing) messages.push('TDD violation: no failing test recorded');
      }
      if (messages.length) throw new Error(`Cannot unblock task ${current.id}: ${messages.join('; ')}`);
    }
    const timestamp = now();
    db.prepare("UPDATE tasks SET status = 'in_progress', repair_attempts = 0, closed_at = NULL, updated_at = ?, revision = revision + 1 WHERE id = ?")
      .run(timestamp, current.id);
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    recordEvent(db, updated, 'unblocked', { from: 'blocked', to: 'in_progress', note });
    return updated;
  });
}

export function verifyTask(db, {
  project,
  taskId,
  fail = false,
  note = null,
  operationId = null,
  expectedRevision = undefined,
  actor = 'verifier',
  role = 'verifier',
  agentId = null,
  humanApproval = false,
}) {
  const task = findTask(db, project, taskId);
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  const cleanRole = String(role ?? 'verifier').trim().toLowerCase();
  if (!['verifier', 'human'].includes(cleanRole)) throw new Error('Verification role must be verifier or human');
  if (cleanRole === 'human' && !humanApproval) {
    throw new Error('Human approval requires explicit confirmation (--confirm-human) or a trusted human interface');
  }
  return runTaskOperation(db, {
    operationId,
    action: 'task_verify',
    request: { taskId: task.id, fail: Boolean(fail), note: note ?? null, actor, role: cleanRole, agentId: agentId ?? null },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) throw new Error(`Task ${current.id} is already closed: ${TASK_STATUSES[current.status]}`);
    const actorKey = (value) => String(value ?? '').trim().toLowerCase();
    if (current.assignee && agentId && actorKey(current.assignee) === actorKey(agentId)) {
      throw new Error('Verifier must be a different agent/thread than assignee');
    }
    if (cleanRole === 'verifier' && agentId) {
      const epoch = Number(current.evidence_epoch ?? 0);
      const executors = db.prepare('SELECT DISTINCT executor FROM task_runs WHERE task_id = ? AND epoch = ?')
        .all(current.id, epoch)
        .map((row) => actorKey(row.executor))
        .filter(Boolean);
      if (executors.includes(actorKey(agentId))) {
        throw new Error('Verifier must be a different agent/thread than executors of this attempt (self-verification rejected)');
      }
    }
    if (cleanRole === 'verifier' && agentId && !current.assignee) {
      throw new Error(`Task ${current.id} has no assignee; an independent verifier requires an assigned implementer`);
    }
    const artifact = artifactSnapshot(project);
    const status = fail ? 'fail' : 'pass';
    if (!fail && cleanRole === 'verifier') {
      const tdd = tddStatus(db, current, quality, project);
      const hard = [];
      if (tdd.required) {
        if (!tdd.failing_test_exists) hard.push('failing_test_exists is false');
        if (!tdd.tests_pass) hard.push('tests_pass is false');
      }
      if (hard.length) throw new Error(`Verifier rejected task ${current.id}: ${hard.join('; ')}`);
    }
    const timestamp = now();
    db.prepare('INSERT INTO task_verifications(task_id, role, status, note, actor, artifact_id, epoch, created_at) VALUES(?,?,?,?,?,?,?,?)')
      .run(current.id, cleanRole, status, note ?? null, actor, artifact?.id ?? null, Number(current.evidence_epoch ?? 0), timestamp);
    db.prepare('UPDATE tasks SET updated_at = ?, revision = revision + 1 WHERE id = ?').run(timestamp, current.id);
    recordEvent(db, current, `${cleanRole}:${status}`, { note: note ?? null });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    return {
      task: updated,
      verification: { status, note: note ?? null, role: cleanRole, artifact_id: artifact?.id ?? null },
      tdd: tddStatus(db, updated, quality, project),
    };
  });
}

function reportText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

const REPORT_TEMPLATE_LINE = 'For code tasks: RED (failing test before implementation) and GREEN (passing test after).';

function reportIsFilled(file) {
  const text = reportText(file);
  if (text === null) return false;
  const placeholders = new Set([
    'What task we solved and what result was considered success.',
    'What we changed, where the edits are (files, commits), how we verified.',
    REPORT_TEMPLATE_LINE,
    'What we got, what remains, where to see the result.',
    'What goal did I pursue and did I achieve it?',
    'What did I check to be sure the goal is achieved?',
    'What could go wrong and how did I exclude it?',
  ]);
  for (const rawLine of text.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('Score:')) continue;
    const withoutNumber = line.replace(/^\d+\.\s*/, '');
    if (placeholders.has(line) || placeholders.has(withoutNumber)) continue;
    if (/^[-*]\s*$/.test(line)) continue;
    if (line.length >= 3) return true;
  }
  return false;
}

function reportHasTddCycle(file) {
  const text = reportText(file);
  if (text === null) return false;
  const evidence = text.split('\n').filter((line) => line.trim() !== REPORT_TEMPLATE_LINE).join('\n');
  return /\bRED\b/i.test(evidence) && /\bGREEN\b/i.test(evidence);
}

function completionGates(db, project, task, quality, { requireReportFile = false } = {}) {
  const tags = taskTags(task);
  const tdd = tddStatus(db, task, quality, project);
  const dodRequired = dodRequiredFor(quality, tags);
  const gates = Array.isArray(quality.quality_gates) && quality.quality_gates.length
    ? new Set(quality.quality_gates)
    : null;
  const issues = [];
  const add = (message) => {
    if (!issues.includes(message)) issues.push(message);
  };

  if (tdd.required) {
    if (!tdd.failing_test_exists) add('failing_test_exists is false');
    if (!tdd.tests_pass) add('tests_pass is false (tests are missing or not all passing)');
  }

  if (dodRequired) {
    const wantTests = gates
      ? gates.has('tests_pass') || gates.has('tests') || gates.has('tdd_cycle')
      : Boolean(quality.dod.require_tests);
    if (wantTests && !tdd.tests_pass) add('tests_pass is false (tests are missing or not all passing)');

    const wantCoverage = gates
      ? gates.has('coverage')
      : quality.dod.coverage_min !== null && quality.dod.coverage_min !== undefined;
    if (wantCoverage) {
      const min = Number(quality.dod.coverage_min ?? 0);
      if (tdd.coverage_percent === null) add(`coverage is not recorded (minimum ${min}%)`);
      else if (tdd.coverage_percent < min) add(`coverage ${tdd.coverage_percent}% is below minimum ${min}%`);
    }

    const wantMutation = gates
      ? gates.has('mutation_score') || gates.has('mutation')
      : Boolean(quality.dod.require_mutation) || Number(quality.level) >= 2;
    if (wantMutation) {
      const min = Number(quality.tdd.mutation_score_min ?? 60);
      if (tdd.mutation_score === null) add(`mutation_score is not recorded (minimum ${min})`);
      else if (tdd.mutation_score < min) add(`mutation_score ${tdd.mutation_score} is below minimum ${min}`);
    }

    const requiredChecks = (quality.checks ?? []).filter((entry) => entry.required !== false);
    const wantChecks = requiredChecks.length > 0 && (
      gates
        ? gates.has('checks_passed') || gates.has('checks')
        : true
    );
    if (wantChecks) {
      for (const check of requiredChecks) {
        const recorded = tdd.checks.find((entry) => entry.name === check.name);
        if (!recorded || recorded.status === 'missing') add(`check ${check.name} is missing${check.command ? ` (${check.command})` : ''}`);
        else if (recorded.status !== 'passed') add(`check ${check.name} failed`);
      }
    }

    const requiredTestTypes = Array.isArray(quality.dod.require_test_types) ? quality.dod.require_test_types : [];
    if (requiredTestTypes.length) {
      for (const type of requiredTestTypes) {
        const hasPassing = tdd.tests.some((entry) => entry.type === type && entry.status === 'passing');
        if (!hasPassing) add(`test_types: no passing tests of type ${type}`);
      }
    }

    const wantReport = gates
      ? gates.has('report_filled') || gates.has('report') || (gates.has('tdd_cycle') && tdd.required)
      : Boolean(quality.dod.require_report);
    if (wantReport) {
      const relative = path.posix.join('.ai', 'reports', `${task.id}.md`);
      if (!project.path) {
        add(`report unavailable: ${relative}`);
      } else {
        const file = resolveReportFile(project, task.id);
        if (!fs.existsSync(file)) {
          if (requireReportFile) add(`report missing: ${relative}`);
          else add(`report missing: ${relative}`);
        } else if (!reportIsFilled(file)) {
          add(`report is not filled: ${relative}`);
        } else if (tdd.required && !reportHasTddCycle(file)) {
          add(`report must confirm RED and GREEN phases: ${relative}`);
        }
      }
    }

    const wantVerifier = gates
      ? gates.has('verifier') || gates.has('tdd_cycle')
      : Boolean(quality.dod.require_verifier);
    if (wantVerifier && tdd.verifier?.status !== 'pass') add('verifier approval is missing');
  }

  const humanCategories = Array.isArray(quality.human_review_required_for) ? quality.human_review_required_for : [];
  const matchedHuman = tags.filter((tag) => humanCategories.includes(tag));
  if (matchedHuman.length && tdd.human_review?.status !== 'pass') {
    add(`human review is required for: ${matchedHuman.join(', ')}`);
  }

  const securityCategories = Array.isArray(quality.security_checks_required_for) ? quality.security_checks_required_for : [];
  const matchedSecurity = tags.filter((tag) => securityCategories.includes(tag));
  if (matchedSecurity.length) {
    const requiredSecurityChecks = Array.isArray(quality.security_checks) ? quality.security_checks : [];
    for (const name of requiredSecurityChecks) {
      const recorded = tdd.checks.find((entry) => entry.name === name);
      if (!recorded || recorded.status === 'missing') add(`security check ${name} is missing (required for: ${matchedSecurity.join(', ')})`);
      else if (recorded.status !== 'passed') add(`security check ${name} failed`);
    }
  }
  return { issues, tdd, dodRequired };
}

export function completeTask(db, { project, taskId, score = null, report = null, breakdown = null, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  const quality = qualitySettings(project.path ?? null);
  return runTaskOperation(db, {
    operationId,
    action: 'task_done',
    request: { taskId: task.id, score: score === null ? null : Number(score), report: report === true ? true : report ?? null, breakdown: breakdown ?? null },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    requireQualityProjectPath(project);
    if (!project.path && (score !== null || report !== null)) throw projectPathError(project);
    if (score === null && report === null) {
      const gates = completionGates(db, project, current, quality);
      if (gates.issues.length) {
        throw new Error(`Definition of Done not met for task ${current.id}: ${gates.issues.join('; ')}`);
      }
      return applyStatus(db, current, 'done');
    }
    if (score === null) throw new Error('Report without score is not accepted: add --score 0..10');
    if (report === null) throw new Error('Score is accepted only with a report: add --report (file .ai/reports/<id>.md)');
    const value = Number(score);
    if (!Number.isInteger(value) || value < 0 || value > 10) throw new Error(`Score must be an integer 0..10 (got: ${score})`);
    const expected = reportFile(project, taskId);
    const legacy = legacyReportFile(project, taskId);
    const relative = path.posix.join('.ai', 'reports', `${taskId}.md`);
    if (report !== true) {
      const given = path.resolve(project.path, String(report));
      if (given !== path.resolve(expected) && given !== path.resolve(legacy)) {
        throw new Error(`Report name is fixed: ${relative}`);
      }
    }
    if (!fs.existsSync(resolveReportFile(project, taskId))) {
      throw new Error(`Report not found: ${relative}. Create it: aks task report ${taskId}`);
    }
    const actualReport = path.relative(project.path, resolveReportFile(project, taskId)).split(path.sep).join('/');
    const gates = completionGates(db, project, current, quality, { requireReportFile: true });
    if (gates.issues.length) {
      const adjusted = adjustedScore(value, gates.tdd);
      const tail = gates.tdd.score_penalty > 0 ? ` (TDD-adjusted score would be ${adjusted}/10, base ${value})` : '';
      throw new Error(`TDD/DoD criteria not met for task ${current.id}: ${gates.issues.join('; ')}${tail}`);
    }
    let parsedBreakdown = null;
    if (breakdown !== null && breakdown !== undefined && breakdown !== true) {
      try {
        parsedBreakdown = JSON.stringify(typeof breakdown === 'string' ? JSON.parse(breakdown) : breakdown);
      } catch {
        throw new Error('--breakdown must be a JSON object, e.g. {"result":3,"tests":2}');
      }
    }
    const effective = adjustedScore(value, gates.tdd);
    const status = effective >= quality.pass ? 'done' : 'not_done';
    return applyStatus(db, current, status, {
      score: effective,
      reportPath: actualReport,
      qualityLevel: quality.level,
      breakdown: parsedBreakdown,
      note: `${effective}/${quality.max} (pass ${quality.pass})${effective !== value ? `, TDD penalty -${value - effective}` : ''}`,
    });
  });
}

export function recordCoverage(db, { project, taskId, percent, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  const value = Number(percent);
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('Coverage percent must be a number 0..100');
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  return runTaskOperation(db, {
    operationId,
    action: 'test_coverage',
    request: { taskId: task.id, percent: value },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) {
      throw new Error(`Cannot record coverage for closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    }
    if (current.coverage_percent !== null && current.coverage_percent !== undefined && Number(current.coverage_percent) === value) {
      return { task: current, coverage_percent: value, tdd: tddStatus(db, current, quality) };
    }
    db.prepare('UPDATE tasks SET coverage_percent = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run(value, now(), current.id);
    recordEvent(db, current, 'coverage', { note: `${value}%` });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    return { task: updated, coverage_percent: value, tdd: tddStatus(db, updated, quality) };
  });
}

export function recordMutation(db, { project, taskId, score, operationId = null, expectedRevision = undefined }) {
  const task = findTask(db, project, taskId);
  const value = Number(score);
  if (!Number.isFinite(value) || value < 0 || value > 100) throw new Error('Mutation score must be a number 0..100');
  requireQualityProjectPath(project);
  const quality = qualitySettings(project.path ?? null);
  return runTaskOperation(db, {
    operationId,
    action: 'test_mutation',
    request: { taskId: task.id, score: value },
    taskId: task.id,
    expectedRevision,
  }, () => {
    const current = db.prepare('SELECT * FROM tasks WHERE id = ?').get(task.id);
    if (isFinalStatus(current.status)) {
      throw new Error(`Cannot record mutation score for closed task ${current.id}: ${TASK_STATUSES[current.status]}`);
    }
    if (current.mutation_score !== null && current.mutation_score !== undefined && Number(current.mutation_score) === value) {
      return { task: current, mutation_score: value, tdd: tddStatus(db, current, quality) };
    }
    db.prepare('UPDATE tasks SET mutation_score = ?, updated_at = ?, revision = revision + 1 WHERE id = ?')
      .run(value, now(), current.id);
    recordEvent(db, current, 'mutation_score', { note: String(value) });
    const updated = db.prepare('SELECT * FROM tasks WHERE id = ?').get(current.id);
    return { task: updated, mutation_score: value, tdd: tddStatus(db, updated, quality) };
  });
}

export function retro(db, project) {
  const quality = qualitySettings(project.path ?? null);
  const tasks = listTasks(db, project);
  const tddTasks = tasks.filter((task) => task.tdd_required === 1 || tddRequiredFor(quality, taskTags(task)));
  const tddStatuses = tddTasks.map((task) => ({ task, status: tddStatus(db, task, quality) }));
  const adherent = tddStatuses.filter(({ status }) => status.required && status.failing_test_exists && status.tests_pass);
  const minAdherence = Number(quality.tdd.min_adherence ?? 0.8);
  const adherence = tddTasks.length ? adherent.length / tddTasks.length : null;

  const scored = tasks.filter((task) => task.score !== null && task.score !== undefined);
  const average_score = scored.length
    ? Number((scored.reduce((sum, task) => sum + Number(task.score), 0) / scored.length).toFixed(2))
    : null;

  const groupSums = new Map();
  for (const task of tasks) {
    if (!task.score_breakdown) continue;
    const parsed = parseJson(task.score_breakdown, null);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) continue;
    for (const [key, value] of Object.entries(parsed)) {
      if (!Number.isFinite(Number(value))) continue;
      const current = groupSums.get(key) ?? { sum: 0, count: 0 };
      current.sum += Number(value);
      current.count += 1;
      groupSums.set(key, current);
    }
  }
  const score_by_group = Object.fromEntries([...groupSums.entries()].map(([key, value]) => [key, Number((value.sum / value.count).toFixed(2))]));

  const reopened = db.prepare(`
    SELECT DISTINCT te.task_id FROM task_events te
    JOIN tasks t ON t.id = te.task_id
    WHERE t.project_id = ? AND te.action = 'reopened'
    ORDER BY te.task_id
  `).all(project.id).map((row) => row.task_id);
  const notDone = tasks.filter((task) => task.status === 'not_done').map((task) => task.id);

  const blockedRows = db.prepare(`
    SELECT te.note FROM task_events te
    JOIN tasks t ON t.id = te.task_id
    WHERE t.project_id = ? AND (te.to_status = 'blocked' OR te.action = 'status:blocked')
    ORDER BY te.id
  `).all(project.id);
  const repairRows = db.prepare(`
    SELECT tr.error FROM test_repairs tr
    JOIN tasks t ON t.id = tr.task_id
    WHERE t.project_id = ? AND tr.error IS NOT NULL AND TRIM(tr.error) <> ''
  `).all(project.id);
  const reasonCounts = new Map();
  const addReason = (value) => {
    const reason = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 160) || 'blocked without reason';
    reasonCounts.set(reason, (reasonCounts.get(reason) ?? 0) + 1);
  };
  for (const row of blockedRows) {
    if (row.note) addReason(String(row.note).replace(/^repair limit \d+ reached$/, 'repair limit reached'));
  }
  for (const row of repairRows) addReason(row.error);
  if (!reasonCounts.size && tasks.some((task) => task.status === 'blocked')) addReason('blocked without reason');
  const blockedReasons = [...reasonCounts.entries()]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));

  const improvements = [];
  if (adherence !== null && adherence < minAdherence) {
    improvements.push(`TDD adherence ${Math.round(adherence * 100)}% is below ${Math.round(minAdherence * 100)}%: require a recorded failing test before starting code tasks.`);
  }
  if (reopened.length || notDone.length) {
    improvements.push(`Rework detected (${reopened.length} reopened, ${notDone.length} not_done): strengthen DoR and verify edge cases before closing.`);
  }
  if (blockedReasons.length) {
    improvements.push(`Top blocked reason: ${blockedReasons[0].reason} — resolve it before the next slice.`);
  }
  if (average_score !== null && average_score < Number(quality.pass)) {
    improvements.push(`Average score ${average_score} is below pass ${quality.pass}: strengthen acceptance checks and report self-check.`);
  }
  const ungatedTasks = tasks.length - tddTasks.length;
  const warning = tddTasks.length === 0
    ? (tasks.length === 0
      ? 'No tasks yet: TDD adherence cannot be evaluated.'
      : `No gated tasks: TDD adherence cannot be evaluated (${ungatedTasks} ungated/legacy task${ungatedTasks === 1 ? '' : 's'}).`)
    : null;
  if (warning && !improvements.length) improvements.push(warning);
  if (!improvements.length) {
    improvements.push('Process is stable: keep the TDD cycle and update lessons after each failed task.');
  }

  return {
    generatedAt: now(),
    project: project.code,
    tasks: tasks.length,
    gatedTasks: tddTasks.length,
    ungatedTasks,
    warning,
    tdd: {
      required: tddTasks.length,
      gated: tddTasks.length,
      ungated: ungatedTasks,
      adherent: adherent.length,
      adherence,
      min_adherence: minAdherence,
    },
    average_score,
    score_by_group,
    rework: { count: reopened.length, task_ids: reopened, not_done: notDone },
    blockedReasons,
    improvements: improvements.slice(0, 2),
  };
}

export function createReport(db, {
  project,
  taskId,
  force = false,
  dryRun = false,
  operationId = null,
  expectedRevision = undefined,
}) {
  requireProjectPath(project);
  const task = findTask(db, project, taskId);
  return runTaskOperation(db, {
    operationId,
    action: 'task_report',
    request: { taskId: task.id, force: Boolean(force), dryRun: Boolean(dryRun) },
    taskId: task.id,
    expectedRevision,
    shouldRecord: (result) => !dryRun && result?.action !== undefined,
  }, () => {
    const file = reportFile(project, task.id);
    const relative = path.posix.join('.ai', 'reports', `${task.id}.md`);
    const exists = fs.existsSync(file);
    if (exists && !force) return { file, relative, action: 'kept' };
    const quality = qualitySettings(project.path ?? null);
    const criteriaFile = project.path
      ? path.relative(project.path, quality.file).split(path.sep).join('/')
      : '.ai/quality.yml';
    const content = `# ${task.id}. ${task.description}

## 1. Why
What task we solved and what result was considered success.

## 2. What we did and how
What we changed, where the edits are (files, commits), how we verified.
For code tasks: RED (failing test before implementation) and GREEN (passing test after).

## 3. Result
What we got, what remains, where to see the result.
Score: —/${quality.max}. Pass threshold: ${quality.pass}. Criteria: ${criteriaFile}.

## 4. Self-check
1. What goal did I pursue and did I achieve it?
2. What did I check to be sure the goal is achieved?
3. What could go wrong and how did I exclude it?
`;
    if (!dryRun) writeFileAtomic(file, content);
    return { file, relative, action: exists ? 'replaced' : 'created', dryRun };
  });
}

export function renderTasks(project, tasks) {
  const lines = [
    `# Tasks of project ${project.code}`,
    '',
    'Generated from AKS. Do not edit manually.',
    '',
    '| ID | Description | Status |',
    '|---|---|---|',
  ];
  for (const task of tasks) {
    const description = String(task.description).replace(/\|/g, '\\|');
    lines.push(`| ${task.id} | ${description} | ${TASK_STATUSES[task.status]} |`);
  }
  lines.push('');
  return lines.join('\n');
}

export function syncTasksFile(db, project, { dryRun = false, lockTimeoutMs = 5000 } = {}) {
  if (!project.path) return { file: null, action: 'skipped', reason: 'project has no path' };
  const file = path.join(project.path, '.ai', 'TASKS.md');
  const render = () => renderTasks(project, listTasks(db, project));
  if (dryRun) {
    const content = render();
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    return { file, action: current === content ? 'kept' : current === null ? 'created' : 'updated', dryRun };
  }
  return withFileLock(file, () => {
    const content = render();
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (current === content) return { file, action: 'kept' };
    writeFileAtomic(file, content);
    return { file, action: current === null ? 'created' : 'updated' };
  }, { timeoutMs: lockTimeoutMs });
}

export function taskSummary(db, project) {
  const rows = db.prepare('SELECT status, COUNT(*) AS count FROM tasks WHERE project_id = ? GROUP BY status').all(project.id);
  const total = rows.reduce((sum, row) => sum + Number(row.count), 0);
  return { total, byStatus: Object.fromEntries(rows.map((row) => [row.status, Number(row.count)])) };
}

export function formatTask(task) {
  const details = [];
  const tags = taskTags(task);
  if (task.role) details.push(`role ${task.role}`);
  if (task.assignee) details.push(`assignee ${task.assignee}`);
  if (task.kind) details.push(`kind ${task.kind}`);
  if (tags.length) details.push(tags.join(','));
  if (task.score !== null && task.score !== undefined) details.push(`score ${task.score}/10`);
  if (task.report_path) details.push(task.report_path);
  const main = `${task.id}  ${TASK_STATUSES[task.status]}  ${task.description}${details.length ? `  (${details.join(', ')})` : ''}`;
  const links = Array.isArray(task.tracker_links) ? task.tracker_links : [];
  if (!links.length) return main;
  const trackerLines = links.map((link) => {
    const url = link.external_url ?? link.url ?? null;
    const state = link.sync_state ? ` (${link.sync_state})` : '';
    return `Tracker: ${link.external_key}${url ? ` ${url}` : ''}${state}`;
  });
  return [main, ...trackerLines].join('\n');
}

export const COMMENT_BODY_LIMIT = 20000;
export const ARTIFACT_NAME_LIMIT = 200;
const COMMENT_AUTHOR_LIMIT = 120;
const SOURCE_LIMIT = 64;
const EXTERNAL_ID_LIMIT = 256;
const SOURCE_REF_LIMIT = 1000;
const ARTIFACT_KIND_LIMIT = 60;
const ARTIFACT_PATH_LIMIT = 1000;
const ARTIFACT_URL_LIMIT = 2000;
const ARTIFACT_METADATA_LIMIT = 64000;

function normalizeCommentBody(value) {
  if (typeof value !== 'string') throw new Error('Comment body is required');
  const text = value.trim();
  if (!text) throw new Error('Comment body is required');
  if (text.length > COMMENT_BODY_LIMIT) {
    throw new Error(`Comment body is too long (max ${COMMENT_BODY_LIMIT} characters)`);
  }
  return text;
}

function optionalText(value, label, max) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error(`${label} must be a string`);
  const text = value.trim();
  if (!text) return null;
  if (text.length > max) throw new Error(`${label} is too long (max ${max} characters)`);
  return text;
}

function requiredText(value, label, max) {
  if (typeof value !== 'string') throw new Error(`${label} is required`);
  const text = value.trim();
  if (!text) throw new Error(`${label} is required`);
  if (text.length > max) throw new Error(`${label} is too long (max ${max} characters)`);
  return text;
}

function normalizeSource(value) {
  if (value === undefined || value === null || String(value).trim() === '') return 'local';
  if (typeof value !== 'string') throw new Error('source must be a string');
  const source = value.trim().toLowerCase();
  if (source.length > SOURCE_LIMIT || !/^[a-z0-9][a-z0-9._-]*$/.test(source)) {
    throw new Error(`Invalid source: ${value}`);
  }
  return source;
}

function normalizeExternalId(value) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' && typeof value !== 'number') throw new Error('externalId must be a string');
  const text = String(value).trim();
  if (!text) return null;
  if (text.length > EXTERNAL_ID_LIMIT) throw new Error(`externalId is too long (max ${EXTERNAL_ID_LIMIT} characters)`);
  return text;
}

function normalizeArtifactUrl(value) {
  const text = optionalText(value, 'Artifact url', ARTIFACT_URL_LIMIT);
  if (!text) return null;
  let parsed;
  try {
    parsed = new URL(text);
  } catch {
    throw new Error(`Artifact url is not a valid URL: ${text}`);
  }
  if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error('Artifact url must use http or https');
  return text;
}

function normalizeOptionalSha256(value) {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/i.test(value.trim())) {
    throw new Error('Artifact sha256 must be a 64-character hex string');
  }
  return value.trim().toLowerCase();
}

function normalizeOptionalSize(value) {
  if (value === undefined || value === null || value === '') return null;
  const size = Number(value);
  if (!Number.isSafeInteger(size) || size < 0) throw new Error('Artifact size must be a non-negative integer');
  return size;
}

function normalizeMetadata(value) {
  if (value === undefined || value === null) return {};
  let parsed = value;
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return {};
    try {
      parsed = JSON.parse(text);
    } catch {
      throw new Error('Artifact metadata must be valid JSON object');
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Artifact metadata must be a JSON object');
  }
  const encoded = JSON.stringify(parsed);
  if (encoded.length > ARTIFACT_METADATA_LIMIT) {
    throw new Error(`Artifact metadata is too large (max ${ARTIFACT_METADATA_LIMIT} bytes)`);
  }
  return parsed;
}

function parseMetadataRow(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

function plainComment(row) {
  return {
    id: row.id,
    task_id: row.task_id,
    author: row.author ?? null,
    body: row.body,
    source: row.source,
    external_id: row.external_id ?? null,
    source_ref: row.source_ref ?? null,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function plainArtifact(row) {
  return {
    id: row.id,
    task_id: row.task_id,
    name: row.name,
    kind: row.kind ?? null,
    path: row.path ?? null,
    url: row.url ?? null,
    sha256: row.sha256 ?? null,
    size: row.size ?? null,
    source: row.source,
    external_id: row.external_id ?? null,
    metadata: parseMetadataRow(row.metadata),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

function parseEntityId(value, label) {
  const id = parseId(value);
  if (!id) throw new Error(`${label} must be a positive integer`);
  return id;
}

function findCommentForProject(db, project, id, taskId = undefined) {
  const commentId = parseEntityId(id, 'Comment ID');
  const row = db.prepare(`SELECT c.* FROM task_comments c JOIN tasks t ON t.id = c.task_id
    WHERE c.id = ? AND t.project_id = ?`).get(commentId, project.id);
  if (!row) throw new Error(`Comment not found: ${commentId}`);
  if (taskId !== undefined && taskId !== null && String(taskId).trim() !== '') {
    const task = findTask(db, project, taskId);
    if (row.task_id !== task.id) throw new Error(`Comment ${row.id} belongs to another task (${row.task_id})`);
  }
  return row;
}

function findArtifactForProject(db, project, id, taskId = undefined) {
  const artifactId = parseEntityId(id, 'Artifact ID');
  const row = db.prepare(`SELECT a.* FROM task_artifacts a JOIN tasks t ON t.id = a.task_id
    WHERE a.id = ? AND t.project_id = ?`).get(artifactId, project.id);
  if (!row) throw new Error(`Artifact not found: ${artifactId}`);
  if (taskId !== undefined && taskId !== null && String(taskId).trim() !== '') {
    const task = findTask(db, project, taskId);
    if (row.task_id !== task.id) throw new Error(`Artifact ${row.id} belongs to another task (${row.task_id})`);
  }
  return row;
}

function hashFile(file) {
  let handle;
  try {
    handle = fs.openSync(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error(`Artifact file not found: ${file}`);
    throw new Error(`Cannot read artifact file: ${file}`);
  }
  try {
    const hash = crypto.createHash('sha256');
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let size = 0;
    for (;;) {
      const bytes = fs.readSync(handle, buffer, 0, buffer.length, null);
      if (!bytes) break;
      hash.update(buffer.subarray(0, bytes));
      size += bytes;
    }
    return { sha256: hash.digest('hex'), size };
  } finally {
    fs.closeSync(handle);
  }
}

function isInsideRoot(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function resolveArtifactPath(project, rawPath) {
  if (!project?.path) throw projectPathError(project);
  const raw = requiredText(rawPath, 'Artifact path', ARTIFACT_PATH_LIMIT);
  if (raw.includes('\0')) throw new Error('Artifact path contains an invalid character');
  let rootReal;
  try {
    rootReal = fs.realpathSync(project.path);
  } catch {
    throw new Error(`Project path does not exist: ${project.path}`);
  }
  const root = path.resolve(rootReal);
  const candidate = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(root, raw);
  if (!isInsideRoot(root, candidate)) throw new Error(`Artifact path must stay inside the project root: ${raw}`);
  let realCandidate;
  try {
    realCandidate = fs.realpathSync(candidate);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') throw new Error(`Artifact file not found: ${raw}`);
    throw new Error(`Cannot access artifact path: ${raw}`);
  }
  if (!isInsideRoot(root, realCandidate)) throw new Error(`Artifact path must stay inside the project root: ${raw}`);
  let stat;
  try {
    stat = fs.statSync(realCandidate);
  } catch {
    throw new Error(`Artifact file not found: ${raw}`);
  }
  if (!stat.isFile()) throw new Error(`Artifact path is not a regular file: ${raw}`);
  return { path: raw, realPath: realCandidate };
}

export function listTaskComments(db, { project, taskId } = {}) {
  if (!project?.id) throw new Error('Project is required');
  const task = findTask(db, project, taskId);
  return db.prepare('SELECT * FROM task_comments WHERE task_id = ? ORDER BY id').all(task.id).map(plainComment);
}

export function addTaskComment(db, {
  project,
  taskId,
  body,
  author = null,
  source = 'local',
  externalId = undefined,
  external_id = undefined,
  sourceRef = null,
  source_ref = undefined,
} = {}) {
  if (!project?.id) throw new Error('Project is required');
  const cleanBody = normalizeCommentBody(body);
  const cleanAuthor = optionalText(author, 'Comment author', COMMENT_AUTHOR_LIMIT);
  const cleanSource = normalizeSource(source);
  const cleanExternalId = normalizeExternalId(externalId ?? external_id);
  const cleanSourceRef = optionalText(sourceRef ?? source_ref, 'Comment source_ref', SOURCE_REF_LIMIT);
  return transaction(db, () => {
    const task = findTask(db, project, taskId);
    const timestamp = now();
    if (cleanExternalId) {
      const existing = db.prepare('SELECT * FROM task_comments WHERE task_id = ? AND source = ? AND external_id = ?')
        .get(task.id, cleanSource, cleanExternalId);
      if (existing) {
        if (existing.body === cleanBody && (existing.author ?? null) === cleanAuthor && (existing.source_ref ?? null) === cleanSourceRef) {
          return plainComment(existing);
        }
        const updatedAt = Math.max(timestamp, Number(existing.updated_at || 0) + 1);
        db.prepare('UPDATE task_comments SET body = ?, author = ?, source_ref = ?, updated_at = ? WHERE id = ?')
          .run(cleanBody, cleanAuthor, cleanSourceRef, updatedAt, existing.id);
        return plainComment(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(existing.id));
      }
    }
    const info = db.prepare(`INSERT INTO task_comments(task_id, author, body, source, external_id, source_ref, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(task.id, cleanAuthor, cleanBody, cleanSource, cleanExternalId, cleanSourceRef, timestamp, timestamp);
    return plainComment(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(Number(info.lastInsertRowid)));
  });
}

export function upsertTaskComment(db, options = {}) {
  const externalId = options.externalId ?? options.external_id;
  if (externalId === undefined || externalId === null || String(externalId).trim() === '') {
    throw new Error('External comment upsert requires externalId');
  }
  return addTaskComment(db, options);
}

export function updateTaskComment(db, { project, id, taskId = undefined, body, author = undefined } = {}) {
  if (!project?.id) throw new Error('Project is required');
  const cleanBody = normalizeCommentBody(body);
  const cleanAuthor = author === undefined ? undefined : optionalText(author, 'Comment author', COMMENT_AUTHOR_LIMIT);
  return transaction(db, () => {
    const existing = findCommentForProject(db, project, id, taskId);
    const nextAuthor = cleanAuthor === undefined ? existing.author : cleanAuthor;
    const updatedAt = Math.max(now(), Number(existing.updated_at || 0) + 1);
    db.prepare('UPDATE task_comments SET body = ?, author = ?, updated_at = ? WHERE id = ?')
      .run(cleanBody, nextAuthor, updatedAt, existing.id);
    return plainComment(db.prepare('SELECT * FROM task_comments WHERE id = ?').get(existing.id));
  });
}

export function deleteTaskComment(db, { project, id, taskId = undefined } = {}) {
  if (!project?.id) throw new Error('Project is required');
  return transaction(db, () => {
    const existing = findCommentForProject(db, project, id, taskId);
    db.prepare('DELETE FROM task_comments WHERE id = ?').run(existing.id);
    return { deleted: true, id: existing.id, task_id: existing.task_id };
  });
}

export function listTaskArtifacts(db, { project, taskId } = {}) {
  if (!project?.id) throw new Error('Project is required');
  const task = findTask(db, project, taskId);
  return db.prepare('SELECT * FROM task_artifacts WHERE task_id = ? ORDER BY id').all(task.id).map(plainArtifact);
}

export function addTaskArtifact(db, {
  project,
  taskId,
  name,
  kind = null,
  path: artifactPath = null,
  url = null,
  sha256 = undefined,
  size = undefined,
  metadata = undefined,
  source = 'local',
  externalId = undefined,
  external_id = undefined,
} = {}) {
  if (!project?.id) throw new Error('Project is required');
  const cleanName = requiredText(name, 'Artifact name', ARTIFACT_NAME_LIMIT);
  const cleanKind = optionalText(kind, 'Artifact kind', ARTIFACT_KIND_LIMIT);
  const cleanSource = normalizeSource(source);
  const cleanExternalId = normalizeExternalId(externalId ?? external_id);
  const cleanMetadata = normalizeMetadata(metadata);
  const metadataText = JSON.stringify(cleanMetadata);
  const cleanUrl = normalizeArtifactUrl(url);
  if (artifactPath !== undefined && artifactPath !== null && typeof artifactPath !== 'string') {
    throw new Error('Artifact path must be a string');
  }
  const rawPath = typeof artifactPath === 'string' && artifactPath.trim() ? artifactPath.trim() : null;
  let cleanPath = null;
  let digest = {
    sha256: normalizeOptionalSha256(sha256),
    size: normalizeOptionalSize(size),
  };
  if (rawPath) {
    const resolved = resolveArtifactPath(project, rawPath);
    cleanPath = resolved.path;
    digest = hashFile(resolved.realPath);
  }
  if (!cleanPath && !cleanUrl) throw new Error('Artifact requires path or url');
  return transaction(db, () => {
    const task = findTask(db, project, taskId);
    const timestamp = now();
    if (cleanExternalId) {
      const existing = db.prepare('SELECT * FROM task_artifacts WHERE task_id = ? AND source = ? AND external_id = ?')
        .get(task.id, cleanSource, cleanExternalId);
      if (existing) {
        const same = existing.name === cleanName
          && (existing.kind ?? null) === cleanKind
          && (existing.path ?? null) === cleanPath
          && (existing.url ?? null) === cleanUrl
          && (existing.sha256 ?? null) === digest.sha256
          && (existing.size ?? null) === digest.size
          && existing.metadata === metadataText;
        if (same) return plainArtifact(existing);
        const updatedAt = Math.max(timestamp, Number(existing.updated_at || 0) + 1);
        db.prepare(`UPDATE task_artifacts SET name = ?, kind = ?, path = ?, url = ?, sha256 = ?, size = ?, metadata = ?, updated_at = ?
          WHERE id = ?`).run(cleanName, cleanKind, cleanPath, cleanUrl, digest.sha256, digest.size, metadataText, updatedAt, existing.id);
        return plainArtifact(db.prepare('SELECT * FROM task_artifacts WHERE id = ?').get(existing.id));
      }
    }
    const info = db.prepare(`INSERT INTO task_artifacts(task_id, name, kind, path, url, sha256, size, source, external_id, metadata, created_at, updated_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      task.id, cleanName, cleanKind, cleanPath, cleanUrl, digest.sha256, digest.size,
      cleanSource, cleanExternalId, metadataText, timestamp, timestamp,
    );
    return plainArtifact(db.prepare('SELECT * FROM task_artifacts WHERE id = ?').get(Number(info.lastInsertRowid)));
  });
}

export function upsertTaskArtifact(db, options = {}) {
  const externalId = options.externalId ?? options.external_id;
  if (externalId === undefined || externalId === null || String(externalId).trim() === '') {
    throw new Error('External artifact upsert requires externalId');
  }
  return addTaskArtifact(db, options);
}

export function updateTaskArtifact(db, {
  project,
  id,
  taskId = undefined,
  name = undefined,
  kind = undefined,
  path: artifactPath = undefined,
  url = undefined,
  metadata = undefined,
} = {}) {
  if (!project?.id) throw new Error('Project is required');
  return transaction(db, () => {
    const existing = findArtifactForProject(db, project, id, taskId);
    const nextName = name === undefined ? existing.name : requiredText(name, 'Artifact name', ARTIFACT_NAME_LIMIT);
    const nextKind = kind === undefined ? (existing.kind ?? null) : optionalText(kind, 'Artifact kind', ARTIFACT_KIND_LIMIT);
    let nextPath = existing.path ?? null;
    let nextUrl = existing.url ?? null;
    let nextSha = existing.sha256 ?? null;
    let nextSize = existing.size ?? null;
    if (artifactPath !== undefined) {
      if (artifactPath !== null && typeof artifactPath !== 'string') throw new Error('Artifact path must be a string');
      const raw = typeof artifactPath === 'string' ? artifactPath.trim() : '';
      if (!raw) {
        nextPath = null;
        nextSha = null;
        nextSize = null;
      } else {
        const resolved = resolveArtifactPath(project, raw);
        const digest = hashFile(resolved.realPath);
        nextPath = resolved.path;
        nextSha = digest.sha256;
        nextSize = digest.size;
      }
    }
    if (url !== undefined) {
      const cleanUrl = normalizeArtifactUrl(url);
      nextUrl = cleanUrl;
    }
    if (!nextPath && !nextUrl) throw new Error('Artifact requires path or url');
    const nextMetadata = metadata === undefined ? existing.metadata : JSON.stringify(normalizeMetadata(metadata));
    const updatedAt = Math.max(now(), Number(existing.updated_at || 0) + 1);
    db.prepare(`UPDATE task_artifacts SET name = ?, kind = ?, path = ?, url = ?, sha256 = ?, size = ?, metadata = ?, updated_at = ?
      WHERE id = ?`).run(nextName, nextKind, nextPath, nextUrl, nextSha, nextSize, nextMetadata, updatedAt, existing.id);
    return plainArtifact(db.prepare('SELECT * FROM task_artifacts WHERE id = ?').get(existing.id));
  });
}

export function deleteTaskArtifact(db, { project, id, taskId = undefined } = {}) {
  if (!project?.id) throw new Error('Project is required');
  return transaction(db, () => {
    const existing = findArtifactForProject(db, project, id, taskId);
    db.prepare('DELETE FROM task_artifacts WHERE id = ?').run(existing.id);
    return { deleted: true, id: existing.id, task_id: existing.task_id };
  });
}
