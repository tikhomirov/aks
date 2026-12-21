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

На этом этапе фильтрация действует только в standalone MCP. Профили не заменяют права доступа.
CLI, API, встроенный runtime BB и фоновые процессы пока работают по прежним правилам.
