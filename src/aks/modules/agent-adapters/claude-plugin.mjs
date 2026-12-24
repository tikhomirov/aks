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

// The repository root has a trailing separator here to match the marketplace
// path format stored by Claude Code and consumed by the plugin tests.
const MARKETPLACE_ROOT = `${repoRoot}${path.sep}`;
const PLUGIN_ROOT = path.join(repoRoot, 'plugin', 'claude-code');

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

function recordMatches(record, version) {
  if (!isObject(record)) return false;
  if (record.scope !== 'user') return false;
  if (String(record.version ?? '') !== String(version)) return false;
  try {
    return path.resolve(String(record.installPath ?? '')) === path.resolve(PLUGIN_ROOT);
  } catch {
    return false;
  }
}

export function findClaudeCli({ env = process.env } = {}) {
  const pathValue = env.PATH ?? env.Path ?? '';
  const names = process.platform === 'win32' ? ['claude.cmd', 'claude.exe', 'claude'] : ['claude'];
  for (const dir of String(pathValue).split(path.delimiter)) {
    if (!dir) continue;
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        if (!fs.statSync(candidate).isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // try next candidate
      }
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

  const existingMarketplace = isObject(currentMarketplaces[MARKETPLACE_NAME])
    ? currentMarketplaces[MARKETPLACE_NAME]
    : null;
  const marketplaceMatches = existingMarketplace?.installLocation === cp.marketplaceRoot;

  const currentRecords = aksInstalledRecords(currentInstalled);
  const installedMatches = currentRecords.some((record) => recordMatches(record, version));
  const currentEnabledPlugins = isObject(currentSettings.enabledPlugins) ? currentSettings.enabledPlugins : {};
  const enabled = currentEnabledPlugins[cp.pluginId] === true;

  const claudeCli = findClaudeCli({ env });
  const mode = claudeCli ? 'claude-cli' : 'file';

  const files = [];
  const changes = {};

  if (!marketplaceMatches) {
    const next = clone(currentMarketplaces);
    next[MARKETPLACE_NAME] = { ...(existingMarketplace ?? {}), installLocation: cp.marketplaceRoot };
    changes.marketplaces = next;
    files.push({
      file: cp.marketplacesFile,
      action: fs.existsSync(cp.marketplacesFile) ? 'updated' : 'created',
    });
  }

  if (!installedMatches || Number(currentInstalled.version) !== 2) {
    const next = clone(currentInstalled);
    const plugins = isObject(next.plugins) ? next.plugins : {};
    if (!installedMatches) {
      plugins[cp.pluginId] = [{ scope: 'user', installPath: cp.pluginRoot, version }];
    }
    next.version = 2;
    next.plugins = plugins;
    changes.installed = next;
    files.push({
      file: cp.installedFile,
      action: fs.existsSync(cp.installedFile) ? 'updated' : 'created',
    });
  }

  if (!enabled) {
    const next = clone(currentSettings);
    next.enabledPlugins = { ...(isObject(next.enabledPlugins) ? next.enabledPlugins : {}), [cp.pluginId]: true };
    changes.settings = next;
    files.push({
      file: cp.settingsFile,
      action: fs.existsSync(cp.settingsFile) ? 'updated' : 'created',
    });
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
  if (claudeCli) {
    if (needsCliMarketplace) {
      try {
        runClaudeCli(claudeCli, ['plugin', 'marketplace', 'add', cp.marketplaceRoot], { env });
        cliCalls.push('marketplace add');
      } catch (error) {
        cliErrors.push(error.message);
      }
    }
    if (needsCliInstall) {
      try {
        runClaudeCli(claudeCli, ['plugin', 'install', cp.pluginId], { env });
        cliCalls.push('install');
      } catch (error) {
        cliErrors.push(error.message);
      }
    }
  }

  if (changes.marketplaces) writeWithBackup(cp.marketplacesFile, changes.marketplaces);
  if (changes.installed) writeWithBackup(cp.installedFile, changes.installed);
  if (changes.settings) writeWithBackup(cp.settingsFile, changes.settings);

  return {
    skipped: false,
    dryRun: false,
    mode,
    active: true,
    changed: files.length > 0 || cliCalls.length > 0,
    files,
    filesChanged: files.map((entry) => entry.file),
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

export function claudeCodeDoctorChecks(home = os.homedir()) {
  const cp = claudePaths(home);
  if (!fs.existsSync(cp.claudeDir)) return [];
  const marketplaces = readJson(cp.marketplacesFile, null);
  const installed = readJson(cp.installedFile, null);
  const settings = readJson(cp.settingsFile, null);
  const enabled = settings?.enabledPlugins?.[cp.pluginId] === true;
  const hasMarketplace = Boolean(marketplaces?.[MARKETPLACE_NAME]?.installLocation);
  const records = aksInstalledRecords(installed);
  const hasRecord = records.length > 0;
  const pluginOk = enabled && hasRecord && hasMarketplace;
  const checks = [
    {
      name: 'claude-plugin',
      status: pluginOk ? 'ok' : 'warn',
      detail: pluginOk
        ? `enabled ${cp.pluginId}`
        : `not active (marketplace=${hasMarketplace}, installed=${hasRecord}, enabled=${enabled})`,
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
  return checks;
}
