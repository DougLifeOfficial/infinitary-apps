# The first mate harness quits at each test's end

Repo rule: this is how this repository's first mate tests end, and no app behavior reads it.

`createTrackedAgent` (`tests/helpers/firstmateHarness.ts`),
which makes every first mate the harness builds,
ends each test with the app's quit (`src/core/index.ts`):
the first mate's `dispose()` and its crew's `disposeAll()`.
Each runs once, so a quit the test already started, awaited or not, is joined rather than run again.
That quit stops waiting after `QUIT_SETTLE_MS` and lets go of a session without waiting for its last write,
so the test's end then waits with no time bound for the seat's attach that was in flight when the quit began,
for every session the first mate's seats opened to close,
and for the crew work the quit waits for: sessions it let go of, ready sweeps, starts behind an answer and computer moves.
None of them then writes into the harness's scratch folder after the file's cleanup removed it, which the run's leftover check would name as `infinitary-agent-*`.
A writer that never ends holds the test's end until Vitest's hook time limit fails the test at the harness's `onTestFinished`.
