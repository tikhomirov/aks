# AKS-52. Д2 — плагин Claude Code из чистого клона (yaml dist) + archive-тест

## 1. Why

При установке плагина из git (`git archive` / чистый клон) каталог `plugin/claude-code/runtime/vendor/yaml/dist` отсутствовал: он игнорировался общим правилом `.gitignore` `dist/` и не был добавлен в git. В собранном worktree файлы лежали локально, поэтому тесты проходили, но распакованный `runtime/bin/aks version` падал с `ERR_MODULE_NOT_FOUND`.

## 2. What we did and how

### Изменённые и новые файлы

- `.gitignore` — точечные исключения после общих правил: `!plugin/claude-code/runtime/vendor/yaml/dist/` и `!plugin/claude-code/runtime/vendor/yaml/dist/**`.
- `plugin/claude-code/runtime/vendor/yaml/dist/` — 153 файла вендоренного `yaml` добавлены в git и теперь попадают в `git archive` (и в npm-пакет, где `plugin` уже включён в `package.json#files`).
- `tests/aks/plugin-archive.test.mjs` — новый репозиторный тест: делает `git archive HEAD plugin/claude-code`, проверяет наличие `runtime/vendor/yaml/dist/index.js` и `runtime/vendor/yaml/package.json`, распаковывает архив в temp, запускает `runtime/bin/aks version` с temp `HOME`/`AKS_HOME` и проверяет версию без `ERR_MODULE_NOT_FOUND`.

Выбранное исправление — хранение вендоренного `yaml dist` в git: это единственный путь, который гарантирует самодостаточность плагина при установке из git-маркетплейса/архива без шага сборки. `scripts/sync-plugin-runtime.mjs` по-прежнему восстанавливает `dist` из `node_modules/yaml`; после обновления зависимости файлы нужно закоммитить (тест это ловит).

### RED

До фикса через `aks_task_run` записан падающий тест:
- run `run_my2n43z4_ee86b080` — `node --test tests/aks/plugin-archive.test.mjs`, expect=fail, reason `runtime/vendor/yaml/dist/index.js`, exit 1.
- Фактическая причина: `AssertionError: git archive HEAD plugin/claude-code must include plugin/claude-code/runtime/vendor/yaml/dist/index.js` (проверка состава архива HEAD до исправления).

### GREEN

После фикса и локального коммита `e76083d` (`fix(plugin): ship vendored yaml dist in git archive (AKS-52)`):
- run `run_my2n4g1s_bf361f17` — `node --test tests/aks/plugin-archive.test.mjs`, expect=pass, 1/1 pass.
- run `run_my2n6uki_04e8369d` — `node --test tests/aks/plugin-archive.test.mjs tests/aks/claude-plugin-unit.test.mjs tests/aks/claude-plugin.test.mjs`, expect=pass, 18/18 pass.
- run `run_my2nar45_2c03ba8f` — `npm run check`, kind=check, exit 0, `Syntax OK: 154 files`.
- Полный `npm test` выполнен вручную: 414/414 pass, 0 fail (`duration_ms 150401`).
- Ручная проверка архива: `git archive HEAD plugin/claude-code | tar -x` в temp + `HOME=... AKS_HOME=... node .../runtime/bin/aks version` → `{"version":"1.3.0","node":"22.22.1","sqlite":"node:sqlite"}`, в архиве 153 файла `vendor/yaml/dist`.
- Coverage: `node --test --experimental-test-coverage tests/aks/plugin-archive.test.mjs` — `plugin-archive.test.mjs` 100% lines/branch/funcs; записано `coverage=100%`. Исполняемый runtime-код не менялся (только конфиг/тест/вендоренная зависимость), общий процент по дочерним CLI-процессам инструментом не покрывается.

## 3. Result

`git archive HEAD plugin/claude-code` теперь содержит вендоренный `yaml` runtime, и распакованный плагин запускает `runtime/bin/aks version` без `ERR_MODULE_NOT_FOUND`. Регрессионный тест проверяет именно состав архива HEAD и запуск из распакованного архива, а не только собранный worktree. npm-пакет (`plugin` в `files`) также содержит `dist`. Живые конфиги/БД не изменялись; чистые клоны/распаковки выполнялись только в temp.

Commit: `e76083d` (push не выполнялся). Остаточные риски: при обновлении зависимости `yaml` нужно выполнить `npm run plugin:sync` и закоммитить обновлённый `runtime/vendor/yaml/dist` — иначе archive-тест упадёт; `bb-plugin-aks` не трогался (его vendor lag — отдельная задача).

## 4. Self-check

1. Цель достигнута: архив плагина самодостаточен, `aks version` из temp-распаковки работает, тест состава архива добавлен и зелёный.
2. Проверки: RED и GREEN прогоны через `aks_task_run`, 18/18 тестов плагина, 414/414 `npm test`, `npm run check` (154 файла), ручная распаковка `git archive HEAD plugin/claude-code` и запуск версии.
3. Риск/исключение: тест использует `git archive HEAD`, поэтому после изменения `runtime/vendor/yaml/dist` без коммита он падает — это намеренная защита от повторения дефекта; общие правила `.gitignore` для `dist/` не ослаблены, исключение ограничено путём плагина.
