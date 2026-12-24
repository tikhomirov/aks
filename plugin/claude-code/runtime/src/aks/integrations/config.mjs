import fs from 'node:fs';
import path from 'node:path';
import { parse as parseYaml } from '../../../vendor/yaml/dist/index.js';
import { paths, writeFileAtomic } from '../paths.mjs';
import { KNOWN_PROVIDERS } from './adapter.mjs';
import { AKS_STATUSES, ASSIGNEE_POLICIES } from './mapping.mjs';

export const INTEGRATIONS_FILE = '.ai/integrations.yml';
export const DIRECTIONS = Object.freeze(['push', 'pull', 'both', 'off']);
export const IMPORT_POLICIES = Object.freeze(['off', 'backlog', 'active']);
export const COMMENT_POLICIES = Object.freeze(['off', 'pull']);
export const DOCUMENT_KNOWLEDGE_POLICIES = Object.freeze(['manual', 'off']);
export const GITHUB_DEFAULT_BASE_URL = 'https://api.github.com';
const GITHUB_REPOSITORY = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const AUTH_KINDS = new Set(['basic', 'bearer', 'pat', 'oauth', 'github-app']);
const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

export function secretsPath(p = paths()) {
  return path.join(p.configDir, 'secrets.env');
}

export function parseSecrets(text) {
  const out = {};
  for (const raw of String(text ?? '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!match) continue;
    const name = match[1];
    let value = match[2].trim();
    if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
      try {
        value = JSON.parse(value);
      } catch {
        value = value.slice(1, -1);
      }
    } else if (value.startsWith("'") && value.endsWith("'") && value.length >= 2) {
      value = value.slice(1, -1);
    } else {
      const comment = value.search(/\s#/);
      if (comment >= 0) value = value.slice(0, comment).trim();
    }
    out[name] = value;
  }
  return out;
}

function serializeSecret(value) {
  const text = String(value ?? '');
  if (text.length > 0 && /^[A-Za-z0-9_./:@+=-]+$/.test(text)) return text;
  return JSON.stringify(text);
}

export function readSecretsFile(p = paths()) {
  const file = secretsPath(p);
  if (!fs.existsSync(file)) return {};
  return parseSecrets(fs.readFileSync(file, 'utf8'));
}

export function readSecrets({ p = paths(), env = process.env, keys = null } = {}) {
  const file = readSecretsFile(p);
  const names = keys ? [...keys] : Object.keys(file);
  const out = {};
  for (const name of names) {
    const value = env?.[name] ?? file[name];
    if (value !== undefined && value !== '') out[name] = value;
  }
  return out;
}

export function resolveSecret(ref, { p = paths(), env = process.env } = {}) {
  const name = String(ref ?? '').trim();
  if (!name) throw new Error('Secret reference is not configured');
  if (!SECRET_NAME.test(name)) throw new Error(`Invalid secret reference: ${name}`);
  const fromEnv = env?.[name];
  if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
  const file = readSecretsFile(p);
  if (file[name] !== undefined && file[name] !== '') return file[name];
  throw new Error(`Secret ${name} is not set (environment or ${secretsPath(p)})`);
}

export function writeSecrets(values, { p = paths() } = {}) {
  const existing = readSecretsFile(p);
  const merged = { ...existing, ...values };
  const lines = [
    '# AKS secrets: KEY=VALUE, mode 0600. Do not commit this file.',
    ...Object.keys(merged).sort().map((name) => {
      if (!SECRET_NAME.test(name)) throw new Error(`Invalid secret name: ${name}`);
      return `${name}=${serializeSecret(merged[name])}`;
    }),
  ];
  const file = secretsPath(p);
  writeFileAtomic(file, `${lines.join('\n')}\n`, { mode: 0o600 });
  if (process.platform !== 'win32') {
    try { fs.chmodSync(file, 0o600); } catch { /* best effort */ }
  }
  return file;
}


export function normalizeGithubRepository(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  if (!GITHUB_REPOSITORY.test(text)) {
    throw new Error(`Invalid GitHub repository "${text}": expected owner/repo`);
  }
  const [owner, repo] = text.split('/');
  if (owner === '.' || owner === '..' || repo === '.' || repo === '..') {
    throw new Error(`Invalid GitHub repository "${text}": expected owner/repo`);
  }
  return `${owner}/${repo}`;
}

export function resolveGithubRepository(source) {
  if (typeof source === 'string') return normalizeGithubRepository(source);
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const repository = source.repository;
  const owner = source.owner;
  const repo = source.repo;
  if (nonEmpty(repository)) return normalizeGithubRepository(String(repository).trim());
  const hasOwner = nonEmpty(owner);
  const hasRepo = nonEmpty(repo);
  if (hasOwner && hasRepo) {
    return normalizeGithubRepository(`${String(owner).trim()}/${String(repo).trim()}`);
  }
  if (hasOwner || hasRepo) {
    throw new Error('GitHub repository requires both owner and repo');
  }
  return null;
}

export function validateBaseUrl(value) {
  const text = String(value ?? '').trim();
  if (!text) throw new Error('baseUrl is required (--url https://...)');
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`Invalid baseUrl: ${text}`);
  }
  if (url.username || url.password) throw new Error('baseUrl must not contain credentials');
  if (url.search || url.hash) throw new Error('baseUrl must not contain a query string or fragment');
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname.toLowerCase()))) {
    throw new Error('baseUrl must use https (http is allowed only for localhost)');
  }
  const pathname = url.pathname.replace(/\/+$/, '');
  return `${url.origin}${pathname}`;
}

export function validateAuthKind(value) {
  const kind = String(value ?? 'pat').trim().toLowerCase();
  if (!AUTH_KINDS.has(kind)) throw new Error(`auth kind must be one of ${[...AUTH_KINDS].join(', ')}`);
  return kind;
}

export function validateSecretRef(value) {
  const ref = String(value ?? '').trim();
  if (!ref) throw new Error('Need --secret-env <ENV> (a token reference, not a token value)');
  if (!SECRET_NAME.test(ref)) throw new Error('--secret-env must be an environment variable name (letters, digits, underscore)');
  return ref;
}

function nonEmpty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validAssigneeTarget(value) {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!isPlainObject(value)) return false;
  return ['name', 'id', 'key', 'accountId'].some((key) => (
    value[key] !== undefined && value[key] !== null && String(value[key]).trim().length > 0
  ));
}

function validateTrackerFields(label, fields, errors) {
  if (fields.assignee !== undefined) {
    const policy = typeof fields.assignee === 'string' ? fields.assignee.trim().toLowerCase() : '';
    if (!ASSIGNEE_POLICIES.includes(policy)) {
      errors.push(`${label}.fields.assignee: expected ${ASSIGNEE_POLICIES.join('|')}`);
    }
  }
  if (fields.assignee_map !== undefined) {
    if (!isPlainObject(fields.assignee_map)) {
      errors.push(`${label}.fields.assignee_map: expected an object mapping AKS assignee -> Jira user`);
    } else {
      for (const [key, value] of Object.entries(fields.assignee_map)) {
        if (!validAssigneeTarget(value)) {
          errors.push(`${label}.fields.assignee_map.${key}: expected a Jira user name/id/accountId string or object`);
        }
      }
    }
  }
  if (fields.owner !== undefined && !validAssigneeTarget(fields.owner)) {
    errors.push(`${label}.fields.owner: expected a Jira user name/id/accountId string or object`);
  }
  if (fields.priority !== undefined) {
    const validPriority = (typeof fields.priority === 'string' && fields.priority.trim().length > 0)
      || (isPlainObject(fields.priority) && Object.keys(fields.priority).length > 0);
    if (!validPriority) {
      errors.push(`${label}.fields.priority: expected a non-empty string or object (priority sync is deferred and ignored)`);
    }
  }
}

function validateTrackerStatus(label, status, errors) {
  for (const mapName of ['pull', 'pullById']) {
    if (status[mapName] === undefined) continue;
    if (!isPlainObject(status[mapName])) {
      errors.push(`${label}.status.${mapName}: expected a mapping of status/id -> AKS status`);
      continue;
    }
    for (const [key, value] of Object.entries(status[mapName])) {
      const mapped = typeof value === 'string' ? value.trim() : '';
      if (!AKS_STATUSES.includes(mapped)) {
        errors.push(`${label}.status.${mapName}.${key}: expected one of ${AKS_STATUSES.join('|')}`);
      }
    }
  }
}

export function validateIntegrationsConfig(input) {
  let config = input;
  if (typeof input === 'string') {
    try {
      config = parseYaml(input);
    } catch (error) {
      return { ok: false, errors: [`integrations.yml: invalid YAML: ${error.message}`], config: null };
    }
  }
  if (!isPlainObject(config)) {
    return { ok: false, errors: ['integrations.yml: expected a mapping at the top level'], config: null };
  }
  const errors = [];
  if (config.version !== 1) errors.push('version: expected 1');
  if (!Array.isArray(config.trackers)) {
    errors.push('trackers: expected an array');
  } else {
    const seen = new Set();
    config.trackers.forEach((entry, index) => {
      const label = `trackers[${index}]`;
      if (!isPlainObject(entry)) {
        errors.push(`${label}: expected an object`);
        return;
      }
      const id = nonEmpty(entry.id) ? entry.id.trim() : '';
      if (!id) errors.push(`${label}.id: required`);
      else if (seen.has(id)) errors.push(`${label}.id: duplicate ${id}`);
      else seen.add(id);

      const provider = nonEmpty(entry.provider) ? entry.provider.trim().toLowerCase() : '';
      if (!provider) errors.push(`${label}.provider: required`);
      else if (!KNOWN_PROVIDERS.includes(provider)) {
        errors.push(`${label}.provider: unknown provider ${provider} (known: ${KNOWN_PROVIDERS.join(', ')})`);
      }

      if (!nonEmpty(entry.account)) errors.push(`${label}.account: required`);
      if (!DIRECTIONS.includes(entry.direction)) {
        errors.push(`${label}.direction: expected ${DIRECTIONS.join('|')}`);
      }
      if (provider === 'jira' && !nonEmpty(entry.project)) errors.push(`${label}.project: required for jira`);
      if (provider === 'confluence' && !nonEmpty(entry.space)) errors.push(`${label}.space: required for confluence`);
      if (provider === 'github') {
        try {
          const repository = resolveGithubRepository({
            repository: entry.repository,
            owner: entry.owner,
            repo: entry.repo,
          });
          if (!repository) {
            errors.push(`${label}.repository: required for github (owner/repo or owner + repo)`);
          }
        } catch (error) {
          errors.push(`${label}.repository: ${error.message}`);
        }
      }
      if (entry.labels !== undefined && (!Array.isArray(entry.labels) || entry.labels.some((item) => typeof item !== 'string'))) {
        errors.push(`${label}.labels: expected an array of strings`);
      }
      for (const key of ['status', 'fields', 'sync', 'documents']) {
        if (entry[key] !== undefined && !isPlainObject(entry[key])) errors.push(`${label}.${key}: expected an object`);
      }
      if (isPlainObject(entry.status)) validateTrackerStatus(label, entry.status, errors);
      if (isPlainObject(entry.fields)) validateTrackerFields(label, entry.fields, errors);
      if (isPlainObject(entry.documents) && entry.documents.knowledge !== undefined) {
        const knowledge = typeof entry.documents.knowledge === 'string'
          ? entry.documents.knowledge.trim().toLowerCase()
          : '';
        if (!DOCUMENT_KNOWLEDGE_POLICIES.includes(knowledge)) {
          errors.push(`${label}.documents.knowledge: expected ${DOCUMENT_KNOWLEDGE_POLICIES.join('|')}`);
        }
      }
      const importPolicy = entry.import ?? entry.sync?.import;
      if (importPolicy !== undefined) {
        if (typeof importPolicy !== 'string' || !IMPORT_POLICIES.includes(importPolicy)) {
          errors.push(`${label}.sync.import: expected ${IMPORT_POLICIES.join('|')}`);
        }
      }
      const commentsPolicy = entry.comments ?? entry.sync?.comments;
      if (commentsPolicy !== undefined) {
        const normalized = typeof commentsPolicy === 'string' ? commentsPolicy.trim().toLowerCase() : '';
        if (!COMMENT_POLICIES.includes(normalized)) {
          errors.push(`${label}.sync.comments: expected ${COMMENT_POLICIES.join('|')}`);
        }
      }
    });
  }
  return { ok: errors.length === 0, errors, config };
}

export function integrationsFile(root = process.cwd()) {
  return path.join(root, INTEGRATIONS_FILE);
}

export function loadIntegrationsConfig(root = process.cwd()) {
  const file = integrationsFile(root);
  if (!fs.existsSync(file)) return { ok: true, exists: false, file, errors: [], config: null };
  try {
    const result = validateIntegrationsConfig(fs.readFileSync(file, 'utf8'));
    return { ...result, exists: true, file };
  } catch (error) {
    return { ok: false, exists: true, file, errors: [`integrations.yml: ${error.message}`], config: null };
  }
}
