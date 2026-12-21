`inf:work:use-integration` carries an optional `proof`: a computer that runs work reads which program called its task channel and says `proven` or `unproven` with a typed reason (`another-task`, `no-task`, `unreadable` or `unsupported`).
The proof names the task the computer read it for; the home names the task from its own record of the placed conversation and takes a proof only when the two agree, otherwise reading it as unproven for another task, and nothing reads the proof yet.
A computer sends the field only to a home that lists this change, and a home reads a request with no `proof` as unproven for the reason `unsupported`.
An older home never receives the field, and an older computer sends none.
