import { describe, expect, it, vi } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { fakeClockEachTest, setup, tick, toolsOf } from "../../../tests/helpers/firstmateHarness";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { AskCapture } from "./askCapture";
import { Scheduler } from "./scheduler";
import { turnOriginOf } from "./turnOrigins";

fakeClockEachTest();

function fixture() {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true, now: () => 1_000 });
  const inbox = new InboxStore(db, { now: () => 1_000 });
  const store = new ScheduleStore(db);
  const scheduler = new Scheduler({
    store,
    inbox,
    now: () => 1_000,
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    broadcastEvent: () => {},
    holdsRule: (ruleId) => tasks.ruleReachOwners.holdsRule(ruleId),
  });
  scheduler.create(
    { kind: "once", at: 61_000 },
    "Review the dependency report.",
    true,
    "Dependency review",
  );
  scheduler.tick(61_001);
  const [row] = inbox.allFor(FIRSTMATE_RECIPIENT);
  if (!row) throw new Error("The scheduled run did not reach the inbox");
  const origin = turnOriginOf(row, () => undefined);
  if (origin?.origin.kind !== "automation" || origin.origin.run === undefined)
    throw new Error("The run has no exact origin");
  const capture = new AskCapture(tasks, undefined, () => [origin]);
  const source = capture.directRunSource();
  if (!source) throw new Error("The scheduled wake has no direct source");
  return { db, tasks, store, scheduler, source, origin: origin.origin, row };
}

function file(
  tasks: TaskService,
  id: string,
  origin: ReturnType<typeof fixture>["origin"],
  parentId?: string,
) {
  seedTask(tasks, {
    id,
    title: "Review the dependency report",
    status: "queued",
    ...(parentId ? { parentId } : {}),
  });
  tasks.capture.saveOrigin(id, origin);
}

function ownershipFixture() {
  const db = freshDatabase();
  const tasks = new TaskService({ db, strict: true, now: () => 1_000 });
  const inbox = new InboxStore(db, { now: () => 1_000 });
  const store = new ScheduleStore(db);
  const scheduler = new Scheduler({
    store,
    inbox,
    now: () => 1_000,
    notify: (wake, origin) => inbox.enqueue(FIRSTMATE_RECIPIENT, wake, undefined, origin),
    broadcastEvent: () => {},
  });
  const rule = scheduler.create(
    { kind: "every", minutes: 15 },
    "Review dependency updates.",
    true,
    "Dependency review",
  );
  const rows = [901_001, 1_801_001, 2_701_001].map((at) => {
    scheduler.tick(at);
    const [row] = inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("Expected a scheduled run delivery");
    inbox.markDelivered([row.id]);
    return row;
  });
  const runs = rows.map((row, index) => {
    const origin = turnOriginOf(row, () => undefined);
    if (origin?.origin.kind !== "automation" || origin.origin.run === undefined)
      throw new Error("Missing exact run origin");
    const source = new AskCapture(tasks, undefined, () => [origin]).directRunSource();
    if (!source) throw new Error("Missing direct scheduled source");
    const taskId = `run-${index + 1}`;
    file(tasks, taskId, origin.origin);
    if (!tasks.directRunClaims.claim(taskId, source))
      throw new Error("Could not file direct run claim");
    return { run: source.run, taskId };
  });
  return { db, tasks, store, rule, runs };
}

describe("the approved rule-reach plan's durable direct-run claim", () => {
  it("records the real first mate spawn from the scheduled wake in the task creation transaction", async () => {
    const { agent, session, specs, tasks, db } = setup();
    const scheduler = new Scheduler({
      store: new ScheduleStore(db),
      inbox: new InboxStore(db),
      notify: (wake, origin) => agent.notifyOp(wake, origin),
      broadcastEvent: () => {},
    });
    const at = Date.now() + 60_000;
    scheduler.create(
      { kind: "once", at },
      "Review the dependency report.",
      true,
      "Dependency review",
    );
    scheduler.tick(at + 1);
    await tick();
    await toolsOf(specs).get("spawn_crewmate")?.execute("start", {
      title: "Review the dependency report",
      goal: "The dependency report is reviewed.",
      user_words: "Review the dependency report.",
    });
    const task = tasks.list().find((item) => item.title === "Review the dependency report");
    expect(task).toBeDefined();
    const origin = task && tasks.capture.savedOrigin(task.id);
    expect(origin?.kind).toBe("automation");
    if (!task || origin?.kind !== "automation" || origin.run === undefined)
      throw new Error("Missing run task");
    expect(tasks.directRunClaims.get(origin.run)?.taskId).toBe(task.id);
    expect(tasks.delivery.taskReach(task.id)).toEqual([]);
    session.emitTurnEnd("Started the review.");
    session.resolveNextPrompt();
    await tick();
  });
  it("records a directly spawned task that waits behind a start time", async () => {
    const { agent, session, specs, tasks, db } = setup();
    const scheduler = new Scheduler({
      store: new ScheduleStore(db),
      inbox: new InboxStore(db),
      notify: (wake, origin) => agent.notifyOp(wake, origin),
      broadcastEvent: () => {},
    });
    const at = Date.now() + 60_000;
    scheduler.create(
      { kind: "once", at },
      "Review the dependency report.",
      true,
      "Dependency review",
    );
    scheduler.tick(at + 1);
    await tick();
    await toolsOf(specs)
      .get("spawn_crewmate")
      ?.execute("queue", {
        title: "Review the dependency report",
        goal: "The dependency report is reviewed.",
        user_words: "Review the dependency report.",
        start_after: { at_time: new Date(at + 86_400_000).toISOString() },
      });
    const task = tasks.list().find((item) => item.title === "Review the dependency report");
    const origin = task && tasks.capture.savedOrigin(task.id);
    if (!task || origin?.kind !== "automation" || origin.run === undefined)
      throw new Error("Missing queued run task");
    expect(tasks.directRunClaims.get(origin.run)?.taskId).toBe(task.id);
    session.emitTurnEnd("Queued the review.");
    session.resolveNextPrompt();
    await tick();
  });

  it("rolls back the spawn when recording its claim fails", async () => {
    const { agent, session, specs, tasks, db } = setup();
    const store = new ScheduleStore(db);
    const scheduler = new Scheduler({
      store,
      inbox: new InboxStore(db),
      notify: (wake, origin) => agent.notifyOp(wake, origin),
      broadcastEvent: () => {},
    });
    const at = Date.now() + 60_000;
    const rule = scheduler.create(
      { kind: "once", at },
      "Review the dependency report.",
      true,
      "Dependency review",
    );
    scheduler.tick(at + 1);
    await tick();
    const [run] = store.runs(rule.id);
    if (!run) throw new Error("Missing scheduled run");
    let attempted = "";
    const claim = vi.spyOn(tasks.directRunClaims, "claim").mockImplementation((id) => {
      attempted = id;
      throw new Error("Claim storage failed");
    });
    await expect(
      toolsOf(specs).get("spawn_crewmate")?.execute("start", {
        title: "Review the dependency report",
        goal: "The dependency report is reviewed.",
        user_words: "Review the dependency report.",
      }),
    ).rejects.toThrow("Claim storage failed");
    claim.mockRestore();
    expect(attempted).not.toBe("");
    expect(tasks.get(attempted)).toBeUndefined();
    expect(tasks.capture.savedOrigin(attempted)).toBeUndefined();
    expect(tasks.directRunClaims.get(run.id)).toBeUndefined();
    expect(
      tasks.list().find((item) => item.title === "Review the dependency report"),
    ).toBeUndefined();
    session.emitTurnEnd("The review could not start.");
    session.resolveNextPrompt();
    await tick();
  });

  it("keeps one task for an exact run, including after a second candidate and another owner reads it", () => {
    const { db, tasks, source, origin } = fixture();
    tasks.atomic(
      () => {
        file(tasks, "run-task", origin);
        expect(tasks.directRunClaims.claim("run-task", source)).toBe(true);
      },
      () => {},
    );
    expect(tasks.directRunClaims.claim("run-task", source)).toBe(true);
    file(tasks, "second-task", origin);
    expect(tasks.directRunClaims.claim("second-task", source)).toBe(false);
    expect(
      new TaskService({ db, strict: true, now: () => 2_000 }).directRunClaims.get(source.run),
    ).toEqual({ ...source, taskId: "run-task" });
    expect(tasks.delivery.taskReach("run-task")).toEqual([]);
    new ScheduleStore(db).delete(source.ruleId);
    expect(tasks.directRunClaims.get(source.run)).toEqual({ ...source, taskId: "run-task" });
    expect(tasks.directRunClaims.claim("run-task", source)).toBe(true);
    expect(tasks.directRunClaims.claim("second-task", source)).toBe(false);
  });

  it("rolls back task, origin and claim together, and lets a retry claim the run", () => {
    const { tasks, source, origin } = fixture();
    expect(() =>
      tasks.atomic(
        () => {
          file(tasks, "rolled-back", origin);
          expect(tasks.directRunClaims.claim("rolled-back", source)).toBe(true);
          throw new Error("The task creation failed");
        },
        () => {},
      ),
    ).toThrow("The task creation failed");
    expect(tasks.get("rolled-back")).toBeUndefined();
    expect(tasks.directRunClaims.get(source.run)).toBeUndefined();
    tasks.atomic(
      () => {
        file(tasks, "retry", origin);
        expect(tasks.directRunClaims.claim("retry", source)).toBe(true);
      },
      () => {},
    );
    expect(tasks.directRunClaims.get(source.run)).toEqual({ ...source, taskId: "retry" });
  });

  it("does not claim a child or a follow-up, even if its run provenance matches", () => {
    const { tasks, source, origin } = fixture();
    file(tasks, "parent", origin);
    file(tasks, "child", origin, "parent");
    file(tasks, "followup", origin);
    tasks.graph.insertLink("followup", "parent", "discovered-from", "crewmate", 1_000);
    expect(tasks.directRunClaims.claim("child", source)).toBe(false);
    expect(tasks.directRunClaims.claim("followup", source)).toBe(false);
    expect(tasks.directRunClaims.get(source.run)).toBeUndefined();
    expect(tasks.directRunClaims.claim("parent", source)).toBe(true);
  });

  it("does not treat a report or a run-leading notice as the direct scheduled wake", () => {
    const { tasks, origin, row } = fixture();
    const report = {
      ...row,
      origin: "crewmate-report" as const,
      facts: {
        kind: "report" as const,
        task: { id: "parent", title: "Review" },
        crewmate: "crewmate",
        excerpt: "Done",
        filed: [],
        cards: [],
      },
    };
    const inherited = turnOriginOf(
      report,
      () => undefined,
      () => origin,
    );
    expect(inherited).toBeDefined();
    const capture = new AskCapture(tasks, undefined, () => (inherited ? [inherited] : []));
    expect(capture.directRunSource()).toBeUndefined();
    const notice = {
      ...row,
      origin: "agent" as const,
      ref: "parent",
      facts: {
        kind: "requested-response" as const,
        requestId: "r",
        responseId: "a",
        taskId: "parent",
        contributorTask: "parent",
        status: "answered" as const,
        question: "Result?",
        excerpt: "Done",
      },
    };
    const carried = turnOriginOf(
      notice,
      () => undefined,
      () => origin,
    );
    const fromNotice = new AskCapture(tasks, undefined, () => (carried ? [carried] : []));
    expect(fromNotice.directRunSource()).toBeUndefined();
  });
});

describe("the approved rule-reach plan's ownership records", () => {
  it("ends a reservation only when its task loses the rule-given connection", () => {
    const { tasks, runs } = ownershipFixture();
    const [first, second] = runs;
    if (!first || !second) throw new Error("Missing scheduled runs");
    const owner = tasks.ruleReachOwners.reserve(first.run, first.taskId, "c-work-notes");
    expect(owner?.state).toBe("held");
    const entry = {
      connection: "c-work-notes",
      name: "Work notes",
      actions: { kind: "reads" as const },
      grant: "grant-1",
      by: "rule" as const,
      why: "The rule needs it.",
      at: 1_000,
    };
    tasks.delivery.setTaskReach(first.taskId, [entry], 1_000);
    tasks.delivery.setTaskReach(first.taskId, [{ ...entry, why: "Revised." }], 1_001);
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("held");
    expect(() =>
      tasks.atomic(
        () => {
          tasks.delivery.setTaskReach(first.taskId, [], 1_002);
          throw new Error("Roll back the removal");
        },
        () => {},
      ),
    ).toThrow("Roll back the removal");
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("held");
    expect(tasks.delivery.taskReach(first.taskId)).toHaveLength(1);
    tasks.delivery.setTaskReach(first.taskId, [], 1_003);
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("ended");
    expect(tasks.ruleReachOwners.reserve(second.run, second.taskId, "c-work-notes")?.state).toBe(
      "held",
    );
  });

  it("ends only the matching rule reservation", () => {
    const { tasks, runs } = ownershipFixture();
    const [first, second] = runs;
    if (!first || !second) throw new Error("Missing scheduled runs");
    const owner = tasks.ruleReachOwners.reserve(first.run, first.taskId, "c-work-notes");
    expect(owner?.state).toBe("held");
    if (!owner) throw new Error("Missing rule reservation");
    for (const stale of [
      { ...owner, ruleId: "other-rule" },
      { ...owner, taskId: second.taskId },
      { ...owner, connection: "c-other" },
      { ...owner, run: second.run },
    ])
      expect(tasks.ruleReachOwners.end(stale)).toBe(false);
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("held");
    expect(tasks.ruleReachOwners.end(owner)).toBe(true);
    const next = tasks.ruleReachOwners.reserve(second.run, second.taskId, "c-work-notes");
    expect(next?.state).toBe("held");
    expect(tasks.ruleReachOwners.end(owner)).toBe(false);
    expect(tasks.ruleReachOwners.get(second.run)?.state).toBe("held");
  });

  it("consumes a blocked run even after the earlier holder closes", () => {
    const { tasks, runs } = ownershipFixture();
    const [first, second, third] = runs;
    if (!first || !second || !third) throw new Error("Missing scheduled runs");
    const held = tasks.ruleReachOwners.reserve(first.run, first.taskId, "c-work-notes");
    const blocked = tasks.ruleReachOwners.reserve(second.run, second.taskId, "c-work-notes");
    expect(held?.state).toBe("held");
    expect(blocked?.state).toBe("blocked");
    tasks.close(first.taskId, { status: "dropped", reason: "cancelled", actor: "firstmate" });
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("ended");
    expect(tasks.ruleReachOwners.reserve(second.run, second.taskId, "c-work-notes")).toEqual(
      blocked,
    );
    expect(tasks.ruleReachOwners.reserve(third.run, third.taskId, "c-work-notes")?.state).toBe(
      "held",
    );
    expect(tasks.ruleReachOwners.get(first.run)?.state).toBe("ended");
    expect(tasks.ruleReachOwners.reserve(second.run, third.taskId, "c-work-notes")).toBeUndefined();
  });

  it("keeps a completed one-time rule until its holding task closes", () => {
    const { tasks, store, scheduler, source, origin } = fixture();
    file(tasks, "run-task", origin);
    expect(tasks.directRunClaims.claim("run-task", source)).toBe(true);
    expect(tasks.ruleReachOwners.reserve(source.run, "run-task", "c-work-notes")?.state).toBe(
      "held",
    );
    store.settle(source.run, { delivery: "handled", at: 62_000, tasks: ["run-task"], cards: [] });
    scheduler.tick(62_001);
    expect(store.get(source.ruleId)?.state).toBe("completed");
    expect(store.runs(source.ruleId)).toHaveLength(1);
    tasks.close("run-task", { status: "dropped", reason: "cancelled", actor: "firstmate" });
    scheduler.tick(63_001);
    expect(store.get(source.ruleId)).toBeUndefined();
    expect(store.runs(source.ruleId)).toEqual([]);
  });
});
