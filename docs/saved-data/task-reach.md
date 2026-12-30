# Connections given to a task

A connection can be marked "Only tasks given it" in `use-on.json`, under the reserved key `~<connection id>` whose value is `["tasks"]`, or `"unread"` while the file could not be read.
A mark that crossed in either direction also writes `^<connection id>`, a list of one random id.
It is written in the same write, and is the identity of the connection's unmarked time, which a restart keeps and a removed connection takes with it.
A task's delivery record holds `taskReach`, the entries giving it a marked connection (reference, actions, who gave it, why and when).
An older build ignores the reserved key and the field, so it never limits a connection to given tasks: Use on still holds, and a task keeps reaching what it did before.
A build that reads a file with a mark reads every other key as before; a record with `taskReach` keeps it in its evidence, so a save by an older build keeps it too.
Each entry also keeps its `grant`, which begins with the `^<connection id>` id the file held when it was given and then a random id.
It stops holding the moment the file is saved with a new `^` id, and it stays while the entry only changes and is new once it ended,
and `returned`, the identity of each action that came back into what the entry covers after it narrowed past it, so an action's yeses are judged by the entry's `grant` and its own `returned` id.
An action of an all or reads entry that is turned Off or unavailable takes an id beginning `lost:` while it is out of reach, so a click taken before it left never runs after it returns.
Every covered action is tracked in `returned` from the first reading, with an empty id that changes no held grant, so one that leaves the connection's catalog takes a `lost:` id too.
A record without `returned` reads as every action never having left.
A task's kept ask and allowance for a connection limited to tasks given it may carry that `grant`; one without it, or under another grant, covers no call, so an older record asks again.
An older build ignores the field.

A plan part's declared connection (`planParts[].connections[]`, inside the plan card's saved chain) may carry `approved`, which is `{connection, actions: [{name, signature}]}`.
The app writes it when the card goes up.
A chain saved without it is read as unverifiable: the start gives nothing for that declaration and names it.
