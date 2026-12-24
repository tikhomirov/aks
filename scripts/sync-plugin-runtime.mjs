#!/usr/bin/env node
/**
 * Copy the AKS runtime into the plugin folder so catalog packages are
 * self-contained (Claude Code directory, Codex/OpenAI plugin packages).
 * The source of truth stays in src/aks, bin/aks and node_modules/yaml.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pluginRoot = path.join(repoRoot, 'plugin', 'claude-code');
const runtimeRoot = path.join(pluginRoot, 'runtime');

function copyDir(src, dest) {
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.cpSync(src, dest, { recursive: true });
}

function rewriteYamlImports(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      rewriteYamlImports(full);
      continue;
    }
    if (!entry.name.endsWith('.mjs')) continue;
    const source = fs.readFileSync(full, 'utf8');
    if (!/from ['"]yaml['"]/.test(source)) continue;
    const target = path.join(runtimeRoot, 'vendor', 'yaml', 'dist', 'index.js');
    let relative = path.relative(path.dirname(full), target).split(path.sep).join('/');
    if (!relative.startsWith('.')) relative = `./${relative}`;
    fs.writeFileSync(full, source.replace(/from ['"]yaml['"]/g, `from '${relative}'`));
  }
}

fs.rmSync(runtimeRoot, { recursive: true, force: true });
fs.mkdirSync(path.join(runtimeRoot, 'bin'), { recursive: true });
fs.copyFileSync(path.join(repoRoot, 'bin', 'aks'), path.join(runtimeRoot, 'bin', 'aks'));
fs.chmodSync(path.join(runtimeRoot, 'bin', 'aks'), 0o755);
copyDir(path.join(repoRoot, 'src', 'aks'), path.join(runtimeRoot, 'src', 'aks'));
copyDir(path.join(repoRoot, 'node_modules', 'yaml', 'dist'), path.join(runtimeRoot, 'vendor', 'yaml', 'dist'));
fs.copyFileSync(path.join(repoRoot, 'node_modules', 'yaml', 'package.json'), path.join(runtimeRoot, 'vendor', 'yaml', 'package.json'));
fs.copyFileSync(path.join(repoRoot, 'node_modules', 'yaml', 'LICENSE'), path.join(runtimeRoot, 'vendor', 'yaml', 'LICENSE'));
rewriteYamlImports(path.join(runtimeRoot, 'src', 'aks'));

let files = 0;
let bytes = 0;
function measure(dir) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) measure(full);
    else {
      files += 1;
      bytes += fs.statSync(full).size;
    }
  }
}
measure(runtimeRoot);
console.log(`Plugin runtime synced: ${path.relative(repoRoot, runtimeRoot)} (${files} files, ${Math.round(bytes / 1024)} KiB)`);
