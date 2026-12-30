import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/** What ends an entry (the captain's INAF-6 plan, part 2: close, Remove, narrowing, a Use on change, a replaced connection, a changed or Off action). */
describe("an entry ends", () => {
  it("when the connection stops being limited to tasks given it", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    service.configure("mcp-work-notes", { tasksGiven: false });
    expect(held.entries.get("t-docs")).toEqual([]);
    expect(held.audits.at(-1)).toMatchObject({ change: "ended", by: "host" });
  });

  it("when a Use on change leaves out the task's project", () => {
    const { service, give, held } = taskReachService({ "t-docs": "docs-site" });
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    service.configure("mcp-work-notes", { useOn: ["home-site"] });
    expect(held.entries.get("t-docs")).toEqual([]);
    expect(held.notes.at(-1)).toContain("Use on no longer includes this task's project");
  });

  it("when a named action is turned Off, leaving the rest", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note", "send_note"]);
    service.configure("mcp-work-notes", { actions: { read_note: false } });
    expect(held.entries.get("t-docs")?.[0]?.actions).toEqual({
      kind: "named",
      actions: [expect.objectContaining({ name: "send_note" })],
    });
    expect(held.audits.at(-1)).toMatchObject({ change: "narrowed", actions: "send_note" });
  });

  it("when the first mate takes it back, and a waiting ask clicked after is refused with nothing run", async () => {
    const { service, give, callAs, ran, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    // Asks the captain: the connection's read action is not Always allowed.
    await callAs("t-docs", "read_note", { title: "A" });
    const [waiting] = [...asks.asks.keys()];
    expect(waiting).toBeDefined();
    service.withdrawReach({
      taskId: "t-docs",
      connection: "Work notes",
      by: "firstmate",
      why: "Its brief changed.",
    });
    const clicked = await service.sendAsk("t-docs", waiting as string, "once");
    expect(clicked.ok).toBe(false);
    expect(ran).toEqual([]);
    expect((await callAs("t-docs", "read_note", { title: "A" })).refused).toBe("refused");
  });

  it("when the task closes, which the record answers with no entries", async () => {
    const { service, give, held, callAs, ran } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    service.setRule("mcp-work-notes", "read_note", true);
    give("t-docs", "all");
    held.entries.delete("t-docs");
    const answer = await callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(ran).toEqual([]);
  });

  it("when the connection is removed, and a connection added later under its id starts with nothing given", async () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await service.remove("mcp-work-notes");
    expect(held.entries.get("t-docs")).toEqual([]);
  });
});

/** The unread rule INAF-6's plan keeps from Use on: a limit that cannot be read is treated as the closest one. */
describe("an unreadable use-on.json", () => {
  it("serves no task a marked connection it was given, until Use on is saved again", async () => {
    const { root, service, give, callAs, ran } = taskReachService();
    service.setRule("mcp-work-notes", "read_note", true);
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    expect((await callAs("t-docs", "read_note", { title: "A" })).refused).toBeUndefined();
    writeFileSync(join(root, "use-on.json"), "{ not json");
    const refused = await callAs("t-docs", "read_note", { title: "A" });
    expect(refused.refused).toBe("refused");
    expect(ran).toEqual(["read_note"]);
    service.configure("mcp-work-notes", { useOn: null });
    expect(service.view().integrations.find((row) => row.id === "mcp-work-notes")?.tasksGiven).toBe(
      "unread",
    );
  });
});
