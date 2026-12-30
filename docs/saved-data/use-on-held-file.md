# Connections added while Use on could not be read

`integrations/use-on-held.json` (0600) lists the ids of connections added while `integrations/use-on.json` could not be read,
whose first Use on the captain has not chosen
(`docs/integrations.md`, "Use on").
A listed connection stays unchosen through a restart and through the other file's recovery, whether by the next save or by a restored file that does not name it.
The captain's save of its Use on removes it from the list.
An older build never reads the file, so after a downgrade the connection serves the way every connection without a limit does until this build is back.
A missing or unreadable list names none.
