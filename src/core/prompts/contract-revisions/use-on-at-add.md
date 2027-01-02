# A new connection serves no project until the captain chooses its Use on

The captain approved part 4 of the connection-isolation plan: a connection just added is unavailable to tasks until the captain chooses where it may be used.

What the first mate is now told, in its `integration-add` and `integration-add-mcp` tool lines (`src/shared/integrationActions.ts`), each rule in its one home:

- `integration-add` takes `useOn` for every kind that takes Use on (the project ids it suggests, or null for All projects), and is refused without it with words saying what passes; it is refused for a code host and the inbox.
- The suggestion is shown by name on the captain's card and chooses nothing: the captain's picker opens empty, and the connection serves no project until they choose.
- `integration-add-mcp`'s line says the row it adds serves no project until the captain chooses its Use on in Settings.
- `integration-settings` refuses `useOn` for a connection the captain has not chosen yet, with words saying so.

Marked list from `node scripts/served-sentences.ts --base 6deafc8ac4`: the script lists 0 removed or altered sentences for both instruction sets, because the changed words sit in tool lines it does not count. By hand, the changed served sentences are:

- `integration-add` line, "A kind that takes Use on, every one but the code hosts and the inbox, also names useOn…": added; no earlier sentence dropped.
- `integration-add-mcp` line, "…and answers the row, which serves no project until the captain chooses its Use on in Settings → Integrations": altered; the earlier meaning is kept and the clause is added.
- `integration-settings` line, "…null is All projects, the default)": altered to stop calling All projects the default and to say a connection just added is refused until the captain chooses; its refusal for an unchosen row is new, served as a refusal's words only.

The fixed context grows by about 150 tokens.
