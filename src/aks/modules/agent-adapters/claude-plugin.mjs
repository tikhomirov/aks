import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { repoRoot } from '../../paths.mjs';
import { backupFile, readJson, writeFileAtomic, writeJson } from '../../util.mjs';

const PLUGIN_ID = 'aks@aks';
const MARKETPLACE_NAME = 'aks';
const MANAGED_START = '<!-- aks:managed:start -->';
const MANAGED_END = '<!-- aks:managed:end -->';

const MARKETPLACE_ROOT = repoRoot;
const PLUGIN_ROOT = path.join(repoRoot, 'plugin', 'claude-code');
const RUNTIME_REQUIRED_FILES = [
  'plugin/claude-code/runtime/bin/aks',
  'plugin/claude-code/runtime/src/aks/cli.mjs',
  'plugin/claude-code/runtime/vendor/yaml/dist/index.js',
  'plugin/claude-code/runtime/vendor/yaml/package.json',
];

function readPackageVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
    return pkg.version;
  } catch {
    try {
      const plugin = JSON.parse(fs.readFileSync(path.join(PLUGIN_ROOT, '.claude-plugin', 'plugin.json'), 'utf8'));
      return plugin.version;
    } catch {
      return '0.0.0';
    }
  }
}

export function pluginVersion() {
  return readPackageVersion();
}

export function claudePaths(home = os.homedir()) {
  const claudeDir = path.join(home, '.claude');
  return {
    home,
    claudeDir,
    settingsFile: path.join(claudeDir, 'settings.json'),
    rulesFile: path.join(claudeDir, 'CLAUDE.md'),
    pluginsDir: path.join(claudeDir, 'plugins'),
    marketplacesFile: path.join(claudeDir, 'plugins', 'known_marketplaces.json'),
    installedFile: path.join(claudeDir, 'plugins', 'installed_plugins.json'),
    pluginRoot: PLUGIN_ROOT,
    marketplaceRoot: MARKETPLACE_ROOT,
    pluginId: PLUGIN_ID,
    marketplaceName: MARKETPLACE_NAME,
  };
}

function readJsonStrict(file, label) {
  if (!fs.existsSync(file)) return null;
  const text = fs.readFileSync(file, 'utf8');
  if (!text.trim()) return {};
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${label} (${file}): ${error.message}`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Invalid JSON in ${label} (${file}): expected an object`);
  }
  return value;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function aksInstalledRecords(installed) {
  const list = installed?.plugins?.[PLUGIN_ID];
  if (Array.isArray(list)) return list;
  if (isObject(list)) return [list];
  return [];
}

function samePath(a, b) {
  try {
    return path.resolve(String(a ?? '')) === path.resolve(String(b ?? ''));
  } catch {
    return false;
  }
}

export function pluginInstallPath(cp, version = pluginVersion()) {
  return path.join(cp.pluginsDir, 'cache', MARKETPLACE_NAME, 'aks', String(version));
}

function marketplaceEntryMatches(entry, cp) {
  if (!isObject(entry)) return false;
  const source = entry.source;
  return isObject(source)
    && source.source === 'directory'
    && samePath(source.path, cp.marketplaceRoot)
    && samePath(entry.installLocation, cp.marketplaceRoot)
    && typeof entry.lastUpdated === 'string'
    && entry.lastUpdated.length > 0;
}

function recordMatches(record, version, installPath) {
  if (!isObject(record)) return false;
  if (record.scope !== 'user') return false;
  if (String(record.version ?? '') !== String(version)) return false;
  if (!samePath(record.installPath, installPath)) return false;
  return fs.existsSync(path.join(installPath, '.claude-plugin', 'plugin.json'));
}

function marketplaceSchemaValid(entry) {
  return isObject(entry)
    && isObject(entry.source)
    && typeof entry.source.source === 'string'
    && typeof entry.installLocation === 'string'
    && typeof entry.lastUpdated === 'string';
}

function registryNeedsRepair(currentMarketplaces, records, cacheInstallPath) {
  if (Object.values(currentMarketplaces).some((entry) => !marketplaceSchemaValid(entry))) return true;
  return records.some((record) => !isObject(record)
    || typeof record.installPath !== 'string'
    || !samePath(record.installPath, cacheInstallPath)
    || !fs.existsSync(path.join(cacheInstallPath, '.claude-plugin', 'plugin.json')));
}

function extraMarketplaceEntryMatches(entry, cp) {
  return isObject(entry)
    && isObject(entry.source)
    && entry.source.source === 'directory'
    && samePath(entry.source.path, cp.marketplaceRoot);
}

function listFiles(dir, base = dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, base));
    else if (entry.isFile()) out.push(path.relative(base, full));
  }
  return out.sort();
}

function directoriesEqual(a, b) {
  const left = listFiles(a);
  const right = listFiles(b);
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i] !== right[i]) return false;
    if (!fs.readFileSync(path.join(a, left[i])).equals(fs.readFileSync(path.join(b, right[i])))) return false;
  }
  return true;
}

function syncPluginCache(cp, version, { dryRun = false } = {}) {
  const target = pluginInstallPath(cp, version);
  if (directoriesEqual(cp.pluginRoot, target)) {
    return { file: target, action: 'kept', changed: false };
  }
  const action = fs.existsSync(target) ? 'updated' : 'created';
  if (!dryRun) {
    const parent = path.dirname(target);
    fs.mkdirSync(parent, { recursive: true });
    const temp = fs.mkdtempSync(path.join(parent, '.aks-cache-'));
    try {
      fs.cpSync(cp.pluginRoot, temp, { recursive: true });
      fs.rmSync(target, { recursive: true, force: true });
      fs.renameSync(temp, target);
    } catch (error) {
      fs.rmSync(temp, { recursive: true, force: true });
      throw error;
    }
  }
  return { file: target, action: dryRun ? `would-${action}` : action, changed: true };
}

export function findClaudeCli({ env = process.env, home = os.homedir() } = {}) {
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = process.platform === 'win32' ? ['claude.cmd', 'claude.exe', 'claude'] : ['claude'];
  const candidates = [];
  for (const dir of String(pathValue).split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) candidates.push(path.join(dir, name));
  }
  // Claude Desktop bundles its own Claude Code CLI and does not put it on PATH.
  const desktopRoot = path.join(home, '.config', 'Claude', 'claude-code');
  try {
    const versions = fs.readdirSync(desktopRoot).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
    for (const version of versions) {
      const versionDir = path.join(desktopRoot, version);
      let hashes = [];
      try {
        hashes = fs.readdirSync(versionDir).sort();
      } catch {
        continue;
      }
      for (const hash of hashes) {
        const name = process.platform === 'win32' ? 'claude.exe' : 'claude';
        candidates.push(path.join(versionDir, hash, name));
      }
    }
  } catch {
    // no Claude Desktop installation
  }
  candidates.push(path.join(home, '.local', 'bin', names[0]), path.join(home, '.claude', 'local', names[0]));
  for (const candidate of candidates) {
    try {
      if (!fs.statSync(candidate).isFile()) continue;
      if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch {
      // try next candidate
    }
  }
  return null;
}

function runClaudeCli(cli, args, { env = process.env } = {}) {
  const result = spawnSync(cli, args, { env, encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    const detail = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    throw new Error(`claude ${args.join(' ')} failed${detail ? `: ${detail}` : ''}`);
  }
  return result;
}

function writeWithBackup(file, value) {
  if (fs.existsSync(file)) backupFile(file);
  writeJson(file, value);
}

/**
 * Register the local AKS marketplace and install/enable aks@aks for Claude Code.
 * Uses the `claude` plugin CLI when available and always keeps the file-based
 * registration in sync so uninstall/doctor work in both modes.
 */
export function installClaudePlugin({
  home = os.homedir(),
  dryRun = false,
  noMcp = false,
  env = process.env,
  version = pluginVersion(),
} = {}) {
  const cp = claudePaths(home);
  if (noMcp) {
    return {
      skipped: true,
      reason: '--no-mcp',
      dryRun,
      active: false,
      changed: false,
      files: [],
      cli: { calls: [], errors: [] },
    };
  }

  // Parse every existing file before writing anything, so a broken settings
  // file is reported and preserved instead of being overwritten.
  const currentMarketplaces = readJsonStrict(cp.marketplacesFile, 'Claude plugins known_marketplaces') ?? {};
  const currentInstalled = readJsonStrict(cp.installedFile, 'Claude plugins installed_plugins') ?? {};
  const currentSettings = readJsonStrict(cp.settingsFile, 'Claude settings') ?? {};

  const cacheInstallPath = pluginInstallPath(cp, version);
  const existingMarketplace = isObject(currentMarketplaces[MARKETPLACE_NAME])
    ? currentMarketplaces[MARKETPLACE_NAME]
    : null;
  const marketplaceMatches = marketplaceEntryMatches(existingMarketplace, cp);

  const currentRecords = aksInstalledRecords(currentInstalled);
  const installedMatches = currentRecords.some((record) => recordMatches(record, version, cacheInstallPath));
  const currentEnabledPlugins = isObject(currentSettings.enabledPlugins) ? currentSettings.enabledPlugins : {};
  const enabled = currentEnabledPlugins[cp.pluginId] === true;
  const currentExtraMarketplaces = isObject(currentSettings.extraKnownMarketplaces)
    ? currentSettings.extraKnownMarketplaces
    : {};
  const extraMarketplaceOk = extraMarketplaceEntryMatches(currentExtraMarketplaces[MARKETPLACE_NAME], cp);
  const cacheMatches = directoriesEqual(cp.pluginRoot, cacheInstallPath);

  const claudeCliCandidate = findClaudeCli({ env, home });
  // If the existing registry is malformed (for example an older AKS fallback
  // wrote missing source/lastUpdated or an installPath outside pluginsDir),
  // repair the files ourselves. Letting the Claude CLI rewrite a corrupt
  // registry can drop unrelated plugins such as claude-mem.
  const needsRepair = registryNeedsRepair(currentMarketplaces, currentRecords, cacheInstallPath);
  const claudeCli = claudeCliCandidate && !needsRepair ? claudeCliCandidate : null;
  const mode = claudeCli ? 'claude-cli' : 'file';

  const files = [];
  if (!marketplaceMatches) {
    files.push({ file: cp.marketplacesFile, action: fs.existsSync(cp.marketplacesFile) ? 'updated' : 'created' });
  }
  if (!installedMatches || Number(currentInstalled.version) !== 2) {
    files.push({ file: cp.installedFile, action: fs.existsSync(cp.installedFile) ? 'updated' : 'created' });
  }
  if (!enabled || !extraMarketplaceOk) {
    files.push({ file: cp.settingsFile, action: fs.existsSync(cp.settingsFile) ? 'updated' : 'created' });
  }
  if (!cacheMatches) {
    files.push({ file: cacheInstallPath, action: fs.existsSync(cacheInstallPath) ? 'updated' : 'created' });
  }

  const needsCliMarketplace = Boolean(claudeCli) && !marketplaceMatches;
  const needsCliInstall = Boolean(claudeCli) && (!installedMatches || !enabled);

  if (dryRun) {
    return {
      skipped: false,
      dryRun: true,
      mode,
      active: false,
      changed: files.length > 0,
      files: files.map((entry) => ({ ...entry, action: `would-${entry.action}` })),
      cli: { calls: [], errors: [], wouldCall: Boolean(needsCliMarketplace || needsCliInstall) },
    };
  }

  const cliCalls = [];
  const cliErrors = [];
  let marketplaceReady = !needsCliMarketplace;
  if (claudeCli && needsCliMarketplace) {
    try {
      runClaudeCli(claudeCli, ['plugin', 'marketplace', 'add', cp.marketplaceRoot], { env });
      cliCalls.push('marketplace add');
      marketplaceReady = true;
    } catch (error) {
      cliErrors.push(error.message);
    }
  }
  if (claudeCli && needsCliInstall && marketplaceReady) {
    try {
      runClaudeCli(claudeCli, ['plugin', 'install', cp.pluginId], { env });
      cliCalls.push('install');
    } catch (error) {
      cliErrors.push(error.message);
    }
  }

  // Re-read after the CLI call: Claude CLI writes its own canonical registry
  // format (including timestamps, git commit and cache copy). Only fill gaps
  // when the CLI is unavailable or the mock/failed CLI did not write them.
  const postMarketplaces = readJsonStrict(cp.marketplacesFile, 'Claude plugins known_marketplaces') ?? {};
  const postInstalled = readJsonStrict(cp.installedFile, 'Claude plugins installed_plugins') ?? {};
  const postSettings = readJsonStrict(cp.settingsFile, 'Claude settings') ?? {};
  const now = new Date().toISOString();
  const written = [];
  let changed = cliCalls.length > 0;

  if (!marketplaceEntryMatches(postMarketplaces[MARKETPLACE_NAME], cp)) {
    const existed = fs.existsSync(cp.marketplacesFile);
    const next = clone(postMarketplaces);
    const existing = isObject(next[MARKETPLACE_NAME]) ? next[MARKETPLACE_NAME] : {};
    next[MARKETPLACE_NAME] = {
      ...existing,
      source: { source: 'directory', path: cp.marketplaceRoot },
      installLocation: cp.marketplaceRoot,
      lastUpdated: existing.lastUpdated ?? now,
    };
    writeWithBackup(cp.marketplacesFile, next);
    written.push({ file: cp.marketplacesFile, action: existed ? 'updated' : 'created' });
    changed = true;
  }

  const postRecords = aksInstalledRecords(postInstalled);
  const matchingRecord = postRecords.find((record) => recordMatches(record, version, cacheInstallPath));
  if (!matchingRecord || Number(postInstalled.version) !== 2) {
    const existed = fs.existsSync(cp.installedFile);
    const next = clone(postInstalled);
    const plugins = isObject(next.plugins) ? next.plugins : {};
    const previous = isObject(postRecords[0]) ? postRecords[0] : null;
    plugins[cp.pluginId] = [{
      scope: 'user',
      installPath: cacheInstallPath,
      version,
      installedAt: previous?.installedAt ?? now,
      lastUpdated: now,
      entryDeclarations: { strict: true, relativeSource: './plugin/claude-code' },
    }];
    next.version = 2;
    next.plugins = plugins;
    writeWithBackup(cp.installedFile, next);
    written.push({ file: cp.installedFile, action: existed ? 'updated' : 'created' });
    changed = true;
  }

  const cacheSync = syncPluginCache(cp, version, { dryRun: false });
  if (cacheSync.changed) {
    written.push({ file: cacheSync.file, action: cacheSync.action });
    changed = true;
  }

  const postEnabledPlugins = isObject(postSettings.enabledPlugins) ? postSettings.enabledPlugins : {};
  const postExtraMarketplaces = isObject(postSettings.extraKnownMarketplaces)
    ? postSettings.extraKnownMarketplaces
    : {};
  if (postEnabledPlugins[cp.pluginId] !== true || !extraMarketplaceEntryMatches(postExtraMarketplaces[MARKETPLACE_NAME], cp)) {
    const existed = fs.existsSync(cp.settingsFile);
    const next = clone(postSettings);
    next.enabledPlugins = { ...postEnabledPlugins, [cp.pluginId]: true };
    next.extraKnownMarketplaces = {
      ...postExtraMarketplaces,
      [MARKETPLACE_NAME]: { source: { source: 'directory', path: cp.marketplaceRoot } },
    };
    writeWithBackup(cp.settingsFile, next);
    written.push({ file: cp.settingsFile, action: existed ? 'updated' : 'created' });
    changed = true;
  }

  return {
    skipped: false,
    dryRun: false,
    mode,
    active: true,
    changed,
    files: written,
    filesChanged: written.map((entry) => entry.file),
    cli: { calls: cliCalls, errors: cliErrors },
  };
}

function removeManagedBlockFromFile(file, { dryRun = false } = {}) {
  if (!fs.existsSync(file)) return false;
  const existing = fs.readFileSync(file, 'utf8');
  const start = existing.indexOf(MANAGED_START);
  const end = existing.indexOf(MANAGED_END);
  if (start < 0 || end < start) return false;
  if (dryRun) return true;
  const next = `${existing.slice(0, start)}${existing.slice(end + MANAGED_END.length)}`
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd() + '\n';
  backupFile(file);
  writeFileAtomic(file, next);
  return true;
}

function stripAksHooks(hooks) {
  if (!isObject(hooks)) return { hooks, changed: false };
  let changed = false;
  const next = { ...hooks };
  for (const [event, entries] of Object.entries(next)) {
    if (!Array.isArray(entries)) continue;
    const kept = [];
    for (const entry of entries) {
      if (JSON.stringify(entry).includes('aks-hook.mjs')) {
        changed = true;
        continue;
      }
      if (isObject(entry) && Array.isArray(entry.hooks)) {
        const inner = entry.hooks.filter((hook) => !JSON.stringify(hook).includes('aks-hook.mjs'));
        if (inner.length !== entry.hooks.length) {
          changed = true;
          if (inner.length) kept.push({ ...entry, hooks: inner });
          continue;
        }
      }
      kept.push(entry);
    }
    if (kept.length) next[event] = kept;
    else delete next[event];
  }
  return { hooks: next, changed };
}

/**
 * Remove AKS marketplace/plugin/settings entries from Claude Code without
 * touching AKS data, other plugins or claude-mem settings.
 */
export function uninstallClaudePlugin({ home = os.homedir(), dryRun = false } = {}) {
  const cp = claudePaths(home);
  const files = [];
  const errors = [];
  let changed = false;

  const tryRead = (file, label) => {
    try {
      return readJsonStrict(file, label);
    } catch (error) {
      errors.push(error.message);
      return undefined;
    }
  };

  if (fs.existsSync(cp.marketplacesFile)) {
    const current = tryRead(cp.marketplacesFile, 'Claude plugins known_marketplaces');
    if (current !== undefined) {
      if (Object.prototype.hasOwnProperty.call(current, MARKETPLACE_NAME)) {
        const next = clone(current);
        delete next[MARKETPLACE_NAME];
        changed = true;
        files.push(cp.marketplacesFile);
        if (!dryRun) writeWithBackup(cp.marketplacesFile, next);
      }
    }
  }

  if (fs.existsSync(cp.installedFile)) {
    const current = tryRead(cp.installedFile, 'Claude plugins installed_plugins');
    if (current !== undefined) {
      const plugins = isObject(current.plugins) ? current.plugins : null;
      if (plugins && Object.prototype.hasOwnProperty.call(plugins, PLUGIN_ID)) {
        const next = clone(current);
        delete next.plugins[PLUGIN_ID];
        changed = true;
        files.push(cp.installedFile);
        if (!dryRun) writeWithBackup(cp.installedFile, next);
      }
    }
  }

  if (fs.existsSync(cp.settingsFile)) {
    const current = tryRead(cp.settingsFile, 'Claude settings');
    if (current !== undefined) {
      const next = clone(current);
      let localChanged = false;
      if (isObject(next.enabledPlugins) && Object.prototype.hasOwnProperty.call(next.enabledPlugins, PLUGIN_ID)) {
        delete next.enabledPlugins[PLUGIN_ID];
        localChanged = true;
      }
      if (isObject(next.extraKnownMarketplaces) && Object.prototype.hasOwnProperty.call(next.extraKnownMarketplaces, MARKETPLACE_NAME)) {
        delete next.extraKnownMarketplaces[MARKETPLACE_NAME];
        if (!Object.keys(next.extraKnownMarketplaces).length) delete next.extraKnownMarketplaces;
        localChanged = true;
      }
      if (isObject(next.hooks)) {
        const stripped = stripAksHooks(next.hooks);
        if (stripped.changed) {
          if (isObject(stripped.hooks) && Object.keys(stripped.hooks).length) next.hooks = stripped.hooks;
          else delete next.hooks;
          localChanged = true;
        }
      }
      if (localChanged) {
        changed = true;
        files.push(cp.settingsFile);
        if (!dryRun) writeWithBackup(cp.settingsFile, next);
      }
    }
  }

  if (removeManagedBlockFromFile(cp.rulesFile, { dryRun })) {
    changed = true;
    files.push(cp.rulesFile);
  }

  const cacheDir = path.join(cp.pluginsDir, 'cache', MARKETPLACE_NAME);
  if (fs.existsSync(cacheDir)) {
    changed = true;
    files.push(cacheDir);
    if (!dryRun) {
      fs.rmSync(cacheDir, { recursive: true, force: true });
      try {
        if (!fs.readdirSync(path.dirname(cacheDir)).length) fs.rmdirSync(path.dirname(cacheDir));
      } catch {
        // leave parent cache directory if not empty
      }
    }
  }

  return { changed, files, errors };
}

/**
 * Disable claude-mem Claude Code plugin(s) in settings after a successful
 * claude-mem import. Only keys named claude-mem@* are changed.
 */
export function disableClaudeMemPlugins({ home = os.homedir(), dryRun = false } = {}) {
  const cp = claudePaths(home);
  if (!fs.existsSync(cp.settingsFile)) {
    return { file: cp.settingsFile, changed: false, disabled: [] };
  }
  let current;
  try {
    current = readJsonStrict(cp.settingsFile, 'Claude settings');
  } catch {
    return { file: cp.settingsFile, changed: false, disabled: [], error: 'invalid-settings' };
  }
  if (!current || !isObject(current.enabledPlugins)) {
    return { file: cp.settingsFile, changed: false, disabled: [] };
  }
  const next = clone(current);
  const disabled = [];
  for (const key of Object.keys(next.enabledPlugins)) {
    if (/^claude-mem@/.test(key) && next.enabledPlugins[key] !== false) {
      next.enabledPlugins[key] = false;
      disabled.push(key);
    }
  }
  if (!disabled.length) return { file: cp.settingsFile, changed: false, disabled: [] };
  if (!dryRun) writeWithBackup(cp.settingsFile, next);
  return {
    file: cp.settingsFile,
    changed: true,
    disabled,
    action: dryRun ? 'would-disable' : 'disabled',
  };
}

function runtimeVersionProbe(cp, records, { env = process.env } = {}) {
  const expected = pluginVersion();
  const candidates = [...new Set(
    [...records.map((record) => record?.installPath), pluginInstallPath(cp, expected)]
      .filter(Boolean)
      .map((dir) => path.resolve(String(dir))),
  )];
  const root = candidates.find((dir) => fs.existsSync(path.join(dir, 'runtime', 'bin', 'aks')));
  if (!root) return null;
  const runtimeBin = path.join(root, 'runtime', 'bin', 'aks');
  const result = spawnSync(process.execPath, [runtimeBin, 'version'], {
    cwd: root,
    env,
    encoding: 'utf8',
    timeout: 10000,
  });
  if (result.error) {
    return { status: 'error', detail: `runtime version probe failed: ${result.error.message}` };
  }
  if (result.status !== 0) {
    const output = `${result.stderr ?? ''}${result.stdout ?? ''}`.trim();
    const reason = output.split(/\r?\n/).find(Boolean) ?? `exit ${result.status}`;
    return { status: 'error', detail: `runtime version probe failed: ${reason.slice(0, 300)}` };
  }
  let payload = null;
  try {
    payload = JSON.parse(String(result.stdout ?? '').trim());
  } catch {
    payload = null;
  }
  if (!payload?.version) {
    return { status: 'error', detail: 'runtime version probe returned invalid JSON' };
  }
  if (String(payload.version) !== String(expected)) {
    return { status: 'error', detail: `runtime version ${payload.version} does not match plugin ${expected}` };
  }
  return { status: 'ok', detail: `runtime ${payload.version} (node ${payload.node ?? '?'}) at ${root}` };
}

export function claudePluginArchiveCheck({ root = repoRoot, env = process.env } = {}) {
  if (fs.existsSync(path.join(root, '.git'))) {
    const result = spawnSync('git', ['ls-files', '--', ...RUNTIME_REQUIRED_FILES], {
      cwd: root,
      env,
      encoding: 'utf8',
      timeout: 5000,
    });
    if (result.error || result.status !== 0) {
      const reason = result.error?.message ?? (String(result.stderr ?? '').trim().split(/\r?\n/)[0]) ?? `exit ${result.status}`;
      return { name: 'claude-archive', status: 'warn', detail: `cannot verify git archive: ${reason || `git exit ${result.status}`}` };
    }
    const tracked = new Set(String(result.stdout ?? '').split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
    const missing = RUNTIME_REQUIRED_FILES.filter((file) => !tracked.has(file));
    if (missing.length) {
      return { name: 'claude-archive', status: 'error', detail: `clean clone incomplete: missing from git archive/ls-files: ${missing.join(', ')}` };
    }
    const missingDisk = RUNTIME_REQUIRED_FILES.filter((file) => !fs.existsSync(path.join(root, file)));
    if (missingDisk.length) {
      return { name: 'claude-archive', status: 'error', detail: `runtime files missing on disk: ${missingDisk.join(', ')}` };
    }
    return { name: 'claude-archive', status: 'ok', detail: `git archive ready: ${RUNTIME_REQUIRED_FILES.length} runtime files tracked` };
  }

  const layouts = [
    { base: path.join(root, 'plugin', 'claude-code'), prefix: 'runtime/' },
    { base: root, prefix: 'runtime/' },
    { base: root, prefix: '' },
  ];
  const candidates = layouts.map(({ base, prefix }) => ({
    base,
    files: ['bin/aks', 'src/aks/cli.mjs', 'vendor/yaml/dist/index.js', 'vendor/yaml/package.json'].map((file) => `${prefix}${file}`),
  }));
  const chosen = candidates.find(({ base, files }) => fs.existsSync(path.join(base, files[0]))) ?? candidates[0];
  const missing = chosen.files.filter((file) => !fs.existsSync(path.join(chosen.base, file)));
  if (missing.length) {
    return { name: 'claude-archive', status: 'warn', detail: `runtime incomplete outside git checkout: missing ${missing.join(', ')}` };
  }
  return { name: 'claude-archive', status: 'ok', detail: `runtime files present (not a git checkout, ${chosen.files.length} files)` };
}

export function claudeCodeDoctorChecks(home = os.homedir(), { env = process.env } = {}) {
  const cp = claudePaths(home);
  if (!fs.existsSync(cp.claudeDir)) return [];
  const marketplaces = readJson(cp.marketplacesFile, null);
  const installed = readJson(cp.installedFile, null);
  const settings = readJson(cp.settingsFile, null);
  const enabled = settings?.enabledPlugins?.[cp.pluginId] === true;
  const hasMarketplace = marketplaceEntryMatches(marketplaces?.[MARKETPLACE_NAME], cp);
  const records = aksInstalledRecords(installed);
  const expectedPath = pluginInstallPath(cp, pluginVersion());
  const hasRecord = records.some((record) => recordMatches(record, pluginVersion(), expectedPath));
  const pluginOk = enabled && hasRecord && hasMarketplace;
  const installedRoots = [...new Set(
    [...records.map((record) => record?.installPath), expectedPath]
      .filter(Boolean)
      .map((dir) => path.resolve(String(dir))),
  )];
  const probe = runtimeVersionProbe(cp, records, { env });
  let runtimeCheck;
  if (probe) {
    runtimeCheck = { name: 'claude-runtime', status: probe.status, detail: probe.detail };
  } else {
    const hasInstalledPlugin = installedRoots.some((dir) => fs.existsSync(path.join(dir, '.claude-plugin', 'plugin.json')));
    runtimeCheck = {
      name: 'claude-runtime',
      status: (pluginOk || hasInstalledPlugin) ? 'error' : 'warn',
      detail: (pluginOk || hasInstalledPlugin)
        ? `plugin runtime missing in ${installedRoots.find((dir) => fs.existsSync(path.join(dir, '.claude-plugin', 'plugin.json'))) ?? expectedPath}`
        : 'plugin runtime not installed',
    };
  }
  const pluginHealthy = pluginOk && runtimeCheck.status === 'ok';
  const checks = [
    {
      name: 'claude-plugin',
      status: pluginHealthy ? 'ok' : (pluginOk ? runtimeCheck.status : 'warn'),
      detail: pluginHealthy
        ? `enabled ${cp.pluginId}`
        : (pluginOk
          ? `enabled ${cp.pluginId} but ${runtimeCheck.detail}`
          : `not active (marketplace=${hasMarketplace}, installed=${hasRecord}, enabled=${enabled})`),
    },
  ];

  const roots = [...new Set([...records.map((record) => record?.installPath).filter(Boolean), cp.pluginRoot])];
  let mcpValid = false;
  let mcpDetail = 'Claude .mcp.json not found';
  for (const root of roots) {
    const mcpFile = path.join(root, '.mcp.json');
    const launcher = path.join(root, 'scripts', 'aks-launcher.mjs');
    const mcp = readJson(mcpFile, null);
    const server = mcp?.mcpServers?.aks;
    const expectedLauncher = '${CLAUDE_PLUGIN_ROOT}/scripts/aks-launcher.mjs';
    const valid = Boolean(
      server
      && server.type === 'stdio'
      && server.command === 'node'
      && Array.isArray(server.args)
      && server.args.includes(expectedLauncher)
      && fs.existsSync(launcher),
    );
    if (valid) {
      mcpValid = true;
      mcpDetail = `${mcpFile} + launcher`;
      break;
    }
    mcpDetail = `invalid or missing .mcp.json/launcher in ${root}`;
  }
  if (!pluginOk && !mcpValid) {
    checks.push({
      name: 'claude-mcp',
      status: 'warn',
      detail: 'claude-plugin is not active',
    });
  } else {
    checks.push({
      name: 'claude-mcp',
      status: pluginOk && mcpValid ? 'ok' : (mcpValid ? 'warn' : 'error'),
      detail: pluginOk && mcpValid ? mcpDetail : (mcpValid ? mcpDetail : 'claude-plugin is not active'),
    });
  }

  checks.push(runtimeCheck);
  return checks;
}
