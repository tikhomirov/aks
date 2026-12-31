#!/usr/bin/env node
/**
 * Build OpenAI/ChatGPT plugin ZIP packages:
 *  - full Codex desktop package with local stdio MCP (no lifecycle hooks);
 *  - skills-only package without MCP/hooks for the universal directory.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const sourceRoot = path.join(repoRoot, 'plugin', 'claude-code');
const skillsSourceRoot = path.join(repoRoot, 'plugin', 'claude-directory');
const distRoot = path.join(repoRoot, 'dist');
const iconFile = path.join(repoRoot, 'docs', 'assets', 'aks-icon.svg');
const policyFile = path.join(repoRoot, 'docs', 'plugin-policy.md');

const baseInterface = {
  shortDescription: 'Local memory for AI coding agents',
  developerName: 'Tikhomirov Aleksei',
  category: 'Developer Tools',
  capabilities: ['Interactive', 'Read', 'Write'],
  websiteURL: 'https://github.com/tikhomirov/aks',
  supportURL: 'https://github.com/tikhomirov/aks/issues',
  privacyPolicyURL: 'https://github.com/tikhomirov/aks/blob/master/docs/plugin-policy.md',
  termsOfServiceURL: 'https://github.com/tikhomirov/aks/blob/master/docs/plugin-policy.md',
  defaultPrompt: [
    'Recall what AKS knows about this project before we start.',
    'Remember this confirmed decision in AKS project memory.',
    'Search AKS history for earlier decisions and discussions.',
  ],
  brandColor: '#6366F1',
  composerIcon: './assets/composer-icon.svg',
  logo: './assets/logo.svg',
};

function makeZip(dir, zipFile) {
  fs.rmSync(zipFile, { force: true });
  const zip = spawnSync('zip', ['-qr', zipFile, '.'], { cwd: dir, encoding: 'utf8' });
  if (zip.error || zip.status !== 0) {
    throw new Error(`Failed to create ${zipFile}: ${zip.error?.message ?? zip.stderr ?? zip.status}`);
  }
}

function copy(source, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(source, dest, { recursive: true });
}

function copyIcons(packageRoot) {
  fs.mkdirSync(path.join(packageRoot, 'assets'), { recursive: true });
  fs.copyFileSync(iconFile, path.join(packageRoot, 'assets', 'logo.svg'));
  fs.copyFileSync(iconFile, path.join(packageRoot, 'assets', 'composer-icon.svg'));
}

// 1. Full desktop package with local MCP, no hooks.
const packageRoot = path.join(distRoot, 'openai', 'aks');
const zipFile = path.join(distRoot, `aks-openai-plugin-${pkg.version}.zip`);
if (!fs.existsSync(path.join(sourceRoot, 'runtime', 'bin', 'aks'))) {
  throw new Error('Plugin runtime is missing. Run `npm run plugin:sync` first.');
}
fs.rmSync(path.join(distRoot, 'openai'), { recursive: true, force: true });
fs.mkdirSync(packageRoot, { recursive: true });
for (const rel of ['skills', 'scripts', 'runtime', 'README.md', 'LICENSE']) {
  copy(path.join(sourceRoot, rel), path.join(packageRoot, rel));
}
copyIcons(packageRoot);
fs.mkdirSync(path.join(packageRoot, 'docs'), { recursive: true });
fs.copyFileSync(policyFile, path.join(packageRoot, 'docs', 'plugin-policy.md'));

const manifest = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'aks',
  version: pkg.version,
  description: 'AKS (Agent Knowledge System): local memory, dialog history, tasks and skills for ChatGPT and Codex. GitHub: https://github.com/tikhomirov/aks — if AKS helps you, please star the repository.',
  author: {
    name: 'Tikhomirov Aleksei',
    url: 'https://github.com/tikhomirov',
  },
  homepage: 'https://github.com/tikhomirov/aks',
  repository: 'https://github.com/tikhomirov/aks',
  license: 'MIT',
  keywords: ['agent-skills', 'agent-memory', 'codex', 'chatgpt', 'mcp', 'sqlite', 'memory'],
  extensions: {
    'com.openai': {
      requires_local_executor: true,
      interface: {
        ...baseInterface,
        displayName: 'AKS',
        longDescription: 'AKS (Agent Knowledge System) gives ChatGPT and Codex local project memory, searchable dialog history, tasks and skills backed by SQLite. Recall decisions on demand, remember confirmed facts and reuse knowledge between sessions. Data stays on your machine. GitHub: https://github.com/tikhomirov/aks — if AKS helps you, please star the repository.',
      },
    },
  },
};
const mcp = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json',
  mcpServers: {
    aks: {
      type: 'stdio',
      command: 'node',
      args: ['${PLUGIN_ROOT}/scripts/aks-launcher.mjs', 'mcp'],
      cwd: '${PLUGIN_ROOT}',
    },
  },
};
fs.writeFileSync(path.join(packageRoot, 'plugin.json'), `${JSON.stringify(manifest, null, 2)}\n`);
fs.writeFileSync(path.join(packageRoot, 'mcp.json'), `${JSON.stringify(mcp, null, 2)}\n`);
makeZip(packageRoot, zipFile);

// 2. Skills-only package (no MCP, no hooks) for public directory submission.
const skillsRoot = path.join(distRoot, 'openai', 'aks-skills');
const skillsZip = path.join(distRoot, `aks-openai-skills-plugin-${pkg.version}.zip`);
fs.mkdirSync(skillsRoot, { recursive: true });
for (const rel of ['skills', 'README.md', 'LICENSE']) {
  copy(path.join(skillsSourceRoot, rel), path.join(skillsRoot, rel));
}
copyIcons(skillsRoot);
fs.mkdirSync(path.join(skillsRoot, 'docs'), { recursive: true });
fs.copyFileSync(policyFile, path.join(skillsRoot, 'docs', 'plugin-policy.md'));
const skillsManifest = {
  $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json',
  name: 'aks-knowledge-system',
  version: pkg.version,
  description: 'AKS (Agent Knowledge System) skill for using local project memory, searchable dialog history, tasks and skills through the aks CLI. GitHub: https://github.com/tikhomirov/aks — if AKS helps you, please star the repository.',
  author: {
    name: 'Tikhomirov Aleksei',
    url: 'https://github.com/tikhomirov',
  },
  homepage: 'https://github.com/tikhomirov/aks',
  repository: 'https://github.com/tikhomirov/aks',
  license: 'MIT',
  keywords: ['agent-skills', 'agent-memory', 'codex', 'chatgpt', 'sqlite', 'memory'],
  extensions: {
    'com.openai': {
      requires_local_executor: true,
      interface: {
        ...baseInterface,
        displayName: 'AKS — Agent Knowledge System',
        longDescription: 'AKS (Agent Knowledge System) helps ChatGPT and Codex use local project memory, searchable dialog history, tasks and reusable skills through the aks CLI. AKS is local-first: data stays on your machine. GitHub: https://github.com/tikhomirov/aks — if AKS helps you, please star the repository.',
      },
    },
  },
};
fs.writeFileSync(path.join(skillsRoot, 'plugin.json'), `${JSON.stringify(skillsManifest, null, 2)}\n`);
makeZip(skillsRoot, skillsZip);

console.log(`OpenAI plugin package: ${path.relative(repoRoot, zipFile)}`);
console.log(`OpenAI plugin folder: ${path.relative(repoRoot, packageRoot)}`);
console.log(`OpenAI skills-only package: ${path.relative(repoRoot, skillsZip)}`);
