# The connections there were before an add

`integrations/use-on-pending.json` (0600) is `{"before": [...]}`, the ids of the connections there were when the oldest running add began, saved before it saves anything (`docs/integrations.md`, "Use on").
A connection that takes Use on, is not a panel's offer and is not in the list came in under that add and is unchosen until the captain chooses, whatever `use-on.json` holds for it or fails to hold.
When the add has finished and every such connection has its `unchosen` entry in `use-on.json`, the file is written as `{}`.
The next add records any entry an interruption left unwritten before it replaces the list, and does not start when it cannot.
The captain's All projects for such a connection drops its entry and then adds it to the list; the connection stays unchosen until both have run.
A list that is missing, is `{}` or cannot be read names none, and every connection keeps the choice its entry says.
A build with Use on reads `use-on.json` alone and ignores this file, so it reads a connection with no entry as All projects while an add is unrecorded; the entry the add writes right after the connection is saved is the one it reads, and a build before Use on reads neither file.
