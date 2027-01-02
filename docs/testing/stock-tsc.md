# Stock tsc refuses to run

`pnpm typecheck` is the one typecheck (`docs/testing.md`, "The required typecheck").
The project's patch on TypeScript,
`patches/typescript@5.9.3.patch` in `pnpm-workspace.yaml`'s `patchedDependencies`,
makes its `bin/tsc` print a refusal naming `pnpm typecheck` on stderr and exit 1 before it loads the compiler.
Why: without build mode, stock `tsc` runs out of memory on `tsconfig.node.json`, and on the root `tsconfig.json`, which lists no files and three references, it checks no files and exits 0.
`npx tsc`, `pnpm exec tsc`, `corepack pnpm exec tsc` and `node_modules/.bin/tsc` all start that one file.
The library and `bin/tsserver` stay as published for the scripts, lints and editors that load them, and `tests/stock-tsc.test.ts` holds the refusal and both.
A working copy installed before the patch keeps stock `tsc` until its next install:
`pnpm install` runs one,
and so does pnpm itself before the next `pnpm run` or `pnpm exec` once the lockfile has changed,
while `npx tsc` and `node_modules/.bin/tsc` start none.
Repo rule: this is how this repository's own checks work; the app loads TypeScript's library and never starts `tsc`.
