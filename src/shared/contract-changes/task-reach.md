Adds the request `inf:integrations:reach`, which gives a task a connection limited to tasks given it, or takes it back with `none`, and answers the task's entries.
Adds the optional `tasksGiven` and `takesTasksGiven` fields to a row of the integrations view and to `inf:integrations:configure`'s patch: the row serves only tasks given it, or `unread` while that limit could not be read.
Adds the optional `connections` field to a task's detail: the connections given to the task and the actions of each.
Adds the `integration.reach` audit event.
A newer home omits the row and detail fields for views that do not list this change, so such a view shows no limit and offers none.
A newer view with an older home gets no `tasksGiven`, so it offers no control and never sends the patch field.
An older home never limits a connection to tasks given it: Use on still holds.
The request `inf:integrations:reach` takes an optional fifth value, `captain`, which the task page sends when the captain removes a connection, so the timeline and the audit event name them.
A row's `takesTasksGiven` says the home can keep the limit, so a view offers the control only then.
A task's entries gain `grant`, and an integration ask and a task's allowance may carry the `grant` they began under; an older build ignores each.
The request `inf:integrations:reach` honors `captain` only for taking a connection back; a give is always the first mate's.

`PlanConnection` gains an optional `approved` the app writes when a plan card goes up (the connection's reference and the covered actions by signature); the planner's own is replaced.

`IntegrationView` gains an optional `ref` beside `takesTasksGiven`, and `IntegrationSettingsPatch` an optional `opened` (the reference, Use on and the limit as the picker showed them) that the home compares before it writes; a home without it writes as before.

`TaskReachEntry` gains an optional `returned` (an action's own identity once it came back after a narrowing); a record without it reads as no action having left.
