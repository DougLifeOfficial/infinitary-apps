# Connections kept unchosen while Use on could not be read

`integrations/use-on-held.json` (0600) lists the ids of connections added unchosen while `integrations/use-on.json` could not be read and then not taken back out (`docs/integrations.md`, "Use on").
A listed connection stays unchosen through a restart and through a restored `use-on.json` that does not name it.
The save that writes `use-on.json` afresh writes a listed connection unchosen,
where every other connection that takes Use on is marked `unread` (`docs/saved-data-compatibility.md`,
"A connection's Use on").
The captain's choice for a listed connection tries to remove it from the list, and All projects removes it before the entry is written, since a missing entry is All projects.
If that removal or a restore after a failed write cannot be saved, the row is refused from memory only until a restart.
The list is a second place for what the add could not record in `use-on.json`,
so an add whose connection cannot be taken out and whose list cannot be written is kept refused from memory only,
and a restart forgets it.
A list that is missing or cannot be read names none, and a build with Use on but not this part ignores it.
Such a build reads `use-on.json` alone, so it keeps any denial recorded there, and serves a row noted only in the list the way a connection without a limit is served.
A build before Use on reads neither file and serves every connection that way.
