import { describe, expect, it } from "vitest";
import { letsUnderUseOn, looksAt, ruleWordsUnderUseOn, stopUnderUseOn } from "./ruleUseOn";
import type { ListenedEvent } from "./scheduler";

/**
 * A connection pinned to one computer answers only a task running there
 * through its work link (INAF-6's approved plan, part 5; docs/integrations.md,
 * "Use on"). An event rule and a task's wait read events as no task, so
 * neither may arm on a pinned connection.
 */

const pinned: ListenedEvent = {
  integration: "mcp-notes-1",
  connection: "conn-1",
  name: "Notes",
  event: "note_added",
  label: "A note was added",
  every: 1,
  pinnedTo: "D_Laptop",
};
const unpinned: ListenedEvent = { ...pinned, pinnedTo: undefined };
const rule = { connection: "conn-1", projectId: "acme-api" } as const;
const wait = { connection: "conn-1", projectId: "acme-api", task: "t-laptop" } as const;

describe("an event rule on a pinned connection", () => {
  it("is not looked at, whether it is a rule of a project or a task's wait", () => {
    expect(looksAt(rule, pinned)).toBe(false);
    expect(looksAt(wait, pinned)).toBe(false);
  });

  it("is looked at once the connection is unpinned", () => {
    expect(looksAt(rule, unpinned)).toBe(true);
    expect(looksAt(wait, unpinned)).toBe(true);
  });

  it("stops a saved rule and a saved wait, saying why", () => {
    expect(stopUnderUseOn(rule, pinned)?.by).toBe("use-on");
    expect(stopUnderUseOn(wait, pinned)?.words).toContain("Notes is pinned to D_Laptop");
    expect(stopUnderUseOn(rule, unpinned)).toBeUndefined();
  });

  it("lets no project listen", () => {
    expect(letsUnderUseOn(pinned, "acme-api")).toBe(false);
    expect(ruleWordsUnderUseOn(pinned)).toContain("pinned to D_Laptop");
  });
});
