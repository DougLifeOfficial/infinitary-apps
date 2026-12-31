# The budget of the stock tsc refusal's check

This row belongs to the table of budgets in `docs/test-cohorts.md`; the behavior is in `docs/testing/stock-tsc.md`.

| File | Depends on | Budget |
| --- | --- | --- |
| `tests/stock-tsc.test.ts` | TypeScript's installed `tsc` launcher through pnpm's shell shim and through Node, on a scratch project with a type error; the installed library, and `tsserver` answering one status request | 5 s default (Linux slowest case 0.39 s) |
