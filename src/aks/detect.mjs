import fs from 'node:fs';
import path from 'node:path';
import { repoRoot } from './paths.mjs';

const CATALOG_FILE = path.join(repoRoot, 'skills', 'catalog.json');
const SKIP_DIRS = new Set(['node_modules', 'vendor', '.git', 'dist', 'build', '.next', 'storage', 'public', 'coverage', '.ai', '.agents', '.idea', '.vscode']);
const SOURCE_EXT = new Set(['.php', '.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.py', '.go', '.rb']);
const GENERIC_HEADINGS = new Set([
  'установка', 'запуск', 'тесты', 'лицензия', 'требования', 'структура', 'документация', 'разработка',
  'возможности', 'пример', 'примеры', 'использование', 'начало', 'быстрый старт', 'faq', 'changelog',
  'contributing', 'usage', 'install', 'installation', 'setup', 'testing', 'license', 'requirements',
  'structure', 'docs', 'documentation', 'development', 'features', 'example', 'examples', 'getting started',
  'quick start', 'overview', 'about',
]);

const INTEGRATIONS = ['iiko', 'telegram', 'stripe', 'twilio', 'openai', 'anthropic', 'bitrix', 'amocrm', 'mailgun', 'sentry', 'webhook'];

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

function exists(dir, name) {
  return fs.existsSync(path.join(dir, name));
}

function addVersion(versions, key, value) {
  if (!value) return;
  versions[key] = String(value).replace(/^[\^~>=< ]+/, '').trim();
}

function normalizeList(values) {
  return [...new Set(values.filter(Boolean).map((value) => String(value).toLowerCase()))];
}

function scanTodos(dir) {
  const queue = [dir];
  let files = 0;
  let count = 0;
  while (queue.length && files < 300) {
    const current = queue.shift();
    let entries = [];
    try {
      entries = fs.readdirSync(current, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files >= 300) break;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        queue.push(full);
        continue;
      }
      if (!SOURCE_EXT.has(path.extname(entry.name))) continue;
      files += 1;
      try {
        if (fs.statSync(full).size > 256 * 1024) continue;
        const matches = readText(full).match(/\b(TODO|FIXME)\b/g);
        if (matches) count += matches.length;
      } catch { /* ignore */ }
    }
  }
  return count;
}

function readConcepts(dir) {
  const concepts = new Set();
  const glossary = readText(path.join(dir, '.ai', 'glossary.md'));
  for (const line of glossary.split(/\r?\n/)) {
    const bullet = line.match(/^\s*[-*]\s+\*\*([^*]{2,60})\*\*/);
    const heading = line.match(/^##\s+([^#]{2,60})$/);
    const term = bullet?.[1] ?? heading?.[1];
    if (term) concepts.add(term.trim());
  }
  const readme = readText(path.join(dir, 'README.md')) || readText(path.join(dir, 'readme.md'));
  for (const line of readme.split(/\r?\n/)) {
    const heading = line.match(/^##\s+(.+)$/);
    if (!heading) continue;
    const title = heading[1].replace(/[#*`]/g, '').trim();
    if (!title || GENERIC_HEADINGS.has(title.toLowerCase())) continue;
    concepts.add(title);
  }
  return [...concepts].slice(0, 8);
}

export function detectStack(dir) {
  const languages = new Set();
  const frameworks = new Set();
  const packages = new Set();
  const tests = new Set();
  const lint = new Set();
  const staticTools = new Set();
  const ci = new Set();
  const tools = new Set();
  const packageManagers = new Set();
  const versions = {};

  const composer = readJson(path.join(dir, 'composer.json'));
  if (composer) {
    languages.add('php');
    packageManagers.add('composer');
    const requires = { ...(composer.require ?? {}), ...(composer['require-dev'] ?? {}) };
    for (const [name, version] of Object.entries(requires)) {
      const lower = name.toLowerCase();
      packages.add(lower);
      if (lower === 'php') addVersion(versions, 'php', version);
      if (lower === 'laravel/framework') { frameworks.add('laravel'); addVersion(versions, 'laravel', version); }
      if (lower === 'symfony/framework-bundle') { frameworks.add('symfony'); addVersion(versions, 'symfony', version); }
      if (lower === 'roots/wordpress' || lower.startsWith('johnpugh/wp-')) frameworks.add('wordpress');
      if (['pestphp/pest', 'pestphp/pest-plugin'].includes(lower)) tests.add('pest');
      if (lower === 'phpunit/phpunit') tests.add('phpunit');
      if (lower === 'laravel/pint') lint.add('pint');
      if (lower === 'friendsofphp/php-cs-fixer') lint.add('php-cs-fixer');
      if (lower === 'phpstan/phpstan') staticTools.add('phpstan');
      if (lower === 'vimeo/psalm') staticTools.add('psalm');
    }
  }
  if (exists(dir, 'wp-config.php') || exists(dir, 'wp-content')) frameworks.add('wordpress');
  if (exists(dir, 'artisan')) frameworks.add('laravel');

  const pkg = readJson(path.join(dir, 'package.json'));
  if (pkg) {
    languages.add('javascript');
    if (exists(dir, 'tsconfig.json') || pkg.devDependencies?.typescript || pkg.dependencies?.typescript) languages.add('typescript');
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    for (const [name, version] of Object.entries(deps)) {
      const lower = name.toLowerCase();
      packages.add(lower);
      if (['next'].includes(lower)) { frameworks.add('next'); addVersion(versions, 'next', version); }
      if (['react', 'react-dom'].includes(lower)) frameworks.add('react');
      if (['vue'].includes(lower)) frameworks.add('vue');
      if (['svelte'].includes(lower)) frameworks.add('svelte');
      if (['nuxt'].includes(lower)) { frameworks.add('nuxt'); addVersion(versions, 'nuxt', version); }
      if (['express'].includes(lower)) frameworks.add('express');
      if (['vitest', 'jest', 'mocha', 'ava'].includes(lower)) tests.add(lower);
      if (['playwright', '@playwright/test', 'cypress'].includes(lower)) tests.add(lower.includes('playwright') ? 'playwright' : 'cypress');
      if (['eslint'].includes(lower)) lint.add('eslint');
      if (['prettier'].includes(lower)) lint.add('prettier');
      if (['@biomejs/biome'].includes(lower)) lint.add('biome');
      if (['vite', 'webpack', 'rollup'].includes(lower)) tools.add(lower);
    }
    if (pkg.engines?.node) addVersion(versions, 'node', pkg.engines.node);
    const manager = pkg.packageManager?.split('@')[0];
    if (manager) packageManagers.add(manager);
  }
  if (exists(dir, 'package-lock.json')) packageManagers.add('npm');
  if (exists(dir, 'pnpm-lock.yaml')) packageManagers.add('pnpm');
  if (exists(dir, 'yarn.lock')) packageManagers.add('yarn');
  if (exists(dir, 'bun.lockb') || exists(dir, 'bun.lock')) packageManagers.add('bun');

  const goMod = readText(path.join(dir, 'go.mod'));
  if (goMod) {
    languages.add('go');
    const mod = goMod.match(/^module\s+(\S+)/m);
    if (mod) packages.add(mod[1].toLowerCase());
    const version = goMod.match(/^go\s+(\S+)/m);
    if (version) addVersion(versions, 'go', version[1]);
  }

  const pyproject = readText(path.join(dir, 'pyproject.toml'));
  const requirements = readText(path.join(dir, 'requirements.txt'));
  if (pyproject || requirements) {
    languages.add('python');
    const text = `${pyproject}\n${requirements}`.toLowerCase();
    if (/django/.test(text)) frameworks.add('django');
    if (/fastapi/.test(text)) frameworks.add('fastapi');
    if (/flask/.test(text)) frameworks.add('flask');
    if (/pytest/.test(text)) tests.add('pytest');
    if (/ruff/.test(text)) lint.add('ruff');
    if (/black/.test(text)) lint.add('black');
    if (/flake8/.test(text)) lint.add('flake8');
    if (/mypy/.test(text)) staticTools.add('mypy');
    if (/pyright/.test(text)) staticTools.add('pyright');
  }

  const gha = exists(dir, '.github/workflows');
  if (gha) ci.add('github-actions');
  if (exists(dir, '.gitlab-ci.yml')) ci.add('gitlab-ci');
  if (exists(dir, '.circleci')) ci.add('circleci');
  if (exists(dir, 'Dockerfile') || exists(dir, 'docker-compose.yml') || exists(dir, 'compose.yml')) tools.add('docker');
  if (exists(dir, 'Makefile')) tools.add('make');

  const integrations = INTEGRATIONS.filter((name) => [...packages].some((pkgName) => pkgName.includes(name)));

  return {
    stack: {
      languages: normalizeList([...languages]),
      frameworks: normalizeList([...frameworks]),
      versions,
      packageManagers: normalizeList([...packageManagers]),
      packages: [...packages].sort(),
    },
    tooling: {
      tests: normalizeList([...tests]),
      lint: normalizeList([...lint]),
      static: normalizeList([...staticTools]),
      ci: normalizeList([...ci]),
      tools: normalizeList([...tools]),
      docker: tools.has('docker'),
      make: tools.has('make'),
    },
    structure: {
      modules: [],
      entrypoints: [],
      integrations,
    },
  };
}

export function detectProfile(dir) {
  const base = detectStack(dir);
  const modules = [];
  for (const name of ['app', 'src', 'lib', 'routes', 'resources', 'packages', 'modules', 'internal', 'cmd', 'pkg', 'wp-content', 'includes']) {
    if (exists(dir, name)) modules.push(name);
  }
  const entrypoints = [];
  for (const name of ['artisan', 'index.php', 'wp-config.php', 'src/index.js', 'src/main.ts', 'main.py', 'cmd']) {
    if (exists(dir, name)) entrypoints.push(name);
  }
  const profile = {
    ...base,
    structure: { ...base.structure, modules, entrypoints },
  };
  const problems = [];
  if (profile.tooling.tests.length === 0) problems.push('не обнаружены тесты');
  if (profile.tooling.lint.length === 0) problems.push('не обнаружен линтер/форматтер');
  if (profile.tooling.static.length === 0) problems.push('не обнаружен статический анализ');
  if (profile.tooling.ci.length === 0) problems.push('не обнаружен CI');
  if (!exists(dir, 'README.md') && !exists(dir, 'readme.md')) problems.push('нет README');
  const todos = scanTodos(dir);
  if (todos > 0) problems.push(`${todos} TODO/FIXME в коде`);
  profile.problems = problems;
  profile.concepts = readConcepts(dir);
  const fit = skillFit(profile);
  profile.skillCandidates = fit.candidates;
  profile.skillChoices = fit.choices;
  return profile;
}

export function readCatalog(file = CATALOG_FILE) {
  const catalog = readJson(file);
  return catalog && Array.isArray(catalog.rules) ? catalog : { version: 1, rules: [] };
}

function ruleMatches(when, facts) {
  if (!when || typeof when !== 'object') return false;
  return Object.entries(when).every(([key, values]) => {
    if (!Array.isArray(values) || values.length === 0) return false;
    const haystack = normalizeList(facts[key] ?? []);
    return values.some((value) => {
      const needle = String(value).toLowerCase();
      if (key === 'packages' || key === 'integrations') return haystack.some((item) => item === needle || item.includes(needle));
      return haystack.includes(needle);
    });
  });
}

export function skillFit(profile, catalog = readCatalog()) {
  const facts = {
    languages: profile.stack.languages,
    frameworks: profile.stack.frameworks,
    packages: profile.stack.packages,
    tests: profile.tooling.tests,
    tools: [...profile.tooling.lint, ...profile.tooling.static, ...profile.tooling.tools],
    integrations: profile.structure.integrations,
  };
  const candidates = [];
  const choices = [];
  const seen = new Set();
  const grouped = new Set();
  for (const rule of catalog.rules) {
    if (!ruleMatches(rule.when, facts)) continue;
    if (rule.choice) {
      if (grouped.has(rule.choice)) continue;
      grouped.add(rule.choice);
      const options = [...new Set(rule.skills ?? [])];
      for (const name of options) seen.add(name);
      choices.push({ group: rule.choice, options, recommended: rule.recommended ?? null, reason: rule.reason ?? '' });
      continue;
    }
    for (const name of rule.skills ?? []) {
      if (seen.has(name)) continue;
      seen.add(name);
      candidates.push({ name, reason: rule.reason ?? '' });
    }
  }
  return { candidates, choices };
}

export function stackLine(profile) {
  const { stack, tooling } = profile;
  const labels = {
    php: 'PHP', javascript: 'JavaScript', typescript: 'TypeScript', go: 'Go', python: 'Python',
    laravel: 'Laravel', symfony: 'Symfony', wordpress: 'WordPress', react: 'React', vue: 'Vue',
    svelte: 'Svelte', next: 'Next.js', nuxt: 'Nuxt', express: 'Express', django: 'Django',
    fastapi: 'FastAPI', flask: 'Flask',
  };
  const name = (value) => labels[value] ?? value;
  const parts = [];
  for (const language of stack.languages) {
    const version = stack.versions[language];
    parts.push(version ? `${name(language)} ${version}` : name(language));
  }
  for (const framework of stack.frameworks) {
    if (stack.languages.includes(framework)) continue;
    const version = stack.versions[framework];
    parts.push(version ? `${name(framework)} ${version}` : name(framework));
  }
  if (stack.packageManagers.length) parts.push(`(${stack.packageManagers.join(', ')})`);
  const toolParts = [];
  if (tooling.tests.length) toolParts.push(`тесты: ${tooling.tests.join(', ')}`);
  if (tooling.lint.length) toolParts.push(`линт: ${tooling.lint.join(', ')}`);
  if (tooling.static.length) toolParts.push(`анализ: ${tooling.static.join(', ')}`);
  if (tooling.ci.length) toolParts.push(`CI: ${tooling.ci.join(', ')}`);
  if (tooling.docker) toolParts.push('Docker');
  const base = parts.join(' ');
  const details = toolParts.join('; ');
  return [base, details].filter(Boolean).join('; ') || '— (заполнить агенту)';
}

export function stackMarkdown(profile) {
  const { stack, tooling, structure, problems, concepts } = profile;
  const lines = [
    '# Стек проекта (черновик детекции)',
    '',
    `Определено автоматически ${new Date().toISOString().slice(0, 10)}. Проверь и убери неверное.`,
    '',
    `- Языки: ${stack.languages.join(', ') || '—'}`,
    `- Фреймворки: ${stack.frameworks.join(', ') || '—'}`,
    `- Версии: ${Object.entries(stack.versions).map(([key, value]) => `${key} ${value}`).join(', ') || '—'}`,
    `- Пакетные менеджеры: ${stack.packageManagers.join(', ') || '—'}`,
    `- Тесты: ${tooling.tests.join(', ') || '—'}`,
    `- Линт: ${tooling.lint.join(', ') || '—'}`,
    `- Статический анализ: ${tooling.static.join(', ') || '—'}`,
    `- CI: ${tooling.ci.join(', ') || '—'}`,
    `- Docker: ${tooling.docker ? 'да' : 'нет'}`,
    `- Модули: ${structure.modules.join(', ') || '—'}`,
    `- Точки входа: ${structure.entrypoints.join(', ') || '—'}`,
    `- Интеграции: ${structure.integrations.join(', ') || '—'}`,
    `- Концепции: ${concepts.join(', ') || '—'}`,
    '',
    '## Проблемы',
    '',
    ...(problems.length ? problems.map((problem) => `- ${problem}`) : ['- не обнаружены']),
    '',
  ];
  return lines.join('\n');
}
