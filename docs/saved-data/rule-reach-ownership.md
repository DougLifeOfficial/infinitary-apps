# Rule reach ownership

The `rule-reach-ownership` migration adds `rule_reach_owners`.
Only `TaskService` writes it through `ruleReachOwners`.
An owner row records the exact direct-run claim, task and connection, and whether its reservation is held, blocked or ended.
A partial unique index allows at most one held reservation per rule, and a task index finds its held reservations when it closes.
Blocked and ended rows stay as consumed-run records, so a later retry cannot give a run to another task after it was blocked.
A rule reservation is separate from the task's own reach record; coexistence must be verified when rule grants are implemented.

A completed one-time rule with a held reservation stays in Automation until the reservation ends, so the rule remains available while its task runs.
An explicit ending matches the run, rule, task and connection; a stale ending cannot end another run's reservation.
These records are not grants and change no connection access, approval or Automation control.
Before they are used for access, the host must bind the reservation, rule setting and task creation in one transaction and implement the grant, ownership checks and approval cleanup.

Existing profiles have no rows.
An older build refuses a profile whose migration history it does not know.
Dropping both indexes, the table and its migration history row reverses the step.
