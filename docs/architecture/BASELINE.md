# AKS-42 · Совместимость и профили MCP

| Компонент | Проверенная версия | Проверка |
| --- | --- | --- |
| Core | 438b2bc, 1.2.0 | API v1, 68 ключей объекта хранилища, 14 инструментов, 68 строк справки, две SQL-схемы |
| BB Plugin | b65f877, master | Все 55 файлов src в vendor/aks-core.json совпали с Core |
| Установка | 0.4.0 | bb plugin list показал running. Содержимое загруженного процесса не проверено |

Статус release candidate не подтверждён. Снимок tests/aks/contracts-v1.json фиксирует исходное состояние до добавления профилей.
Проверка — node --test tests/aks/modules.test.mjs. Обновлять снимок через WRITE_AKS_GOLDEN=1 только после ревью изменений API.

## Настройка MCP

Без настроек сохраняется полный каталог. Примеры команд для отдельной установки

```sh
aks modules
aks modules profile Minimal --global --dry-run
aks modules profile Minimal --global
aks modules profile Developer --project p_example
aks modules disable tasks --project p_example
aks modules reset tasks --project p_example
aks modules reset --project p_example
aks modules reset --global
```

Используйте идентификатор проекта из AKS_PROJECT_ID. Перезапустите MCP после изменений.
Minimal включает память. Assistant добавляет навыки и контекст, Developer добавляет задачи и контроль качества,
Team добавляет модели и оркестрацию, Autonomous добавляет стратегию, циклы и аналитику.
Custom начинает с пустого списка. Для истории используйте aks modules enable history --global.
Профиль заменяет набор на выбранном уровне. Индивидуальные изменения наследуют остальные значения.
Поле source указывает источник, blockedBy перечисляет отключённые зависимости.
Сброс всего раздела проекта восстанавливает наследование. Сброс глобального раздела сохраняет проекты.

На этом этапе фильтрация действует в standalone MCP и для CLI-команд Skills; остальные CLI-команды,
API, встроенный runtime BB и фоновые процессы пока работают по прежним правилам.

## Изменения после исходного снимка

Реестр src/aks/registry.mjs проверяет совместимость с Core API 1, уникальность
владельцев операций и инструментов, наличие зависимостей и отсутствие циклов.
Команда enable включает недостающие обязательные зависимости. Предпросмотр через
--dry-run показывает итоговое состояние без записи. Уже включённые зависимости
продолжают наследоваться. При отключении зависимости флаг enabled у зависимого
модуля сохраняется, active становится false, причины перечислены в blockedBy.

Все изменения config.json из Core выполняются через updateConfig. Файл
config.json.lock.sqlite рядом с конфигурацией служит для межпроцессной
блокировки. SQLite освобождает её при завершении процесса. После пяти секунд
ожидания операция возвращает ошибку занятости. Содержимое JSON читается после
получения блокировки и заменяется атомарно. Внешние редакторы файлов в этом
протоколе не участвуют. Повторная запись одного параметра заменяет его значение.

## Skills pilot (Phase 4)

Манифест модуля `skills` в `src/aks/registry.mjs` объявляет владение
CLI-командами `skills` и `project skills` через поверхность `commands`.
`assertModuleAvailable` в `src/aks/modules.mjs` проверяет состояние модуля для
контекста проекта (`--project` или `AKS_PROJECT_ID`).

При отключённом или приостановленном модуле `skills`:

- `aks skills ...` и `aks project skills ...` завершаются ошибкой
  `Module disabled: skills` или `Module suspended: skills`;
- `aks modules`, `aks help`, `aks init`, `aks version` и `aks mcp` остаются
  доступны; в `aks help` при неактивном Skills скрываются строки команд Skills;
- standalone MCP не показывает инструменты `skills_*` в `tools/list` и
  отклоняет прямой `tools/call`;
- строки таблицы `skills` и файлы навыков сохраняются.

После повторного `aks modules enable skills --project <id>` команды CLI и
инструменты MCP возвращаются, данные остаются на месте. Профиль и `--dry-run`
не меняют состояние до фактической записи конфигурации.

Глобальное отключение Skills (`--global`, профиль или сброс глобальной
секции, меняющий активность Skills) применяет состояние через
`applySkillsModuleState` из `src/aks/module-lifecycle.mjs` (композиционный
слой Operations, Core не импортирует доменные модули). Управляемые
symlink-ссылки в каталогах агентов, ведущие в `activeSkillsDir` или
`routerSkillRoot(p)` (включая `skill-router`), и ссылки `.bb/skills` проектов
на `.agents/skills` снимаются. Файлы навыков, источники, router-файлы и записи
таблиц `skills`/`project_skills` сохраняются. При повторном глобальном
включении ссылки восстанавливаются идемпотентно, существующие конфликты не
перезаписываются, значение `skillsRouter.enabled` не меняется. Отключение
только для проекта (`--project`) и `--dry-run` ссылки не трогают.

Проверки:

```sh
node --test tests/aks/modules.test.mjs tests/aks/skills-module-lifecycle.test.mjs
npm test
npm run check
git diff --check
```
