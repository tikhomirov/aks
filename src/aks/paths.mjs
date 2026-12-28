import fs from 'node:fs';
import os from 'node:os';
import path from 'path';
import { fileURLToPath } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../..');

const home = os.homedir();
const platform = os.platform();

// Application directories per OS:
// - Linux: XDG (~/.config, ~/.local/share, ~/.local/state, ~/.cache)
// - macOS: ~/Library/Application Support/AKS (whole tree)
// - Windows: %APPDATA%\AKS (config/data/state), %LOCALAPPDATA%\AKS\Cache
function appBase(sub = '') {
  if (platform === 'darwin') {
    return path.join(home, 'Library', 'Application Support', 'AKS', sub);
  }
  if (platform === 'win32') {
    const env = sub === 'cache' ? 'LOCALAPPDATA' : 'APPDATA';
    return path.join(process.env[env] || home, 'AKS', sub);
  }
  return path.join(home, sub);
}

function xdg(name, fallback) {
  const base = process.env[name];
  return base ? path.resolve(base) : appBase(fallback);
}

export function paths({ home: explicitHome } = {}) {
  const selectedHome = explicitHome ?? process.env.AKS_HOME;
  const override = selectedHome ? path.resolve(selectedHome) : null;
  const configDir = override ? path.join(override, 'config') : path.join(xdg('XDG_CONFIG_HOME', '.config'), 'aks');
  const dataDir = override ? path.join(override, 'data') : path.join(xdg('XDG_DATA_HOME', '.local/share'), 'aks');
  const stateDir = override ? path.join(override, 'state') : path.join(xdg('XDG_STATE_HOME', '.local/state'), 'aks');
  const cacheDir = override ? path.join(override, 'cache') : path.join(xdg('XDG_CACHE_HOME', '.cache'), 'aks');
  return {
    override,
    configDir,
    dataDir,
    stateDir,
    cacheDir,
    sourcesDir: path.join(cacheDir, 'sources'),
    skillsLock: path.join(dataDir, 'skills.lock.json'),
    configFile: path.join(configDir, 'config.json'),
    policyDir: path.join(configDir, 'policy'),
    bootstrapFile: path.join(configDir, 'policy', 'bootstrap.md'),
    routingFile: path.join(configDir, 'policy', 'routing.md'),
    agentsDir: path.join(configDir, 'agents'),
    skillsDir: path.join(configDir, 'skills'),
    // AKS system skills (synced from the repo's skills/aks/) live separately
    // from skills installed on top (external sources, agent drafts); they
    // never mix.
    systemSkillsDir: path.join(configDir, 'skills', 'system'),
    activeSkillsDir: path.join(configDir, 'skills', 'active'),
    draftSkillsDir: path.join(configDir, 'skills', 'drafts'),
    archiveSkillsDir: path.join(configDir, 'skills', 'archive'),
    memoryDb: path.join(dataDir, 'aks.db'),
    historyDb: path.join(dataDir, 'history.db'),
    // Separate DB for agents without their own session logs (AKS-62). Created
    // only when at least one such agent has a readable source; never a copy of
    // logs an agent already keeps itself.
    captureDb: path.join(dataDir, 'capture.db'),
    backupDir: path.join(dataDir, 'backups'),
    exportDir: path.join(dataDir, 'export'),
    archiveDir: path.join(dataDir, 'archive'),
    logDir: path.join(stateDir, 'logs'),
    jobsDir: path.join(stateDir, 'jobs'),
  };
}

export const DIR_MODE = process.platform === 'win32' ? undefined : 0o700;
export const FILE_MODE = process.platform === 'win32' ? undefined : 0o600;

export function ensureDirs(p = paths(), { dryRun = false } = {}) {
  if (dryRun) return;
  const mode = DIR_MODE;
  for (const dir of [
    p.configDir,
    p.dataDir,
    p.stateDir,
    p.cacheDir,
    p.sourcesDir,
    p.policyDir,
    p.agentsDir,
    p.skillsDir,
    p.systemSkillsDir,
    p.activeSkillsDir,
    p.draftSkillsDir,
    p.archiveSkillsDir,
    p.backupDir,
    p.exportDir,
    p.archiveDir,
    p.logDir,
    p.jobsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode });
  }
}

export function writeFileAtomic(file, content, { mode = FILE_MODE } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: DIR_MODE });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, { mode });
  fs.renameSync(tmp, file);
}

export function homePath(value) {
  if (!value) return value;
  if (value === '~') return home;
  if (value.startsWith('~/') || value.startsWith('.\\')) {
    const tail = value.startsWith('~/') ? value.slice(2) : value.slice(2);
    return path.join(home, tail);
  }
  return value;
}

export function isWindows() {
  return platform === 'win32';
}

export function isMac() {
  return platform === 'darwin';
}
