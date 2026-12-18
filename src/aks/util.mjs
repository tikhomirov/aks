import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const now = () => Date.now();

export function sha1(value) {
  return crypto.createHash('sha1').update(String(value ?? '')).digest('hex');
}

export function hashText(value) {
  return crypto.createHash('sha256').update(String(value ?? '')).digest('hex');
}

export function normalizeText(value) {
  return String(value ?? '').replace(/\r\n/g, '\n').replace(/[ \t]+/g, ' ').trim();
}

export function compactText(value, max = 240) {
  const text = normalizeText(value).replace(/\s+/g, ' ');
  return text.length <= max ? text : `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function truncate(value, max) {
  const text = String(value ?? '');
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1)).trimEnd()}…`;
}

export function approxTokens(value) {
  return Math.ceil(String(value ?? '').length / 4);
}

export function slugify(value) {
  const map = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'c', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
  return String(value ?? '')
    .toLowerCase()
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'item';
}

export function parseId(value) {
  const text = String(value ?? '').trim();
  const match = text.match(/^[a-z]_?(\d+)$/i);
  if (match) return Number(match[1]);
  const num = Number(text);
  return Number.isFinite(num) && num > 0 ? num : null;
}

export function formatDate(ms) {
  if (!ms) return '—';
  return new Date(Number(ms)).toISOString().slice(0, 10);
}

export function parseArgs(argv) {
  const positional = [];
  const flags = {};
  const aliases = { '-n': '--limit', '-p': '--project', '-h': '--help', '-j': '--json' };
  const booleanFlags = new Set(['require-failing-test', 'suggest-rules', 'fail', 'confirm-human']);
  for (let i = 0; i < argv.length; i += 1) {
    let arg = argv[i];
    if (arg === '--') {
      positional.push(...argv.slice(i + 1));
      break;
    }
    arg = aliases[arg] ?? arg;
    if (arg.startsWith('--')) {
      const eq = arg.indexOf('=');
      if (eq > 2) {
        flags[arg.slice(2, eq)] = arg.slice(eq + 1);
      } else {
        const key = arg.slice(2);
        const next = argv[i + 1];
        if (booleanFlags.has(key)) {
          flags[key] = true;
        } else if (next !== undefined && (!next.startsWith('-') || next === '-')) {
          flags[key] = next;
          i += 1;
        } else {
          flags[key] = true;
        }
      }
    } else {
      positional.push(arg);
    }
  }
  return { positional, flags };
}

export function flag(flags, name, fallback = undefined) {
  const value = flags[name];
  return value === undefined ? fallback : value;
}

export function bool(flags, name) {
  return flags[name] === true || flags[name] === 'true' || flags[name] === '1';
}

export function redact(text) {
  let out = String(text ?? '');
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b(AKIA[0-9A-Z]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]');
  out = out.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|passwd|secret|token)\s*[:=]\s*)(["']?)[^\s"',;}]+/gi, '$1$2[REDACTED]');
  return out;
}

export function toFtsQuery(query) {
  const terms = String(query ?? '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}_-]+/u)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 16);
  if (terms.length === 0) return '';
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ');
}

export function writeFileAtomic(file, content, { mode = 0o600 } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

export function backupFile(file) {
  if (!fs.existsSync(file)) return null;
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const target = `${file}.bak-${stamp}`;
  fs.copyFileSync(file, target);
  return target;
}

const MANAGED_START = '<!-- aks:managed:start -->';
const MANAGED_END = '<!-- aks:managed:end -->';

export function upsertManagedBlock(file, body, { dryRun = false, backup = true } = {}) {
  const block = `${MANAGED_START}\n${String(body).trim()}\n${MANAGED_END}`;
  const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
  const start = existing.indexOf(MANAGED_START);
  const end = existing.indexOf(MANAGED_END);
  let next;
  if (start >= 0 && end > start) {
    next = existing.slice(0, start) + block + existing.slice(end + MANAGED_END.length);
  } else if (existing.trim()) {
    if (backup && !dryRun) backupFile(file);
    next = `${existing.trimEnd()}\n\n${block}\n`;
  } else {
    next = `${block}\n`;
  }
  if (dryRun) return { file, changed: next !== existing };
  if (next !== existing) writeFileAtomic(file, next);
  return { file, changed: next !== existing };
}

export function readJson(file, fallback = null) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function writeJson(file, value, opts = {}) {
  writeFileAtomic(file, `${JSON.stringify(value, null, 2)}\n`, opts);
}

export function symmetricDiff(a, b) {
  const left = JSON.stringify(a);
  const right = JSON.stringify(b);
  return left !== right;
}

export function escapeSqlString(value) {
  return String(value).replace(/'/g, "''");
}

export function chunk(array, size) {
  const out = [];
  for (let i = 0; i < array.length; i += size) out.push(array.slice(i, i + size));
  return out;
}
