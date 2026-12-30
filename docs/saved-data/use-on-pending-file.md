# The connections there were before an add

`integrations/use-on-pending.json` (0600) is `{"before": [...]}`,
the ids of the connections there were when the first of any overlapping adds began,
leaving out any connection from an earlier add that still waits for its first choice,
saved before it saves anything (`docs/integrations.md`,
"Use on").
A connection that takes Use on,
is not a panel's offer and is not in the list came in under that add and is unchosen until the captain chooses,
whether `use-on.json` holds no entry for it,
an `unread` one or cannot be read;
a saved list for it is the choice and wins.
The file stays after the add finishes, for as long as any such connection waits for the captain's first choice,
so a `use-on.json` that later cannot be read still leaves that connection unchosen, with the empty picker and no first Use on from the first mate,
while connections that were there before read `unread` and keep ordinary recovery.
The captain's choice, Selected projects or All projects, adds the connection to the list;
when none waits, the file is written as `{}`.
The next add records any entry an interruption left unwritten before it replaces the list, and does not start when it cannot;
the list it saves leaves out a connection that still waits for its first choice, so that connection stays unchosen.
The captain's All projects for such a connection saves its `unchosen` entry first where it holds anything else,
adds it to the list,
then drops the entry;
the connection stays unchosen until the entry is gone.
An entry that reads `unread` after a rebuild of `use-on.json` is written `unchosen` for such a connection when the add settles.
A list that is missing,
is `{}` or cannot be read names none,
and every connection keeps the choice its entry says;
a damaged list therefore protects nothing for a connection whose entry was never written.
A build that has Use on but not this part reads `use-on.json` alone and ignores this file,
so it reads a connection with no entry as All projects;
the add writes the entry before the provider saves the connection, so only a connection an older build or an interrupted add left without one reads that way,
and a build before Use on reads neither file.
