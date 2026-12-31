# A connection's pin to one computer

A connection's pin to one computer lives in the same file as `pin:<connection id>`,
a one-entry list of that computer's id,
so a build with Use on but without the pin reads the file whole and ignores the entry,
and serves a pinned connection to every task Use on allows until this build is back;
a save here drops a pin whose connection is removed,
and the first save after an unreadable file drops every pin with the rest.

The pin and Use on share `integrations/use-on.json` (`docs/saved-data-compatibility.md`, "A connection's Use on"; `docs/integrations.md`, "Use on").

A kept ask records `via`, the computer whose work link carried the request, so the click reads the same route;
an ask kept by a build without it has none and is refused at the click on a pinned connection.
