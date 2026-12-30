import { afterEach, describe, expect, it, vi } from "vitest";
import { NOTES_ADD_TOOL, serveNotesHttp } from "../../../../../tests/helpers/mcpStandIn";
import { scratchDir } from "../../../../../tests/helpers/scratchDirs";
import { hostEnv } from "../../../hostEnv";
import { atUtilityQos } from "../../../utilityQos";
import { mcpIntegration } from "./mcpIntegration";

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
  const http = await serveNotesHttp("modern");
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
  return { binding, id, notes: () => http.book.notes.length, during };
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
