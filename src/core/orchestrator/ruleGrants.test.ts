import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { IntegrationRefusal } from "../integrations/serviceTypes";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { AskCapture } from "./askCapture";
import { endRuleGrant, giveClaimedRun } from "./ruleGrants";
import { Scheduler } from "./scheduler";
import { turnOriginOf } from "./turnOrigins";

function claimedRun(every = false) {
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
  const rule = scheduler.create(
    every ? { kind: "every", minutes: 15 } : { kind: "once", at: 61_000 },
    "Review the dependency report.",
    true,
    "Dependency review",
    undefined,
    { windowGiven: "c-work-notes" },
  );
  scheduler.tick(every ? 901_001 : 61_001);
  const [row] = inbox.allFor(FIRSTMATE_RECIPIENT);
  if (!row) throw new Error("The scheduled run did not reach the inbox");
  const origin = turnOriginOf(row, () => undefined);
  if (origin?.origin.kind !== "automation" || origin.origin.run === undefined)
    throw new Error("The run has no exact origin");
  const source = new AskCapture(tasks, undefined, () => [origin]).directRunSource();
  if (!source) throw new Error("The scheduled wake has no direct source");
  const taskId = "run-task";
  const file = () => {
    seedTask(tasks, { id: taskId, title: "Review the dependency report", status: "queued" });
    tasks.capture.saveOrigin(taskId, origin.origin);
    if (!tasks.directRunClaims.claim(taskId, source)) throw new Error("The run was not claimed");
  };
  return { db, tasks, inbox, store, scheduler, rule, source, taskId, file, origin: origin.origin };
}

describe("an Automation rule's connection for the one task its run starts", () => {
  it("gives that connection only when the run's reservation is held", () => {
    const { tasks, source, taskId, file } = claimedRun();
    const gave: string[] = [];
    tasks.atomic(
      () => {
        file();
        giveClaimedRun(
          tasks,
          {
            give: (input) => {
              gave.push(input.connection);
              tasks.delivery.setTaskReach(
                taskId,
                [
                  {
                    connection: input.connection,
                    name: "Work notes",
                    actions: { kind: "all" },
                    grant: "grant-1",
                    by: "rule",
                    why: "the rule",
                    at: 1_000,
                  },
                ],
                1_000,
              );
            },
          },
          taskId,
          source,
        );
      },
      () => {},
    );
    expect(gave).toEqual(["c-work-notes"]);
    expect(tasks.delivery.taskReach(taskId).map((entry) => entry.by)).toEqual(["rule"]);
    expect(tasks.ruleReachOwners.get(source.run)?.state).toBe("held");
  });

  it("rolls a refused give back and still starts the task", () => {
    const { tasks, source, taskId, file } = claimedRun();
    tasks.atomic(
      () => {
        file();
        giveClaimedRun(
          tasks,
          {
            give: () => {
              throw new IntegrationRefusal("past Use on");
            },
          },
          taskId,
          source,
        );
      },
      () => {},
    );
    expect(tasks.get(taskId)?.status).toBe("open");
    expect(tasks.delivery.taskReach(taskId)).toEqual([]);
    expect(tasks.ruleReachOwners.get(source.run)).toBeUndefined();
    expect(tasks.directRunClaims.get(source.run)?.taskId).toBe(taskId);
  });

  it("does not give a run whose reservation is blocked by an earlier task", () => {
    const first = claimedRun(true);
    first.tasks.atomic(
      () => {
        first.file();
        giveClaimedRun(first.tasks, { give: () => ({}) }, first.taskId, first.source);
      },
      () => {},
    );
    const secondId = "later-task";
    seedTask(first.tasks, { id: secondId, title: "Later", status: "queued" });
    first.inbox.markDelivered([first.source.inboxId]);
    first.scheduler.tick(1_801_001);
    const rows = first.inbox.allFor(FIRSTMATE_RECIPIENT);
    const pending = rows.find((row) => row.id !== first.source.inboxId);
    if (!pending) throw new Error("The later run did not reach the inbox");
    const origin = turnOriginOf(pending, () => undefined);
    if (origin?.origin.kind !== "automation") throw new Error("Missing later origin");
    const source = new AskCapture(first.tasks, undefined, () => [origin]).directRunSource();
    if (!source) throw new Error("Missing later source");
    first.tasks.capture.saveOrigin(secondId, origin.origin);
    expect(first.tasks.directRunClaims.claim(secondId, source)).toBe(true);
    const gave: string[] = [];
    giveClaimedRun(first.tasks, { give: () => gave.push("given") }, secondId, source);
    expect(gave).toEqual([]);
    expect(first.tasks.ruleReachOwners.get(source.run)?.state).toBe("blocked");
    expect(first.tasks.delivery.taskReach(secondId)).toEqual([]);
  });

  it("keeps a stored connection when a save omits it, and refuses one past Use on before writing", () => {
    const db = freshDatabase();
    const store = new ScheduleStore(db);
    const fits: string[] = [];
    const scheduler = new Scheduler({
      store,
      notify: () => {},
      broadcastEvent: () => {},
      now: () => 1_000,
      givenFits: (connection) => {
        fits.push(connection);
        return connection === "c-closed" ? { refusal: "past Use on" } : { connection };
      },
    });
    const rule = scheduler.create(
      { kind: "every", minutes: 15 },
      "Review dependency updates.",
      true,
      "Dependency review",
      "home-site",
      { windowGiven: "c-work-notes" },
    );
    const renamed = scheduler.update(rule.id, { name: "Renamed" });
    expect(renamed.given).toEqual({ connection: "c-work-notes" });
    expect(() => scheduler.update(rule.id, {}, { windowGiven: "c-closed" })).toThrow(/Use on/);
    expect(store.get(rule.id)?.given).toEqual({ connection: "c-work-notes" });
    expect(fits).toContain("c-closed");
  });

  it("withdraws the running task's entry in the rule's write and cleans asks only after that write commits", () => {
    const { db, tasks, rule, source, taskId, file } = claimedRun();
    const released: string[] = [];
    tasks.atomic(
      () => {
        file();
        giveClaimedRun(tasks, { give: () => ({}) }, taskId, source);
        tasks.delivery.setTaskReach(
          taskId,
          [
            {
              connection: "c-work-notes",
              name: "Work notes",
              actions: { kind: "all" },
              grant: "grant-1",
              by: "rule",
              why: "the rule",
              at: 1_000,
            },
          ],
          1_000,
        );
      },
      () => {},
    );
    const wired = new Scheduler({
      store: new ScheduleStore(db),
      notify: () => {},
      broadcastEvent: () => {},
      now: () => 1_000,
      onRuleGrant: (ruleId, connection, why, write) => {
        const w = taskReachService(
          {},
          { t: 1_000 },
          {
            reach: {
              entries: (id) => tasks.delivery.taskReach(id),
              holders: () =>
                tasks
                  .listLive()
                  .flatMap((row) => (row.delivery?.taskReach?.length ? [row.id] : [])),
              set: (id, entries) => tasks.delivery.setTaskReach(id, entries, 1_000),
              revoke: (id) => {
                released.push(id);
              },
              revokeAll: () => {},
              note: () => {},
              audit: () => {},
            },
            projectOf: () => null,
          },
        );
        endRuleGrant(tasks, w.service.reach, ruleId, connection, why, () => {
          write();
          expect(released).toEqual([]);
        });
      },
    });
    wired.update(rule.id, {}, { windowGiven: null });
    expect(new ScheduleStore(db).get(rule.id)?.given).toBeUndefined();
    expect(tasks.delivery.taskReach(taskId)).toEqual([]);
    expect(tasks.ruleReachOwners.get(source.run)?.state).toBe("ended");
    expect(released).toEqual([taskId]);
  });
});

describe("a rule may give only a marked connection inside Use on", () => {
  it("refuses one that is not marked or sits past Use on", () => {
    const w = taskReachService();
    const unmarked = w.service.reach.ruleMayGive("Work notes", "home-site");
    expect("refusal" in unmarked && unmarked.refusal).toMatch(/not limited/);
    w.service.configure("mcp-work-notes", { tasksGiven: true, useOn: ["home-site"] });
    const past = w.service.reach.ruleMayGive("Work notes", "other-site");
    expect("refusal" in past && past.refusal).toBe(
      "Work notes's Use on leaves out this automation's project. Nothing was saved: a rule cannot give a connection past its Use on.",
    );
    const none = w.service.reach.ruleMayGive("Work notes", undefined);
    expect("refusal" in none && none.refusal).toBe(
      "Work notes's Use on lists only some projects, and an automation with no project reaches only connections on All projects. Nothing was saved.",
    );
    const gone = w.service.reach.ruleMayGive("c-removed", "home-site");
    expect("refusal" in gone && gone.refusal).toBe(
      "This connection was removed or replaced. Nothing was saved.",
    );
    const ref = w.service.view().integrations.find((row) => row.name === "Work notes")?.ref;
    expect(w.service.reach.ruleMayGive("Work notes", "home-site")).toEqual({ connection: ref });
  });
});

function noted(tasks: TaskService, taskId: string): string {
  return tasks
    .timeline(taskId)
    .filter((event) => event.kind === "note")
    .map((event) => event.text)
    .join("\n");
}

describe("a refused or blocked rule give is said on the task", () => {
  it("notes an IntegrationRefusal and still starts the task, and does not swallow another error", () => {
    const { tasks, source, taskId, file } = claimedRun();
    tasks.atomic(
      () => {
        file();
        giveClaimedRun(
          tasks,
          {
            give: () => {
              throw new IntegrationRefusal("past Use on");
            },
          },
          taskId,
          source,
        );
      },
      () => {},
    );
    expect(tasks.get(taskId)?.status).toBe("open");
    expect(noted(tasks, taskId)).toContain("past Use on");
    expect(tasks.ruleReachOwners.get(source.run)).toBeUndefined();
    expect(() =>
      giveClaimedRun(
        tasks,
        {
          give: () => {
            throw new Error("disk");
          },
        },
        taskId,
        source,
      ),
    ).toThrow("disk");
  });

  it("notes why a later run starts without the connection an earlier task still holds", () => {
    const first = claimedRun(true);
    first.tasks.atomic(
      () => {
        first.file();
        giveClaimedRun(first.tasks, { give: () => ({}) }, first.taskId, first.source);
      },
      () => {},
    );
    const secondId = "later-task";
    seedTask(first.tasks, { id: secondId, title: "Later", status: "queued" });
    first.inbox.markDelivered([first.source.inboxId]);
    first.scheduler.tick(1_801_001);
    const pending = first.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .find((row) => row.id !== first.source.inboxId);
    if (!pending) throw new Error("The later run did not reach the inbox");
    const origin = turnOriginOf(pending, () => undefined);
    if (origin?.origin.kind !== "automation") throw new Error("Missing later origin");
    const source = new AskCapture(first.tasks, undefined, () => [origin]).directRunSource();
    if (!source) throw new Error("Missing later source");
    first.tasks.capture.saveOrigin(secondId, origin.origin);
    expect(first.tasks.directRunClaims.claim(secondId, source)).toBe(true);
    giveClaimedRun(first.tasks, { give: () => ({}) }, secondId, source);
    expect(noted(first.tasks, secondId)).toMatch(/earlier task/i);
  });
});

describe("a failed start releases the rule it held", () => {
  it("ends the reservation when the task is erased", () => {
    const { tasks, source, taskId, file } = claimedRun();
    tasks.atomic(
      () => {
        file();
        giveClaimedRun(tasks, { give: () => ({}) }, taskId, source);
      },
      () => {},
    );
    expect(tasks.ruleReachOwners.get(source.run)?.state).toBe("held");
    tasks.archive.discardFailedSpawn(taskId);
    expect(tasks.get(taskId)).toBeUndefined();
    expect(tasks.ruleReachOwners.holdsRule(source.ruleId)).toBe(false);
  });
});

describe("a rule's timeline reason is a fact", () => {
  it("saves the rule reason to be worded where it is shown", () => {
    const db = freshDatabase();
    const tasks = new TaskService({ db, strict: true, now: () => 1_000 });
    const inbox = new InboxStore(db, { now: () => 1_000 });
    const w = taskReachService(
      { "run-task": "home-site" },
      { t: 1_000 },
      {
        projectOf: () => "home-site",
        reach: {
          entries: (id) => tasks.delivery.taskReach(id),
          holders: () =>
            tasks.listLive().flatMap((row) => (row.delivery?.taskReach?.length ? [row.id] : [])),
          set: (id, entries) => tasks.delivery.setTaskReach(id, entries, 1_000),
          revoke: () => {},
          revokeAll: () => {},
          note: (id, line) => tasks.note(id, line, { news: false, feed: true, actor: "host" }),
          audit: () => {},
        },
      },
    );
    w.service.configure("mcp-work-notes", { tasksGiven: true, useOn: ["home-site"] });
    const ref = w.service.view().integrations.find((row) => row.name === "Work notes")?.ref;
    if (!ref) throw new Error("Work notes has no reference");
    const scheduler = new Scheduler({
      store: new ScheduleStore(db),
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
      "home-site",
      { windowGiven: ref },
    );
    scheduler.tick(61_001);
    const [row] = inbox.allFor(FIRSTMATE_RECIPIENT);
    if (!row) throw new Error("The scheduled run did not reach the inbox");
    const origin = turnOriginOf(row, () => undefined);
    if (origin?.origin.kind !== "automation") throw new Error("The run has no exact origin");
    const source = new AskCapture(tasks, undefined, () => [origin]).directRunSource();
    if (!source) throw new Error("The scheduled wake has no direct source");
    const taskId = "run-task";
    tasks.atomic(
      () => {
        seedTask(tasks, { id: taskId, title: "Review the dependency report", status: "queued" });
        tasks.capture.saveOrigin(taskId, origin.origin);
        if (!tasks.directRunClaims.claim(taskId, source))
          throw new Error("The run was not claimed");
        giveClaimedRun(tasks, w.service.reach, taskId, source);
      },
      () => {},
    );
    const gave = tasks.timeline(taskId).find((event) => {
      const said = event.data?.said;
      return (
        event.kind === "note" &&
        said !== undefined &&
        typeof said === "object" &&
        "m" in said &&
        said.m === "timelineReachGave"
      );
    });
    const why = (gave?.data?.said as { a?: { why?: { m?: string } } } | undefined)?.a?.why;
    expect(why).toEqual({ m: "timelineReachWhyRule" });
    expect(tasks.delivery.taskReach(taskId)[0]?.by).toBe("rule");
    expect(tasks.delivery.taskReach(taskId)[0]?.why).toBe(
      "the automation gives this to the one task its run starts",
    );
  });
});

describe("a rule stores the connection reference the check found", () => {
  it("saves the reference, not the name the window sent", () => {
    const w = taskReachService();
    w.service.configure("mcp-work-notes", { tasksGiven: true, useOn: ["home-site"] });
    const ref = w.service.view().integrations.find((row) => row.name === "Work notes")?.ref;
    if (!ref) throw new Error("Work notes has no reference");
    const scheduler = new Scheduler({
      store: new ScheduleStore(freshDatabase()),
      notify: () => {},
      broadcastEvent: () => {},
      now: () => 1_000,
      givenFits: (connection, projectId) => w.service.reach.ruleMayGive(connection, projectId),
    });
    const rule = scheduler.create(
      { kind: "every", minutes: 15 },
      "Review dependency updates.",
      true,
      "Dependency review",
      "home-site",
      { windowGiven: "Work notes" },
    );
    expect(rule.given?.connection).toBe(ref);
    expect(rule.given?.connection).not.toBe("Work notes");
  });
});
