import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

describe("the chosen one-giver rule for a task's connection", () => {
  it("refuses a rule from replacing or removing the first mate's entry", () => {
    const { service, give } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "reads");
    const before = service.reach.view("t-docs");
    const [entry] = before;
    if (!entry) throw new Error("Missing first mate entry");
    const grant = service.reach.bound("t-docs", entry.connection, "read_note");
    expect(grant).toBeTruthy();
    expect(() =>
      service.reach.give({
        taskId: "t-docs",
        connection: "Work notes",
        actions: "all",
        by: "rule",
        why: "The rule needs the notes.",
      }),
    ).toThrow(/already given|already holds/i);
    expect(() => service.reach.withdraw("t-docs", "Work notes", "rule", "The rule ended.")).toThrow(
      /cannot take|cannot remove/i,
    );
    expect(service.reach.view("t-docs")).toEqual(before);
    expect(service.reach.bound("t-docs", entry.connection, "read_note")).toBe(grant);
    service.reach.withdraw("t-docs", "Work notes", "captain", "The work changed.");
    expect(service.reach.view("t-docs")).toEqual([]);
  });

  it("keeps a waiting call under the first mate's grant when a second giver is refused", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    await w.callAs("t-docs", "read_note", { title: "Dependency report" });
    const [ask] = w.asks.asks.keys();
    if (!ask) throw new Error("Missing waiting ask");
    expect(() =>
      w.service.reach.give({
        taskId: "t-docs",
        connection: "Work notes",
        actions: "all",
        by: "rule",
        why: "The rule needs the notes.",
      }),
    ).toThrow(/already given/i);
    expect(() =>
      w.service.reach.withdraw("t-docs", "Work notes", "rule", "The rule ended."),
    ).toThrow(/cannot remove/i);
    const result = await w.service.sendAsk("t-docs", ask, "once");
    expect(result.ok).toBe(true);
    expect(w.ran).toEqual(["read_note"]);
  });

  it("refuses the first mate from replacing or removing the rule's entry, while its giver can revise it", () => {
    const { service } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    const rule = (actions: "reads" | "all") =>
      service.reach.give({
        taskId: "t-docs",
        connection: "Work notes",
        actions,
        by: "rule",
        why: "The rule needs the notes.",
      });
    const first = rule("reads");
    expect(() =>
      service.reach.give({
        taskId: "t-docs",
        connection: "Work notes",
        actions: "all",
        by: "firstmate",
        why: "The brief needs the notes.",
      }),
    ).toThrow(/already given.*Automation rule/i);
    expect(() =>
      service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed."),
    ).toThrow(/cannot remove.*Automation rule/i);
    expect(service.reach.view("t-docs")).toMatchObject([{ by: "rule", actions: "reads" }]);
    expect(rule("all").grant).toBe(first.grant);
    service.reach.withdraw("t-docs", "Work notes", "rule", "The rule ended.");
    expect(service.reach.view("t-docs")).toEqual([]);
    rule("reads");
    service.reach.withdraw("t-docs", "Work notes", "captain", "The work changed.");
    expect(service.reach.view("t-docs")).toEqual([]);
  });
});
