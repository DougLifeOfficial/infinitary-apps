import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TaskReachEntry } from "@shared/taskReach";
import { TASK_REACH_MAX_ENTRIES } from "@shared/taskReach";
import type { IntegrationAllowance } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { taskReachService } from "../../../tests/helpers/taskReachService";

/**
 * A task's reach is a grant with its own identity: what a wait finds in place
 * of the grant it began under, however alike, is a different grant, and an
 * action is judged as it is now, never as it was when the call began (the
 * INAF-6 plan, part 2: "a waiting ask clicked after is refused").
 */
describe("a call or a click that waits while its grant changes under it", () => {
  it("refuses a click whose grant was taken back and given again while the place started", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    expect(kept).toBeDefined();
    w.during.prepare = () => {
      w.service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
      w.give("t-docs", "all");
    };
    const clicked = await w.service.sendAsk("t-docs", kept as string, "once");
    expect(clicked.ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("asks afresh for a yes that outlived its grant by another route, such as one another task's record carried over", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    expect((await w.service.sendAsk("t-docs", kept as string, "task")).ok).toBe(true);
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    expect(carried).toHaveLength(1);
    w.service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    w.give("t-docs", "all");
    // The same allowance comes back, as a retry's lineage reads it from an earlier task's record.
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    w.ran.length = 0;
    const answer = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(answer.text).toMatch(/asks the captain|Not run/);
  });

  it("refuses an action that turned from a read into a send while the place was asked its scope", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    w.during.scope = () => {
      w.actions.read = { ...w.actions.read, effect: "sends" };
    };
    const answer = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(w.asks.asks.size).toBe(0);
    expect(w.ran).toEqual([]);
  });

  it("refuses a read whose input no longer fits the action while the place was asked its scope, and keeps no card", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    w.during.scope = () => {
      w.actions.read = {
        ...w.actions.read,
        input: z.strictObject({ title: z.string(), page: z.number() }),
      };
    };
    const answer = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(w.asks.asks.size).toBe(0);
    expect(w.ran).toEqual([]);
  });

  it("sends nothing to the place when the task's reach ended after the service's last check and before the request left", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    w.during.send = () =>
      w.service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
    await w.service.sendAsk("t-docs", kept as string, "once");
    expect(w.ran).toEqual([]);
  });

  it("refuses by name, before the place starts, an action it cannot yet tell is a read", async () => {
    let prepared = 0;
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    w.during.prepare = () => {
      prepared += 1;
    };
    const answer = await w.callAs("t-docs", "delete_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(prepared).toBe(0);
  });
});

describe("a place's repeat question after a click", () => {
  it("keeps no new card once the grant the click began under was taken back while the place ran", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    w.during.run = () => {
      w.service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
      return {
        text: "",
        confirm: {
          message: "Open the note?",
          options: [{ value: "yes", label: "Yes" }],
          state: "s1",
        },
      };
    };
    const clicked = await w.service.sendAsk("t-docs", kept as string, "once");
    expect(clicked.outcome).toMatchObject({ kind: "refused" });
    expect(w.asks.asks.size).toBe(0);
  });
});

describe("a repeat question that finds the reach ended after work was sent", () => {
  it("names the work the place reported, and keeps no card, for a click and for a direct call", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    const reply = {
      text: "",
      confirm: {
        message: "Empty the trash too?",
        options: [{ value: "yes", label: "Yes" }],
        state: "s1",
        ran: "Moved the note to the trash.",
      },
    };
    w.service.setRule("mcp-work-notes", "read_note", true);
    w.during.run = () => {
      w.service.reach.withdraw("t-docs", "Work notes", "firstmate", "The brief changed.");
      return reply;
    };
    const direct = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(direct.text).toContain("Moved the note to the trash.");
    expect(w.asks.asks.size).toBe(0);
    // The follow-on question was never kept, so the audit holds what ran and no question asked.
    expect(w.audits.map((event) => event.outcome)).toEqual(["ran"]);

    w.give("t-docs", "all");
    w.service.setRule("mcp-work-notes", "read_note", false);
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    const clicked = await w.service.sendAsk("t-docs", kept as string, "once");
    expect(clicked.outcome).toMatchObject({ kind: "refused" });
    expect(JSON.stringify(clicked.outcome)).toContain("Moved the note to the trash.");
    expect(w.asks.asks.size).toBe(0);
    // The one "asked" is the ask the second call legitimately raised; the click that was refused its follow-on audits as ran.
    expect(w.audits.map((event) => event.outcome)).toEqual(["ran", "asked", "ran"]);
  });
});

describe("a wait that crosses a change in the mark, in the connection or in what a grant covers", () => {
  const clickKept = async (w: ReturnType<typeof taskReachService>) => {
    const [kept] = [...w.asks.asks.keys()];
    expect(kept).toBeDefined();
    return w.service.sendAsk("t-docs", kept as string, "once");
  };

  it("keeps no card for a read once the connection was paused while it was asked its scope", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    w.during.scope = () => {
      w.service.configure("mcp-work-notes", { paused: true });
    };
    const answer = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(answer.refused).toBe("refused");
    expect(w.asks.asks.size).toBe(0);
    expect(w.ran).toEqual([]);
  });

  it("keeps no card for a read that became unavailable while the place was asked its scope, direct or asked ahead", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "reads");
    w.during.scope = () => {
      w.actions.read = { ...w.actions.read, unavailable: "Needs the notes add-on." };
    };
    const direct = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(direct.refused).toBe("refused");
    const ahead = await w.service
      .forTask("t-docs")
      .ahead?.([
        { name: "Work notes", action: "read_note", input: { title: "A" }, reason: "Sam asked" },
      ]);
    expect(JSON.stringify(ahead)).not.toContain('"state":"asked"');
    expect(w.asks.asks.size).toBe(0);
  });

  it("refuses a click kept under the mark once the mark was removed while the place started", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => {
      w.service.configure("mcp-work-notes", { tasksGiven: false });
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("ends an ask kept before the mark when the connection is marked, so giving the task it asks nothing back", async () => {
    const w = taskReachService();
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.asks.asks.size).toBe(1);
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    expect(w.asks.asks.size).toBe(0);
    expect(w.ran).toEqual([]);
  });

  it("refuses a click kept before the mark once the connection was marked and unmarked while the place started", async () => {
    const w = taskReachService();
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.asks.asks.size).toBe(1);
    w.during.prepare = () => {
      w.service.configure("mcp-work-notes", { tasksGiven: true });
      w.service.configure("mcp-work-notes", { tasksGiven: false });
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("keeps an unmarked connection's waiting ask and allowance while it is never marked", async () => {
    const w = taskReachService();
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.service.configure("mcp-work-notes", { paused: false });
    expect(w.asks.asks.size).toBe(1);
    expect((await clickKept(w)).ok).toBe(true);
  });

  it("refuses a taken click whose action was turned off and on again under an all entry before it ran", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => {
      w.service.configure("mcp-work-notes", { actions: { read_note: false } });
      w.service.configure("mcp-work-notes", { actions: { read_note: true } });
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("refuses a taken click after a second off interval, though the action came back and was taken in between", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    w.service.configure("mcp-work-notes", { actions: { read_note: false } });
    w.service.configure("mcp-work-notes", { actions: { read_note: true } });
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => {
      w.service.configure("mcp-work-notes", { actions: { read_note: false } });
      w.service.configure("mcp-work-notes", { actions: { read_note: true } });
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("keeps a taken click for an action that was never off while another action was turned off and on", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => {
      w.service.configure("mcp-work-notes", { actions: { send_note: false } });
      w.service.configure("mcp-work-notes", { actions: { send_note: true } });
    };
    expect((await clickKept(w)).ok).toBe(true);
  });

  it("refuses a taken click whose action was lost in a narrowing and came back before it ran", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => {
      w.give("t-docs", ["send_note"]);
      w.give("t-docs", "all");
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(w.ran).toEqual([]);
  });

  it("keeps the unaffected action's taken click and allowance when another action is lost and comes back", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    w.during.prepare = () => {
      w.give("t-docs", ["read_note"]);
      w.give("t-docs", "all");
    };
    expect((await w.service.sendAsk("t-docs", kept as string, "task")).ok).toBe(true);
    w.during.prepare = undefined;
    w.give("t-docs", ["read_note"]);
    w.give("t-docs", "all");
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual(["read_note"]);
  });

  it("refuses a carried allowance once the mark was removed", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    w.service.configure("mcp-work-notes", { tasksGiven: false });
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("refuses an allowance taken before a mark came and went, after the home started again", async () => {
    const w = taskReachService();
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    expect(carried).toHaveLength(1);
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.service.configure("mcp-work-notes", { tasksGiven: false });
    w.restart();
    // The same allowance comes back, as a closed same-work ancestor's record carries it.
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("refuses an allowance for an action that left the connection and came back under an all entry", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    w.service.configure("mcp-work-notes", { paused: false });
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    w.hidden.add("read_note");
    w.service.configure("mcp-work-notes", { paused: false });
    w.hidden.delete("read_note");
    w.service.configure("mcp-work-notes", { paused: false });
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("refuses an allowance taken before the file went unreadable, after Use on is saved again with no mark", async () => {
    const w = taskReachService();
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    expect(carried).toHaveLength(1);
    writeFileSync(join(w.root, "use-on.json"), "{not json");
    w.service.configure("mcp-work-notes", { useOn: null, tasksGiven: false });
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("ends an entry kept from before the file went unreadable when Use on is saved again straight back to marked", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    expect(carried).toHaveLength(1);
    writeFileSync(join(w.root, "use-on.json"), "{not json");
    w.service.configure("mcp-work-notes", { useOn: null, tasksGiven: true });
    expect(w.held.host.entries("t-docs")).toEqual([]);
    w.ran.length = 0;
    expect((await w.callAs("t-docs", "read_note", { title: "A" })).refused).toBe("refused");
    w.give("t-docs", "all");
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("refuses an old entry and its carried allowance, and asks afresh, when the recovery save stopped before the task records were cleaned", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    expect(carried).toHaveLength(1);
    writeFileSync(join(w.root, "use-on.json"), "{not json");
    // The app stops between the one write of the file and the cleanup of the task records.
    const set = w.held.host.set;
    w.held.host.set = () => {
      throw new Error("stopped");
    };
    expect(() =>
      w.service.configure("mcp-work-notes", { useOn: null, tasksGiven: true }),
    ).toThrow();
    w.held.host.set = set;
    expect(w.held.host.entries("t-docs")).toHaveLength(1);
    w.restart();
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    w.ran.length = 0;
    const refused = await w.callAs("t-docs", "read_note", { title: "A" });
    expect(refused.refused).toBe("refused");
    expect(w.ran).toEqual([]);
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("refuses an allowance for an action lost and returned across a re-give of the same broad scope", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    w.service.configure("mcp-work-notes", { paused: false });
    await w.callAs("t-docs", "read_note", { title: "A" });
    const [kept] = [...w.asks.asks.keys()];
    await w.service.sendAsk("t-docs", kept as string, "task");
    const carried = (w.asks.store.allowances?.("t-docs") ?? []) as IntegrationAllowance[];
    w.give("t-docs", "all");
    w.hidden.add("read_note");
    w.service.configure("mcp-work-notes", { paused: false });
    w.give("t-docs", "all");
    w.hidden.delete("read_note");
    w.service.configure("mcp-work-notes", { paused: false });
    for (const one of carried) w.asks.store.allow?.("t-docs", one);
    w.ran.length = 0;
    await w.callAs("t-docs", "read_note", { title: "A" });
    expect(w.ran).toEqual([]);
    expect(w.asks.asks.size).toBe(1);
  });

  it("keeps a click for an action a narrowing left covered", async () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    w.during.prepare = () => w.give("t-docs", "reads");
    expect((await clickKept(w)).ok).toBe(true);
    expect(w.ran).toEqual(["read_note"]);
  });

  it("starts nothing for an ask kept before connections had references", async () => {
    let prepared = 0;
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    await w.callAs("t-docs", "read_note", { title: "A" });
    for (const ask of w.asks.asks.values()) delete (ask as { connection?: string }).connection;
    w.during.prepare = () => {
      prepared += 1;
    };
    expect((await clickKept(w)).ok).toBe(false);
    expect(prepared).toBe(0);
  });

  it("tracks an action named constructor as data: reading its grants never fails, and its return gets a new identity", () => {
    const w = taskReachService();
    w.actions.read.name = "constructor";
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    w.hidden.add("constructor");
    expect(() => w.service.configure("mcp-work-notes", { paused: false })).not.toThrow();
    const lost = w.held.entries.get("t-docs")?.[0]?.returned;
    expect(Object.hasOwn(lost ?? {}, "constructor")).toBe(true);
    expect(lost?.constructor).toMatch(/^lost:/);
    w.hidden.delete("constructor");
    w.service.configure("mcp-work-notes", { paused: false });
    const back = w.held.entries.get("t-docs")?.[0]?.returned?.constructor;
    expect(typeof back).toBe("string");
    expect(back).not.toMatch(/^lost:/);
    expect(back).not.toBe("");
  });

  it("replaces a recovered entry of the same connection at the entry limit, and still refuses a new connection there", () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true });
    w.give("t-docs", "all");
    const [old] = w.held.entries.get("t-docs") ?? [];
    const others = Array.from({ length: TASK_REACH_MAX_ENTRIES - 1 }, (_, index) => ({
      ...(old as TaskReachEntry),
      connection: `other-${index}`,
      name: `Other ${index}`,
    }));
    // The old entry's grant no longer matches the saved file, as after a recovery whose cleanup never ran.
    const stale = { ...(old as TaskReachEntry), grant: "recovered:old" };
    w.held.host.set("t-docs", [stale, ...others]);
    expect(w.held.entries.get("t-docs")).toHaveLength(TASK_REACH_MAX_ENTRIES);
    expect(() => w.give("t-docs", "all")).not.toThrow();
    const kept = w.held.entries.get("t-docs") ?? [];
    expect(kept).toHaveLength(TASK_REACH_MAX_ENTRIES);
    expect(kept.filter((entry) => entry.connection === old?.connection)).toHaveLength(1);
    w.held.host.set("t-docs", [
      ...others,
      { ...others[0], connection: "other-x" } as TaskReachEntry,
    ]);
    expect(() => w.give("t-docs", "all")).toThrow(/at most/);
  });
});
