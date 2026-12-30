# Connections kept unchosen while Use on could not be read

`integrations/use-on-held.json` (0600) lists the ids of connections added unchosen while `integrations/use-on.json` could not be read and then not taken back out (`docs/integrations.md`, "Use on").
A listed connection stays unchosen through a restart and through a restored `use-on.json` that does not name it.
The save that writes `use-on.json` afresh (`docs/saved-data-compatibility.md`, "A connection's Use on")
writes a listed connection unchosen, where every other connection that takes Use on is marked `unread`.
The captain's choice for a listed connection removes it from the list, and All projects removes it before the entry is written, since a missing entry is All projects.
An older build never reads the file, so after a downgrade the connection serves the way every connection without a limit does until this build is back.
A missing or unreadable list names none.
