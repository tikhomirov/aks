import fs from 'node:fs';
import path from 'node:path';
import { paths } from './paths.mjs';
import { approxTokens, writeFileAtomic } from './util.mjs';

export const BOOTSTRAP = `# AKS: память и работа

- Память локальная: \`aks\`. Прошлое не выдумывай: пустой поиск — честно скажи «не найдено».
- Простые задачи решай сразу. Не загружай память без запроса.
- Нужно прошлое решение, правило, предпочтение: \`aks recall "вопрос" --brief\`.
- Нужно, что обсуждали или делали раньше: \`aks history "вопрос" --brief\`.
- Продолжаешь старую задачу в проекте: \`aks recall --scope task --brief\`.
- Процедура повторяется: используй скилл; если своего нет — \`aks skills search "тема"\`.
- Пользователь поправил или сказал «запомни»: \`aks remember "текст" --scope global|project|domain --type preference|decision|rule|feedback|negative\`. Новое решение по тому же ключу: \`--key <ключ> --replace\`.
- Секреты, токены и пароли в память не пиши.
- Живой код и инструкции важнее памяти. При конфликте верь репозиторию и обнови память.
- Проектные знания: \`AGENTS.md\` и \`.ai/index.md\`.
- Новая задача в проекте: \`aks task start "описание"\` → \`ABC-N\`; закрытие: \`aks task done <ID>\`. Сложная задача — отчёт \`aks task report\` и \`--score\` по \`.ai/QUALITY.md\`.
- Команды AKS выполняй сам. Человека проси только о том, что нельзя определить по проекту.
- Повторяемый способ действия в конце задачи: \`aks skills learn --name <имя> --draft\` (создаёт только черновик).
`;

export const ROUTING = `# AKS: маршрутизация

| Ситуация | Действие |
|---|---|
| Простая задача | Сразу делать, память не вызывать |
| Текущее устройство кода | Репозиторий и документация проекта |
| Ранее принятое решение | \`aks recall "<вопрос>" --brief\` |
| «Мы это обсуждали» | \`aks history "<вопрос>" --brief\` |
| Продолжить старую задачу | \`aks recall --scope task --brief\` |
| Новая задача | \`aks task start "описание"\`; ID и статус ведёт AKS |
| Задача завершена | \`aks task done <ID>\`; сложная — отчёт и \`--score\` |
| Повторяемая процедура | Скилл; если нет — \`aks skills search\` |
| Незнакомый инструмент | Официальная документация / интернет |
| Пользователь исправил | \`aks remember ...\` |
| Память пуста | Сказать «не найдено», не выдумывать |

## Области действия

- \`global\` — общие предпочтения и правила пользователя.
- \`domain\` — опыт по технологии (php, laravel, docker), виден проектам с этим доменом.
- \`project\` — факты и решения конкретного проекта.
- \`task\` — состояние текущей длинной задачи, живёт 7 дней.
- \`agent\` — особенности конкретного агента.

## Бюджеты

- Bootstrap: до 500 токенов.
- \`aks recall\`: до 600 токенов и 5 карточек; ответ обрезается, добавь \`--more\` или \`aks get <id>\`.
- \`aks history\`: до 800 токенов и 5 результатов.
- Полные данные в контекст не загружать: только по запросу, по частям.
`;

export function tokenEstimate(text) {
  return approxTokens(text);
}

export function writePolicy(p = paths(), { dryRun = false } = {}) {
  const files = [
    { file: p.bootstrapFile, content: BOOTSTRAP },
    { file: p.routingFile, content: ROUTING },
  ];
  const result = [];
  for (const { file, content } of files) {
    const exists = fs.existsSync(file);
    const current = exists ? fs.readFileSync(file, 'utf8') : null;
    const changed = current !== content;
    if (!dryRun && changed) writeFileAtomic(file, content);
    result.push({ file, changed, action: !exists ? 'created' : changed ? 'updated' : 'kept' });
  }
  return result;
}

export function readBootstrap(p = paths()) {
  try {
    return fs.readFileSync(p.bootstrapFile, 'utf8');
  } catch {
    return BOOTSTRAP;
  }
}

export function bootstrapTokens(p = paths()) {
  return tokenEstimate(readBootstrap(p));
}

export function policyBundle(file = path.join(paths().policyDir, 'bootstrap.md')) {
  const name = path.basename(file);
  if (name === 'routing.md') return ROUTING;
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : BOOTSTRAP;
}
