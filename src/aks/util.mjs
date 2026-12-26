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
  const booleanFlags = new Set([
    'help', 'json', 'brief', 'dry-run', 'apply', 'all', 'all-projects', 'pin', 'replace', 'force', 'include-tool',
    'offline', 'update', 'upgrade', 'vacuum', 'archive-auto-proposed', 'include-proposed', 'pinned',
    'conflicts', 'read', 'write', 'admin', 'blocking', 'accept', 'reject', 'opencode', 'claude-mem', 'claude-code',
    'purge', 'yes', 'quiet', 'full', 'helpful', 'wrong', 'require-failing-test', 'require-dor',
    'suggest-rules', 'fail', 'confirm-human', 'wait', 'preserve-number',
    'local', 'remote', 'merge',
  ]);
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

function globalRegex(pattern) {
  if (pattern instanceof RegExp) return pattern.global ? pattern : new RegExp(pattern.source, `${pattern.flags}g`);
  const source = String(pattern ?? '').trim();
  if (!source) return null;
  const literal = source.match(/^\/([\s\S]+)\/([a-z]*)$/);
  if (literal) {
    try {
      const flags = literal[2].includes('g') ? literal[2] : `${literal[2]}g`;
      return new RegExp(literal[1], flags);
    } catch { /* fall through to a plain pattern */ }
  }
  return null;
}

function privateMatchers(patterns = []) {
  const out = [];
  for (const raw of Array.isArray(patterns) ? patterns : []) {
    if (raw instanceof RegExp) {
      out.push({ regex: globalRegex(raw), literal: null });
      continue;
    }
    if (typeof raw !== 'string') continue;
    const source = raw.trim();
    if (!source) continue;
    const regexLiteral = globalRegex(source);
    if (regexLiteral) {
      out.push({ regex: regexLiteral, literal: null });
      continue;
    }
    let regex = null;
    try {
      regex = new RegExp(source, 'g');
    } catch { /* not a valid regex: treat as a literal substring */ }
    out.push({ regex, literal: source });
  }
  return out;
}

export function redact(text, privatePatterns = []) {
  let out = String(text ?? '');
  out = out.replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[REDACTED:private-key]');
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[REDACTED:jwt]');
  out = out.replace(/\b(sk-[A-Za-z0-9_-]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b((?:sk|rk)_live_[A-Za-z0-9]{10,})\b/g, '[REDACTED]');
  out = out.replace(/\b(xox[abposr]-[A-Za-z0-9-]{10,})\b/g, '[REDACTED]');
  out = out.replace(/\b(AIza[0-9A-Za-z_-]{30,})\b/g, '[REDACTED]');
  out = out.replace(/\b(npm_[A-Za-z0-9]{30,})\b/g, '[REDACTED]');
  out = out.replace(/\b(glpat-[A-Za-z0-9_-]{20,})\b/g, '[REDACTED]');
  out = out.replace(/\b(gh[pousr]_[A-Za-z0-9]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b(AKIA[0-9A-Z]{12,})\b/g, '[REDACTED]');
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[REDACTED]');
  out = out.replace(/\b([a-z][a-z0-9+.-]*:\/\/[^:/\s]+:)([^@\s/]+)(@)/gi, '$1[REDACTED]$3');
  out = out.replace(/((?:api[_-]?key|access[_-]?token|refresh[_-]?token|secret[_-]?access[_-]?key|password|passwd|secret|token)["']?\s*[:=]\s*)(["']?)[^\s"',;}]+/gi, '$1$2[REDACTED]');
  for (const matcher of privateMatchers(privatePatterns)) {
    if (matcher.regex) {
      matcher.regex.lastIndex = 0;
      out = out.replace(matcher.regex, '[REDACTED]');
    }
    if (matcher.literal && out.includes(matcher.literal)) {
      out = out.split(matcher.literal).join('[REDACTED]');
    }
  }
  return out;
}

export function redactDeep(value, privatePatterns = []) {
  if (typeof value === 'string') return redact(value, privatePatterns);
  if (Array.isArray(value)) return value.map((item) => redactDeep(item, privatePatterns));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, redactDeep(item, privatePatterns)]));
  }
  return value;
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
  let fd;
  try {
    fd = fs.openSync(tmp, 'w', mode);
    fs.writeFileSync(fd, content);
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, file);
    try {
      const dir = fs.openSync(path.dirname(file), 'r');
      fs.fsyncSync(dir);
      fs.closeSync(dir);
    } catch { /* directory fsync is best effort */ }
  } catch (error) {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
    fs.rmSync(tmp, { force: true });
    throw error;
  }
}

export function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

export function withFileLock(target, fn, { timeoutMs = 5000, staleMs = 30000 } = {}) {
  const lock = `${target}.lock`;
  fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
  const started = Date.now();
  let fd;
  for (;;) {
    try {
      fd = fs.openSync(lock, 'wx', 0o600);
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        if (Date.now() - fs.statSync(lock).mtimeMs > staleMs) fs.rmSync(lock, { force: true });
      } catch { /* the holder may have released it */ }
      if (Date.now() - started >= timeoutMs) throw new Error(`Timeout waiting for lock: ${lock}`);
      sleepSync(25);
    }
  }
  try {
    return fn();
  } finally {
    try { fs.closeSync(fd); } catch { /* ignore */ }
    fs.rmSync(lock, { force: true });
  }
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
