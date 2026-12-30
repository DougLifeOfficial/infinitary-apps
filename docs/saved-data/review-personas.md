# A runbook crew section's persona name

A crew section in a personal runbook's `runbook.json` may carry `persona`, the name of a review persona (`docs/runbooks.md`, "Review personas").
No migration comes with it: the field is optional, a section saved before it has none and serves as it did, and `ReviewPersonas` is the only writer of the folders that hold personas.
A repository's personas live in `runbooks/review-personas-<repository id>-<hash>/` in the personal workspace:
`runbook.json` limited to that repository, and one Markdown file per persona named `<id>.<revision>.md`:
the id is never reused, each save renews the revision tail, and a name already taken is never replaced.
An older build rejects the manifest, since `runbookSectionSchema` is strict, and lists the folder as an unreadable personal runbook with its reason,
so its personas serve nothing there while the files stay; a build that reads `persona` serves them again.
A save or delete retires only the text the earlier manifest named for that persona;
deleting the last persona removes the texts and leaves the manifest with no sections, which the runbook list hides unless the folder carries rules of its own;
every other file stays in place.
The id of a project's persona runbook belongs to this writer's folder of that name while the folder holds the writer's manifest (an empty one included) and no rules,
and any other runbook carrying it is not admitted;
a runbook that only looks alike is ordinary, and a first save is refused while another runbook holds the id.
The persona read names the runbook of each repository whose folder passes the writer's ownership proof,
and only those rows are worded by the app; a folder it did not write keeps its own name and description.
The Runbooks reply carries no persona marker.
A window showing the personas reads again on the `runbooks_changed` event and when it returns to rest after an open editor or question.
