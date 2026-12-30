import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STAND_IN } from "../../../../../tests/helpers/mcpIntegrationHome";
import {
  NOTES_ADD_TOOL,
  NOTES_URI,
  SAMPLE_NOTES,
  serveNotesHttp,
} from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { MCP_READ_RESOURCE, mcpIntegration } from "./mcpIntegration";

/**
 * INAF-6 plan, part 2: a task whose reach ended while a request waited for its
 * address to be looked up sends nothing, and a request that did leave is untouched.
 * The server is the notes stand-in over HTTP on 127.0.0.1 under a name a stand-in
 * resolver answers, so the lookup is a wait the test controls.
 */
vi.setConfig({ testTimeout: 15_000 });
vi.mock("../../../utilityQos", async (importOriginal) =>
  (await import("../../../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);

const opened: { close: () => Promise<unknown> }[] = [];
afterEach(async () => {
  for (const one of opened.splice(0)) await one.close();
});

async function world() {
  const reads: string[] = [];
  const http = await serveNotesHttp("modern", undefined, undefined, undefined, (_reply, body) => {
    const method = (body as { method?: string } | undefined)?.method;
    if (method === "resources/read") reads.push(method);
    return false;
  });
  const port = new URL(http.url).port;
  const during: { lookup?: () => void } = {};
  const binding = mcpIntegration({
    root: scratchDir("mcp-leaving"),
    env: () => hostEnv(),
    belowUi: (file, args) => atUtilityQos(file, args),
    cwd: () => process.cwd(),
    version: "0.0.0-test",
    changed: () => {},
    resolve: async (hostname) => {
      if (hostname !== "notes.box.test") throw new Error(`no answer for ${hostname}`);
      during.lookup?.();
      return ["127.0.0.1"];
    },
  });
  opened.push({
    close: async () => {
      await binding.close?.();
      await http.close();
    },
  });
  const id = await binding.add?.({ name: "Notes", runs: `http://notes.box.test:${port}/mcp` });
  if (!id) throw new Error("the stand-in server was not added");
  return {
    binding,
    id,
    notes: () => http.book.notes.length,
    resourceReads: () => reads.length,
    during,
  };
}

describe("a task's tool call that waits for the server's address", () => {
  it("sends nothing when its reach ended during the lookup, and is no unknown outcome", async () => {
    const w = await world();
    let stopped: string | undefined;
    w.during.lookup = () => {
      stopped = "Not run: this task's reach changed.";
    };
    const before = w.notes();
    const caller = { kind: "task" as const, taskId: "t-docs", holds: () => stopped };
    const answer = await w.binding
      .call(w.id, NOTES_ADD_TOOL, { text: "x" }, caller)
      .catch((error: unknown) => error);
    expect(w.notes()).toBe(before);
    expect(answer instanceof Error ? answer.message : JSON.stringify(answer)).toContain(
      "reach changed",
    );
    expect(answer instanceof Error && answer.constructor.name).toBe("McpConnectError");
  });

  it("sends the request while its reach still holds", async () => {
    const w = await world();
    const before = w.notes();
    const caller = { kind: "task" as const, taskId: "t-docs", holds: () => undefined };
    await w.binding.call(w.id, NOTES_ADD_TOOL, { text: "x" }, caller);
    expect(w.notes()).toBe(before + 1);
  });
});

/** Stops the caller at the last of its reads only, once a first run has counted them. */
async function judgedAtTheLastRead<T>(run: (holds: () => string | undefined) => Promise<T>) {
  let reads = 0;
  await run(() => {
    reads += 1;
    return undefined;
  });
  let seen = 0;
  const ended = await run(() =>
    ++seen === reads ? "Not run: this task's reach changed." : undefined,
  ).catch((error: unknown) => error);
  return { reads, seen, ended };
}

describe("a task's remote resource read", () => {
  it("is sent while its reach holds, and not when only the read as the request leaves refuses", async () => {
    const w = await world();
    const call = (holds: () => string | undefined) =>
      w.binding.call(
        w.id,
        MCP_READ_RESOURCE,
        { uri: NOTES_URI },
        {
          kind: "task" as const,
          taskId: "t-docs",
          holds,
        },
      );
    const start = w.resourceReads();
    const { reads, seen, ended } = await judgedAtTheLastRead(call);
    expect(w.resourceReads() - start).toBe(1);
    // One read after the link and one as the request leaves; dropping either lowers the count.
    expect(reads).toBeGreaterThanOrEqual(2);
    expect(seen).toBe(reads);
    expect(ended instanceof Error ? ended.message : "").toContain("reach changed");
    expect(ended instanceof Error && ended.constructor.name).toBe("McpConnectError");
  });
});

describe("a task's call on a local server", () => {
  async function local() {
    const root = scratchDir("mcp-leaving-local");
    const file = join(root, "notes.json");
    writeFileSync(file, JSON.stringify({ notes: [...SAMPLE_NOTES] }));
    const binding = mcpIntegration({
      root,
      env: () => hostEnv(),
      belowUi: (command, args) => atUtilityQos(command, args),
      cwd: () => root,
      version: "0.0.0-test",
      changed: () => {},
    });
    opened.push({ close: async () => binding.close?.() });
    const id = await binding.add?.({
      name: "Notes",
      runs: `'${process.execPath}' '${STAND_IN}' stdio modern '${file}'`,
    });
    if (!id) throw new Error("the stand-in server was not added");
    return { binding, id, notes: () => JSON.parse(readFileSync(file, "utf8")).notes.length };
  }
  const caller = (holds: () => string | undefined) => ({
    kind: "task" as const,
    taskId: "t-docs",
    holds,
  });

  it("sends a tool call while its reach holds, and none when only the last read refuses", async () => {
    const w = await local();
    const call = (holds: () => string | undefined) =>
      w.binding.call(w.id, NOTES_ADD_TOOL, { text: "x" }, caller(holds));
    const start = w.notes();
    const { reads, seen, ended } = await judgedAtTheLastRead(call);
    expect(w.notes()).toBe(start + 1);
    // A local server has no transport wait: its one read is the one after the link.
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(seen).toBe(reads);
    expect(ended instanceof Error ? ended.message : "").toContain("reach changed");
  });

  it("reads a resource while its reach holds, and returns nothing when only the last read refuses", async () => {
    const w = await local();
    const call = (holds: () => string | undefined) =>
      w.binding.call(w.id, MCP_READ_RESOURCE, { uri: NOTES_URI }, caller(holds));
    const { reads, seen, ended } = await judgedAtTheLastRead(call);
    // A local server has no transport wait: its one read is the one after the link.
    expect(reads).toBeGreaterThanOrEqual(1);
    expect(seen).toBe(reads);
    expect(ended instanceof Error ? ended.message : "").toContain("reach changed");
    expect(((await call(() => undefined)) as { text?: string }).text).toContain(SAMPLE_NOTES[0]);
  });
});
