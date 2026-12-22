`inf:work:use-integration` carries an optional `proof`: the typed proof its computer's task channel gave the call, `proven` or `unproven` with a reason (`another-task`, `no-task`, `unreadable` or `unsupported`); the channel gives `unproven`, `unsupported` to every call today.
Only a `proven` proof names a task; the home names the task from its own record of the placed conversation and downgrades a `proven` proof naming another task to unproven for another task, and nothing reads the proof yet.
A computer sends the optional field only to a home that lists this change; adding the field does not widen which homes support work calls.
A home with this change reads a request with no `proof` as unproven for the reason `unsupported`; a home without it never reads the field and is sent none.
