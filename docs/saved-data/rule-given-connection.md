# A rule's given connection

The `rule-given-connection` migration adds `schedules.given_connection`.
It is the connection reference an Automation rule gives to the one task each of its runs starts, or null when the rule gives none.
Only `ScheduleStore` writes it, and only when Settings saves the rule from the window.
An older profile's rows gain the column as null, so those rules give nothing.
A save that omits the field keeps the value already stored.
Dropping the column and its migration history row reverses the step.
