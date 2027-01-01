# Direct automation run claims

The `direct-run-claims` migration adds `direct_run_claims`, written only by the task service.
Each row binds one schedule run and its rule to the directly created task and the inbox delivery that named the run.
The run id is unique and a task can hold only one claim.
The row is retained independently of the run history and task so that trimming history or removing a task cannot make a consumed run claimable again.
Existing profiles have no claims.
An older build refuses a profile whose migration history it does not know.
Dropping the table and its migration history row reverses the step.
The claim alone gives no connection and is not a grant or a record of a grant.
