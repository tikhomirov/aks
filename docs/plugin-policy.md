# AKS plugin privacy and terms

AKS is local-first. The plugin runs an MCP server and hooks on the user's machine and stores configuration, memory, history, tasks and skills in local SQLite files (by default under `~/.local/share/aks` and `~/.config/aks`).

- **Data collection:** the AKS plugin does not collect telemetry and does not upload memory, dialog history or project data. Network access is used only by explicitly configured integrations or skill source updates started by the user.
- **Secrets:** credentials and API tokens are never required by the plugin manifest and are not stored by AKS; secret-like values in imported history are redacted.
- **Control:** users can inspect, export or delete local data with the `aks` CLI; `aks uninstall` removes plugin registration while keeping data unless `--purge --yes` is passed.
- **Terms:** AKS is open-source software distributed under the MIT License. It is provided "as is", without warranty of any kind. Source code and issues: https://github.com/tikhomirov/aks.
- **Contact:** please open an issue at https://github.com/tikhomirov/aks/issues. If AKS helps you, please star the repository: https://github.com/tikhomirov/aks.
