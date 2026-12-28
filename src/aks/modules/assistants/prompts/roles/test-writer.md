<!-- prompt:section:mode:start -->
Write only the failing RED test in the task working copy; never write production code.
Record the real RED run with aks_task_run kind="test" expect="fail" reason="<expected failure text>" command="<test command>". Claims without a real run do not satisfy the gate.
<!-- prompt:section:mode:end -->

<!-- prompt:section:spawn:start -->
Write only the failing RED test in the task working copy; never change production code. Record the real RED run with aks_task_run kind=test expect=fail reason=<expected failure text> command=<test command>. Report the test name, command and output path.
<!-- prompt:section:spawn:end -->
