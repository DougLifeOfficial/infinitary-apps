# The first mate gives a task only the connections its brief needs

INAF-6's approved plan, part 2 (the captain's answer to question 4: "The first mate, from the brief, with its reason on the timeline").
A connection the captain marks "Only tasks given it" serves only the tasks the first mate gives it, so the first mate now has `integration-give` in the action catalog (`app_change`, tier judgment): task, connection, actions (`all`, `reads`, action names, or `none` to take it back) and one sentence of why, which goes on the task's timeline only (the audit stream records the change, never the reason).
Its one home is that action's line, which says to give the reads when the brief only looks, named actions when it does one thing and nothing when it needs none, that a connection past its Use on is refused, that children, follow-ups and parts start with none, and never to widen Use on itself.
The roster says once, on each marked connection, that only tasks given it reach it (`TASKS_GIVEN_WORDS`); its line names it "only tasks given it".
No other served sentence changes, so no marked list is attached.
The first mate's fixed context grows by the action's line, about 220 tokens.
A plan part may declare `connections` ({connection, actions, why}) in the planner's parts description; start_plan gives each to that part's task before it starts and names any it refused in `reachRefused`. The planner's parts description grows by one clause, about 45 tokens.
