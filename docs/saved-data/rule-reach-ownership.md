# Rule reach ownership

The `rule-reach-ownership` migration adds `rule_reach_owners` and `rule_reach_retirements`.
Only `TaskService` writes them through `ruleReachOwners`.
An owner row records the exact direct-run claim, task and connection, a host-created generation, and whether its reservation is held, blocked or ended.
A partial unique index allows at most one held reservation per rule, and a task index finds its held reservations when it closes.
Blocked and ended rows stay as consumed-run records, so a later retry cannot give a run to another task after it was blocked.
An independent task connection remains on the task's own reach record; the rule reservation is a separate record and neither one overwrites the other.

When the host records a completed one-time rule's natural retirement, it keeps the rule id without depending on retained schedule history.
A repeating, unfinished or missing rule cannot be newly marked retired; repeating an already recorded retirement succeeds after its rule is removed.
The existing reservation remains held until it ends, but the retired rule cannot reserve another.
An explicit ending matches the run, rule, task, connection and generation; a stale ending cannot end another generation or an independent entry.
These records are not grants and change no connection access, approval or Automation control.
Before they are used for access, the host must bind the reservation, rule setting and task creation in one transaction and implement the grant, generation checks and approval cleanup.

Existing profiles have no rows.
An older build refuses a profile whose migration history it does not know.
Dropping both indexes, both tables and their migration history row reverses the step.
