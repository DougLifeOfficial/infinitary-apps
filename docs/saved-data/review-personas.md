# A runbook crew section's persona name

A crew section in a personal runbook's `runbook.json` may carry `persona`, the name of a review persona (`docs/runbooks.md`, "Review personas").
No migration comes with it: the field is optional, a section saved before it has none and serves as it did, and `ReviewPersonas` is the only writer of the folders that hold personas.
A repository's personas live in `runbooks/review-personas-<repository id>-<hash>/` in the personal workspace:
`runbook.json` limited to that repository, and one Markdown file per persona, named by an id that is never reused.
An older build rejects the manifest, since `runbookSectionSchema` is strict, and lists the folder as an unreadable personal runbook with its reason,
so its personas serve nothing there while the files stay; a build that reads `persona` serves them again.
Deleting the last persona removes the manifest and its text file, and the folder when nothing else is in it.
The app lists and words a folder as its own persona runbook only when it passes the writer's ownership proof; a folder it did not write keeps its own name and description.
A window showing the personas reads again on the `runbooks_changed` event.
