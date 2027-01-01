import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/**
 * A task's reach is read fresh at every step, and a yes or a card kept under
 * a grant never outlives it, even when the grant comes back (docs/integrations.md,
 * "Only tasks given it").
 */
describe("a grant that ended and came back", () => {
  it("does not revive an ask kept before it ended, even in the same clock tick", async () => {
    const { service, give, callAs, ran, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    const [waiting] = [...asks.asks.keys()];
    expect(waiting).toBeDefined();
    service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    give("t-docs", "all");
    const clicked = await service.sendAsk("t-docs", waiting as string, "once");
    expect(clicked.ok).toBe(false);
    expect(ran).toEqual([]);
  });

  it("lets the restored grant ask afresh and run once the captain answers it", async () => {
    const { service, give, callAs, ran, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    const [fresh] = [...asks.asks.keys()];
    expect((await service.sendAsk("t-docs", fresh as string, "once")).ok).toBe(true);
    expect(ran).toEqual(["read_note"]);
  });

  it("keeps an ask for an action a narrower grant still covers, and ends the one it dropped", async () => {
    const { service, give, callAs, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    await callAs("t-docs", "send_note", { to: "dana@harbour.example", body: "Hi" });
    expect([...asks.asks.values()].map((ask) => ask.action).sort()).toEqual([
      "read_note",
      "send_note",
    ]);
    give("t-docs", "reads");
    expect([...asks.asks.values()].map((ask) => ask.action)).toEqual(["read_note"]);
  });

  it("keeps an ask when the grant only widens, since what it covered is still covered", async () => {
    const { service, give, callAs, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "reads");
    await callAs("t-docs", "read_note", { title: "A" });
    give("t-docs", "all");
    expect([...asks.asks.values()].map((ask) => ask.action)).toEqual(["read_note"]);
  });

  it("ends a waiting ask when the connection stops being limited to tasks given it", async () => {
    const { service, give, callAs, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    service.configure("mcp-work-notes", { tasksGiven: false });
    expect([...asks.asks.keys()]).toEqual([]);
  });

  it("does not revive a task's allowance made under the earlier grant", async () => {
    const { service, give, callAs, ran, asks } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    await callAs("t-docs", "read_note", { title: "A" });
    const [waiting] = [...asks.asks.keys()];
    await service.sendAsk("t-docs", waiting as string, "task");
    expect((await callAs("t-docs", "read_note", { title: "A" })).refused).toBeUndefined();
    ran.length = 0;
    service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    give("t-docs", "all");
    const again = await callAs("t-docs", "read_note", { title: "A" });
    expect(ran).toEqual([]);
    expect(again.text).not.toBe("Done.");
  });
});

describe("a grant taken back while the connection prepares", () => {
  it("runs nothing and raises no card", async () => {
    const { service, give, callAs, ran, asks, during } = taskReachService();
    service.setRule("mcp-work-notes", "read_note", true);
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    during.prepare = () =>
      service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    const answer = await callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(ran).toEqual([]);
    expect([...asks.asks.keys()]).toEqual([]);
  });
});

describe("the captain taking a connection back", () => {
  it("names the captain on the timeline and in the audit event", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    service.reach.withdraw(
      "t-docs",
      "Work notes",
      "captain",
      "The captain removed it on the task's page.",
    );
    expect(held.entries.get("t-docs")).toEqual([]);
    expect(held.notes.at(-1)).toMatch(/^The captain took Work notes back/);
    expect(held.audits.at(-1)).toMatchObject({ change: "withdrawn", by: "captain" });
  });
});

describe("the timeline's words about a connection given", () => {
  it("are catalog messages, so each reader sees them in their own language", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "reads");
    service.configure("mcp-work-notes", { tasksGiven: false });
    expect(held.lines[0]).toMatchObject({
      m: "timelineReachGave",
      a: { who: { m: "timelineReachWhoFirstmate" }, actions: { m: "timelineReachReads" } },
    });
    expect(held.lines.at(-1)).toMatchObject({
      m: "timelineReachEnded",
      a: { name: "Work notes", why: { m: "timelineReachWhyUnmarked" } },
    });
  });
});

describe("a task closing with a connection given", () => {
  it("leaves one timeline line and one audit event for each entry the close ended", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "reads");
    const entries = held.entries.get("t-docs") ?? [];
    service.reach.closed("t-docs", entries);
    expect(held.notes.at(-1)).toBe("Work notes was taken back from this task: the task closed.");
    expect(held.audits.at(-1)).toMatchObject({
      change: "ended",
      by: "host",
      connection: "Work notes",
      actions: "reads",
    });
  });
});

describe("a grant taken back during a wait", () => {
  it("keeps no ask-ahead row when the task loses its reach while the place names the scope", async () => {
    const { service, give, asks, during } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    during.scope = () =>
      service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    const answer = await service
      .forTask("t-docs")
      .ahead?.([
        { name: "Work notes", action: "read_note", input: { title: "A" }, reason: "It reads." },
      ]);
    expect(answer?.text).not.toContain("asking");
    expect([...asks.asks.keys()]).toEqual([]);
  });

  it("refuses an action the task was not given by name, before the connection starts and even when the cache does not list it", async () => {
    const { service, give, callAs, ran, during } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note"]);
    let prepared = 0;
    during.prepare = () => {
      prepared += 1;
    };
    const answer = await callAs("t-docs", "delete_note", { title: "A" });
    expect(answer.text).toContain("given Work notes for read_note only, not delete_note");
    expect(prepared).toBe(0);
    expect(ran).toEqual([]);
  });
});

describe("what a grant may name", () => {
  it("takes nothing back without a reason for the timeline", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", "all");
    expect(() => service.reach.withdraw("t-docs", "Work notes", "firstmate", "  ")).toThrow(/why/);
    expect(held.entries.get("t-docs")).toHaveLength(1);
  });

  it("refuses a named action that is Off", () => {
    const { service, give } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    service.configure("mcp-work-notes", { actions: { send_note: false } });
    expect(() => give("t-docs", ["send_note"])).toThrow(/Off/);
  });

  it("calls a repeated grant given and a smaller one narrowed", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note", "send_note"]);
    give("t-docs", ["read_note", "send_note"]);
    expect(held.audits.at(-1)).toMatchObject({ change: "given" });
    give("t-docs", ["read_note"]);
    expect(held.audits.at(-1)).toMatchObject({ change: "narrowed" });
  });

  it("calls a grant narrowed by what it covers, however it is named", () => {
    const { service, give, held } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-docs", ["read_note", "send_note"]);
    give("t-docs", "reads");
    expect(held.audits.at(-1)).toMatchObject({ change: "narrowed", actions: "reads" });
    // The one read it names covers what reads covers today, but not a read added later: that is narrower.
    give("t-docs", ["read_note"]);
    expect(held.audits.at(-1)).toMatchObject({ change: "narrowed", actions: "read_note" });
  });

  it("calls an all grant made a named list narrowed when an unavailable action leaves today's reach alike", () => {
    const { service, give, held, actions } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    actions.send = { ...actions.send, unavailable: "Needs the notes add-on." };
    give("t-docs", "all");
    give("t-docs", ["read_note"]);
    expect(held.audits.at(-1)).toMatchObject({ change: "narrowed" });
  });
});

describe("a reader's discovery", () => {
  it("names a reader only the actions its task was given, in list, show and help", async () => {
    const { service, give } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    give("t-read", "reads");
    const reach = service.forReader("t-read");
    const listed = (await reach.list()) as { actions: { name: string }[] }[];
    expect(listed[0]?.actions.map((action) => action.name)).toEqual(["read_note"]);
    const shown = (await reach.show("Work notes")) as { actions: { name: string }[] };
    expect(shown.actions.map((action) => action.name)).toEqual(["read_note"]);
    const help = await service.forTask("t-read").call("Work notes", "nope", {}, undefined, "x");
    expect(help.text).toContain("Its actions: read_note.");
    expect(help.text).not.toContain("send_note");
  });
});

describe("the first mate's roster line", () => {
  it("marks each connection that serves only tasks given it, so it knows which want a giving", () => {
    const { service } = taskReachService();
    expect(service.rosterLine()).not.toContain("only tasks given it");
    service.configure("mcp-work-notes", { tasksGiven: true });
    expect(service.rosterLine()).toContain("Work notes (only tasks given it)");
  });
});

/** The picker's one Save carries both choices and recovers an unread limit without widening it. */
describe("the picker's one save", () => {
  const row = (service: ReturnType<typeof taskReachService>["service"]) =>
    service.view().integrations.find((entry) => entry.id === "mcp-work-notes");

  it("offers the limit on a home that can keep it, whether or not it is on", () => {
    const { service } = taskReachService();
    expect(row(service)?.takesTasksGiven).toBe(true);
    expect(row(service)?.tasksGiven).toBeUndefined();
  });

  it("recovers an unread limit with one write of the picker's choices", () => {
    const { root, service } = taskReachService();
    service.configure("mcp-work-notes", { tasksGiven: true });
    writeFileSync(join(root, "use-on.json"), "{ not json");
    service.configure("mcp-work-notes", { useOn: null });
    expect(row(service)?.tasksGiven).toBe("unread");
    service.configure("mcp-work-notes", { useOn: null, tasksGiven: true });
    expect(row(service)?.tasksGiven).toBe(true);
  });
});
