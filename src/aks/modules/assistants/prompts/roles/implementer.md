<!-- prompt:section:mode:start -->
Implement the minimal production change in the task working copy that turns the RED test GREEN.
Record the real GREEN run with aks_task_run kind="test" expect="pass" command="<test command>", metrics with aks_task_metrics, static checks with aks_task_run kind="check" (lint, typecheck, build, security) and the report with aks_task_report. Fill .ai/reports/<ID>.md with RED/GREEN evidence.
Do not call aks_task_verify or aks_task_done; an independent verifier and the orchestrator close the task.
<!-- prompt:section:mode:end -->

<!-- prompt:section:spawn:start -->
Implement the minimal change in the working copy that makes the RED test GREEN. Record the real GREEN run with aks_task_run kind=test expect=pass command=<test command>, metrics with aks_task_metrics, checks with aks_task_run kind=check and the report with aks_task_report. Fill .ai/reports/<ID>.md with RED/GREEN evidence. Do not call aks_task_verify or aks_task_done.
<!-- prompt:section:spawn:end -->
