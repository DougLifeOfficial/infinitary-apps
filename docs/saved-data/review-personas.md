# A runbook crew section's persona name

A crew section in a runbook's `runbook.json` may carry `persona`, the name of a review persona (`docs/runbooks.md`, "Review personas").
No migration comes with it: the field is optional, a section saved before it has none and serves as it did, and `ReviewPersonas` is the only writer of the folders that hold personas.
A repository's personas live in `review-personas/review-personas-<repository id>-<hash>/` in the app's data folder, apart from the added and the personal runbooks:
`runbook.json` limited to that repository, and one Markdown file per persona named `<id>.<revision>.md`:
the id is never reused, each save renews the revision tail, and a name already taken is never replaced.
An older build never reads that folder, so its personas serve nothing there and its Runbooks list does not show them, while the files stay; a build that reads them serves them again.
The folder rides the saved record a home move or a standby copy carries, so the personas travel with the settings and projects.
A save or delete retires only the text the earlier manifest named for that persona;
deleting the last persona removes the texts and leaves the manifest with no sections, which the runbook list hides;
every other file stays in place.
A runbook already admitted under a persona runbook's id keeps its place, and the persona folder with that id is not served.
A review's record keeps `delivery.servedPersonas`, the personas its conversation opened with (runbook id and name, selector, hash of its text),
so a resumed review is compared with them; it is written only when the task accepts the conversation; a record without it reads as unknown.
The persona read names the runbook of each repository whose folder passes the writer's ownership proof,
and only those rows are worded by the app; a folder it did not write keeps its own name and description.
The Runbooks reply carries no persona marker, so an older desktop reads a newer home's reply as it always did.
A window showing the personas reads again on the `runbooks_changed` event and when it returns to rest after an open editor or question.
