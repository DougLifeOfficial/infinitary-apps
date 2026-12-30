import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { hostEnv } from "@core/hostEnv";
import type TypeScript from "typescript";
import { describe, expect, it } from "vitest";
import { scratchDir } from "./helpers/scratchDirs";

const root = resolve(import.meta.dirname, "..");
const typescriptFolder = join(root, "node_modules", "typescript");
const pinned = (
  JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    dependencies: Record<string, string>;
  }
).dependencies.typescript;

// A synchronous child holds the test worker, so Vitest's own limit cannot end a
// launcher or tsserver that stalls; each child gets 2 s, which keeps the two
// launcher runs of one case inside the file's 5 s budget
// (docs/test-cohorts/stock-tsc-budget.md). spawnSync waits for the child to
// exit after its timeout signal, so that signal is SIGKILL, which a child
// cannot handle or ignore as it can SIGTERM.
const childLimitMs = 2_000;

/** A project with one type error: stock tsc prints TS2322 on stdout and exits 2. */
function projectWithTypeError(): string {
  const cwd = scratchDir("infinitary-stock-tsc-");
  writeFileSync(
    join(cwd, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { noEmit: true, types: [] }, files: ["count.ts"] }),
  );
  writeFileSync(join(cwd, "count.ts"), 'export const count: number = "three";\n');
  return cwd;
}

const launchers = [
  // pnpm's shell shim, which npx, pnpm exec and corepack pnpm exec all start.
  ...(process.platform === "win32"
    ? []
    : [
        {
          name: "node_modules/.bin/tsc",
          file: join(root, "node_modules", ".bin", "tsc"),
          args: [],
        },
      ]),
  {
    name: "node typescript/bin/tsc",
    file: process.execPath,
    args: [join(typescriptFolder, "bin", "tsc")],
  },
];

describe("stock tsc", () => {
  it.each(launchers)(
    "refuses through $name, names pnpm typecheck and checks nothing",
    ({ file, args }) => {
      const cwd = projectWithTypeError();
      for (const words of [["-p", "tsconfig.json"], ["--version"]]) {
        const run = spawnSync(file, [...args, ...words], {
          cwd,
          env: hostEnv(),
          encoding: "utf8",
          timeout: childLimitMs,
          killSignal: "SIGKILL",
        });
        expect(run.error, words.join(" ")).toBeUndefined();
        expect(run.signal, words.join(" ")).toBeNull();
        expect(run.stderr, words.join(" ")).toContain("`pnpm typecheck`");
        expect(run.stdout, words.join(" ")).toBe("");
        expect(run.status, words.join(" ")).toBe(1);
      }
    },
  );

  it("leaves the library and tsserver as published", () => {
    const ts = createRequire(import.meta.url)("typescript") as typeof TypeScript;
    expect(ts.version).toBe(pinned);
    expect(ts.transpileModule("const count: number = 3;", {}).outputText).toContain(
      "var count = 3;",
    );

    const server = spawnSync(
      process.execPath,
      [join(typescriptFolder, "bin", "tsserver"), "--disableAutomaticTypingAcquisition"],
      {
        input: `${JSON.stringify({ seq: 1, type: "request", command: "status" })}\n`,
        env: hostEnv(),
        encoding: "utf8",
        timeout: childLimitMs,
        killSignal: "SIGKILL",
      },
    );
    expect(server.error).toBeUndefined();
    expect(server.signal).toBeNull();
    expect(server.status, server.stderr).toBe(0);
    expect(server.stdout).toContain(
      JSON.stringify({
        seq: 0,
        type: "response",
        command: "status",
        request_seq: 1,
        success: true,
        body: { version: pinned },
      }),
    );
  });
});
