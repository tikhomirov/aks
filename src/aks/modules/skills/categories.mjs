// Fixed category registry for the AKS skills router. New categories are a
// human decision: the sorter skill and agents may only assign existing ids.
export const DEFAULT_SKILL_CATEGORY = 'other';

export const SKILL_CATEGORIES = [
  { id: 'laravel', title: 'Laravel', description: 'Laravel и PHP: конвенции, архитектура, MoonShine' },
  { id: 'wordpress', title: 'WordPress', description: 'WordPress и WooCommerce: плагины, темы, хуки' },
  { id: 'frontend', title: 'Frontend', description: 'UI/UX, React/Vue, CSS, доступность' },
  { id: 'backend', title: 'Backend', description: 'API, интеграции, вебхуки, сервисы' },
  { id: 'code-quality', title: 'Качество кода', description: 'Стиль, рефакторинг, ревью, линтеры' },
  { id: 'architecture', title: 'Архитектура', description: 'Модули, границы, доменные модели' },
  { id: 'testing', title: 'Тестирование', description: 'TDD, Pest, тесты, покрытие, проверка' },
  { id: 'debugging', title: 'Отладка', description: 'Диагностика багов, логов и инцидентов' },
  { id: 'performance', title: 'Производительность', description: 'Профилирование, оптимизация, бенчмарки' },
  { id: 'security', title: 'Безопасность', description: 'Уязвимости, аутентификация, секреты' },
  { id: 'database', title: 'Базы данных', description: 'SQL, миграции, схемы, запросы' },
  { id: 'devops', title: 'DevOps', description: 'CI/CD, Docker, деплой, инфраструктура' },
  { id: 'git', title: 'Git', description: 'Коммиты, PR, ветки' },
  { id: 'docs', title: 'Документация', description: 'Документация, README, AGENTS.md, техписьмо' },
  { id: 'seo', title: 'SEO', description: 'SEO-аудит, трафик, индексация, GEO/AEO' },
  { id: 'content', title: 'Контент', description: 'Тексты, копирайтинг, редактура' },
  { id: 'product', title: 'Продукт', description: 'Стратегия, планы, спеки, тикеты, брейншторм' },
  { id: 'research', title: 'Исследования', description: 'Исследования, поиск источников, анализ' },
  { id: 'workflow', title: 'Процессы AKS', description: 'Память, задачи, роли, скиллы, хендофф' },
  { id: 'other', title: 'Разное', description: 'Fallback, если категория не определена' },
];

export const SKILL_CATEGORY_IDS = SKILL_CATEGORIES.map((category) => category.id);
const CATEGORY_SET = new Set(SKILL_CATEGORY_IDS);

export function isSkillCategory(value) {
  return CATEGORY_SET.has(String(value ?? '').trim());
}

export function normalizeSkillCategory(value) {
  const id = String(value ?? '').trim().toLowerCase();
  return CATEGORY_SET.has(id) ? id : null;
}

export function skillCategoryInfo(id) {
  return SKILL_CATEGORIES.find((category) => category.id === id) ?? SKILL_CATEGORIES[SKILL_CATEGORIES.length - 1];
}

const KEYWORD_RULES = [
  ['seo', /\bseo\b|трафик|индексац|поисков|webmaster|sitemap|geo-aeo|\baeo\b|яндекс|google search|метрик/iu],
  ['laravel', /laravel|laraway|moonshine|eloquent|blade|artisan|\bphp\b/iu],
  ['wordpress', /wordpress|woocommerce|\bwp-|wp_/iu],
  ['testing', /\btest|pest\b|\btdd\b|coverage|mutation|verif|верифик|тест/iu],
  ['debugging', /debug|diagnos|\bbug\b|incident|диагност|отлад|логи/iu],
  ['frontend', /frontend|\bui\b|\bux\b|react|vue|svelte|css|design|accessib|viewport|tailwind|интерфейс/iu],
  ['backend', /backend|\bapi\b|webhook|integration|интеграц|iiko|telegram|stripe|серверн/iu],
  ['architecture', /architect|domain|модул|границ|codebase|prototype|statechart|архитектур/iu],
  ['code-quality', /style|refactor|review|линт|качеств|clean|dandy-style|ревью/iu],
  ['git', /commit|pull request|\bpr\b|branch|git\b|коммит|ветк/iu],
  ['docs', /docs|documentation|readme|agents\.md|technical writing|документац|техпис/iu],
  ['product', /strateg|planner|\bplan\b|spec\b|ticket|grill|triage|roadmap|брейншторм|стратег|план|тикет/iu],
  ['research', /research|investigat|исследован/iu],
  ['devops', /docker|deploy|\bci\b|wizard|infra|devops|деплой/iu],
  ['performance', /\bperf|benchmark|optimiz|производительн|оптимизац/iu],
  ['security', /security|secret|\bauth\b|безопасн|уязвим/iu],
  ['database', /\bsql\b|database|миграц|schema|query|\bбд\b|база данных/iu],
  ['content', /content|copywrit|редакт|копирайт|статьи|текст[ыа]?\b/iu],
  ['workflow', /protocol|memory|память|\btask|задач|handoff|retro|skill|quality-gate|tracker|implement|workflow|процесс|\baks\b/iu],
];

export function inferSkillCategory({ name = '', description = '', path: skillPath = null, meta = null, category = null } = {}) {
  const explicit = normalizeSkillCategory(category) ?? normalizeSkillCategory(meta?.category);
  if (explicit) return explicit;
  if (skillPath) {
    const segments = String(skillPath).split(/[\\/]+/);
    for (const segment of segments) {
      if (CATEGORY_SET.has(segment)) return segment;
    }
  }
  const text = `${name}\n${description}`;
  for (const [id, pattern] of KEYWORD_RULES) {
    if (pattern.test(text)) return id;
  }
  return DEFAULT_SKILL_CATEGORY;
}

export function categorySummary(rows = []) {
  const counts = new Map(SKILL_CATEGORY_IDS.map((id) => [id, 0]));
  for (const row of rows) {
    const id = normalizeSkillCategory(row?.category) ?? DEFAULT_SKILL_CATEGORY;
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return SKILL_CATEGORIES.map((category) => ({ ...category, count: counts.get(category.id) ?? 0 }));
}

export function renderRouterSkill({ categories = [], projectCategories = [] } = {}) {
  const lines = [
    '---',
    'name: skill-router',
    'description: Use when a task needs a specialized AKS skill; the full catalog is hidden, so list categories with aks_skills and load only the skill the task needs.',
    '---',
    '',
    '# AKS skill index',
    '',
    'The full AKS skill catalog is hidden from the agent listing to save context.',
    'Use the `aks_skills` tool (or the AKS MCP tool with the same actions) to browse it lazily:',
    '',
    '1. `{ "action": "categories" }` — list categories and skill counts.',
    '2. `{ "action": "list", "category": "<category>" }` — list skills with descriptions in one category.',
    '3. `{ "action": "get", "name": "<skill>" }` — read the chosen skill and follow it.',
    '',
    'Always pick the category closest to the task first; do not guess skill bodies.',
    'Only categories from the fixed registry exist; project skills are included in the same categories.',
    '',
    'Categories:',
  ];
  for (const category of categories) {
    if (!category.count && categories.some((item) => item.count > 0)) continue;
    lines.push(`- ${category.id} — ${category.description}${category.count ? ` (${category.count})` : ''}`);
  }
  if (projectCategories.length) {
    lines.push('', 'Project skill categories:');
    for (const category of projectCategories) {
      if (category.count) lines.push(`- ${category.id} — ${category.description} (${category.count})`);
    }
  }
  lines.push('');
  return lines.join('\n');
}
