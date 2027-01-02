import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { ScheduleStore } from "../storage/scheduleStore";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { AskCapture } from "./askCapture";
import { giveClaimedRun } from "./ruleGrants";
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
                    why: input.why,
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
    expect(tasks.capture.savedOrigin(taskId)?.kind).toBe("automation");
    expect(tasks.get(taskId)?.parentId ?? null).toBeNull();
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
              throw new Error("past Use on");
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
        return connection === "c-closed" ? "past Use on" : undefined;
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
      onRuleGrant: (ruleId, connection, _why, write) => {
        const releasedLater: { taskId: string }[] = [];
        tasks.atomic(
          () => {
            write();
            expect(tasks.ruleReachOwners.get(source.run)?.state).toBe("held");
            for (const owner of tasks.ruleReachOwners.heldFor(ruleId)) {
              if (owner.connection !== connection) continue;
              tasks.delivery.setTaskReach(owner.taskId, [], 1_000);
              releasedLater.push(owner);
            }
            expect(released).toEqual([]);
          },
          () => {
            released.push(...releasedLater.map((owner) => owner.taskId));
          },
        );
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
    expect(w.service.reach.ruleMayGive("Work notes", "home-site")).toMatch(/not limited/);
    w.service.configure("mcp-work-notes", { tasksGiven: true, useOn: ["home-site"] });
    expect(w.service.reach.ruleMayGive("Work notes", "other-site")).toMatch(/Nothing was saved/);
    expect(w.service.reach.ruleMayGive("Work notes", "home-site")).toBeUndefined();
  });
});
