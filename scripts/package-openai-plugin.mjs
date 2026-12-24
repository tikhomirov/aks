#!/usr/bin/env node
/**
 * Build the portable OpenAI/ChatGPT plugin ZIP from plugin/claude-code.
 * Lifecycle hooks are omitted because the public OpenAI plugin directory
 * does not accept plugins that contain hooks.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'));
const sourceRoot = path.join(repoRoot, 'plugin', 'claude-code');
const distRoot = path.join(repoRoot, 'dist');
const packageRoot = path.join(distRoot, 'openai', 'aks');
const zipFile = path.join(distRoot, `aks-openai-plugin-${pkg.version}.zip`);

if (!fs.existsSync(path.join(sourceRoot, 'runtime', 'bin', 'aks'))) {
  throw new Error('Plugin runtime is missing. Run `npm run plugin:sync` first.');
}

fs.rmSync(path.join(distRoot, 'openai'), { recursive: true, force: true });
fs.mkdirSync(packageRoot, { recursive: true });

function copy(rel) {
  const src = path.join(sourceRoot, rel);
  const dest = path.join(packageRoot, rel);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

for (const rel of ['skills', 'scripts', 'runtime', 'assets', 'README.md', 'LICENSE']) copy(rel);
fs.mkdirSync(path.join(packageRoot, 'docs'), { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'docs', 'plugin-policy.md'), path.join(packageRoot, 'docs', 'plugin-policy.md'));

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
        displayName: 'AKS',
        shortDescription: 'Local memory for AI coding agents',
        longDescription: 'AKS (Agent Knowledge System) gives ChatGPT and Codex local project memory, searchable dialog history, tasks and skills backed by SQLite. Recall decisions on demand, remember confirmed facts and reuse knowledge between sessions. Data stays on your machine. GitHub: https://github.com/tikhomirov/aks — if AKS helps you, please star the repository.',
        developerName: 'Tikhomirov Aleksei',
        category: 'Developer Tools',
        capabilities: ['Interactive', 'Read', 'Write'],
        websiteURL: 'https://github.com/tikhomirov/aks',
        supportURL: 'https://github.com/tikhomirov/aks/issues',
        privacyPolicyURL: 'https://github.com/tikhomirov/aks/blob/main/docs/plugin-policy.md',
        termsOfServiceURL: 'https://github.com/tikhomirov/aks/blob/main/docs/plugin-policy.md',
        defaultPrompt: [
          'Recall what AKS knows about this project before we start.',
          'Remember this confirmed decision in AKS project memory.',
          'Search AKS history for earlier decisions and discussions.',
        ],
        brandColor: '#6366F1',
        composerIcon: './assets/composer-icon.png',
        logo: './assets/logo.png',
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

fs.rmSync(zipFile, { force: true });
const zip = spawnSync('zip', ['-qr', zipFile, '.'], { cwd: packageRoot, encoding: 'utf8' });
if (zip.error || zip.status !== 0) {
  throw new Error(`Failed to create ${zipFile}: ${zip.error?.message ?? zip.stderr ?? zip.status}`);
}
console.log(`OpenAI plugin package: ${path.relative(repoRoot, zipFile)}`);
console.log(`OpenAI plugin folder: ${path.relative(repoRoot, packageRoot)}`);
