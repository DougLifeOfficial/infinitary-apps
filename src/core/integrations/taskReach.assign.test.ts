import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/** Who gives an entry (the captain's answer to question 4: the first mate, from the brief, with its reason), and what it refuses. */
describe("giving a task a connection", () => {
  it("records the first mate's reason on the task's timeline and the audit stream", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "reads");
    expect(held.notes).toEqual([
      "The first mate gave this task Work notes (reads only): Its brief needs the notes.",
    ]);
    expect(held.audits).toEqual([
      { kind: "mcp", connection: "Work notes", change: "given", actions: "reads", by: "firstmate" },
    ]);
    expect(service.reach.view("t-docs")).toMatchObject([
      { name: "Work notes", actions: "reads", by: "firstmate" },
    ]);
  });

  it("refuses an entry past the connection's Use on and gives nothing", () => {
    const { service, give, held } = taskReachService({ "t-out": "other-project" });
    service.configure("mcp-work-notes", { tasksGiven: true, useOn: ["home-site"] });
    expect(() => give("t-out", "all")).toThrow(/Use on leaves out this task's project/);
    expect(held.entries.get("t-out")).toBeUndefined();
  });

  it("refuses a connection that is not marked, a missing reason and an unknown action", () => {
    const { service, held } = taskReachService();
    const give = (actions: "all" | string[], why: string) =>
      service.reach.give({
        taskId: "t-docs",
        connection: "Work notes",
        actions,
        by: "firstmate",
        why,
      });
    expect(() => give("all", "needs it")).toThrow(/not limited to tasks given it/);
    service.configure("mcp-work-notes", { tasksGiven: true });
    expect(() => give("all", "  ")).toThrow(/Say why/);
    expect(() => give(["delete_all"], "needs it")).toThrow(/no action "delete_all"/);
    expect(held.entries.get("t-docs")).toBeUndefined();
  });
});
