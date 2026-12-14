import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
export const repoRoot = path.resolve(here, '../..');

function xdg(name, fallback) {
  const base = process.env[name];
  return base ? path.resolve(base) : path.join(os.homedir(), fallback);
}

export function paths() {
  const override = process.env.AKS_HOME ? path.resolve(process.env.AKS_HOME) : null;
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
    activeSkillsDir: path.join(configDir, 'skills', 'active'),
    draftSkillsDir: path.join(configDir, 'skills', 'drafts'),
    archiveSkillsDir: path.join(configDir, 'skills', 'archive'),
    memoryDb: path.join(dataDir, 'aks.db'),
    historyDb: path.join(dataDir, 'history.db'),
    backupDir: path.join(dataDir, 'backups'),
    exportDir: path.join(dataDir, 'export'),
    archiveDir: path.join(dataDir, 'archive'),
    logDir: path.join(stateDir, 'logs'),
    jobsDir: path.join(stateDir, 'jobs'),
  };
}

export function ensureDirs(p = paths(), { dryRun = false } = {}) {
  if (dryRun) return;
  for (const dir of [
    p.configDir,
    p.dataDir,
    p.stateDir,
    p.cacheDir,
    p.sourcesDir,
    p.policyDir,
    p.agentsDir,
    p.skillsDir,
    p.activeSkillsDir,
    p.draftSkillsDir,
    p.archiveSkillsDir,
    p.backupDir,
    p.exportDir,
    p.archiveDir,
    p.logDir,
    p.jobsDir,
  ]) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
}

export function homePath(value) {
  if (!value) return value;
  if (value === '~') return os.homedir();
  if (value.startsWith('~/')) return path.join(os.homedir(), value.slice(2));
  return value;
}
