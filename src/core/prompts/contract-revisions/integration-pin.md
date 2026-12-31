# Pin a connection to one computer's tasks

Integration pin (INAF-6's approved plan, part 5, computer pin; app change for every project).

What the first mate is now told: `integration-settings` takes `onlyOn`, a paired computer's id or null for any computer, beside `useOn`, and its roster names a pinned connection by the computer's name and, once, says a pinned connection answers only tasks running on that computer through its work link, so the first mate's own chat, a task on any other computer and a task on this one are refused.

Its home: the `integration-settings` tool description (`src/shared/integrationActions.ts`) and the integrations roster line (`IntegrationsService.rosterLine`, `ONLY_ON_ROSTER_WORDS`).
It names nothing only this repository has.
The fixed context grows by about 90 tokens only for a first mate with a pinned connection, and by about 30 tokens in the tool description.
