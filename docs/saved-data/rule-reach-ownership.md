# Rule reach ownership

The `rule-reach-ownership` migration adds `rule_reach_owners`.
Only `TaskService` writes it through `ruleReachOwners`.
An owner row records the exact direct-run claim, task and connection, and whether its reservation is held, blocked or ended.
A partial unique index allows at most one held reservation per rule, and a task index finds its held reservations when it closes.
Blocked and ended rows stay as consumed-run records, so a later retry cannot give a run to another task after it was blocked.
A rule reservation is separate from the task's own reach record.
The host binds the reservation, the rule's given connection and the task in one write, then gives the connection only when the reservation is held.
A give that is refused rolls that reservation back, and the task still starts.

A completed one-time rule with a held reservation stays in Automation until the reservation ends, so the rule remains available while its task runs.
An explicit ending matches the run, rule, task and connection; a stale ending cannot end another run's reservation.
The reservation ends in the same write that drops the rule-given entry from the task, including when the rule's connection changes or the rule is removed, when the captain removes the entry, and when the entry no longer holds.
Waiting asks for that connection are cleaned up after that write commits.
A kept yes covers a call only under the grant bound now, so an entry that is gone refuses the call after a restart.

Existing profiles have no rows.
An older build refuses a profile whose migration history it does not know.
Dropping both indexes, the table and its migration history row reverses the step.
