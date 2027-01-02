import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { registerViewFunctions } from "@core/storage/views";
import type { IntegrationAsk } from "@shared/writeAsk";
import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";

/**
 * An ask kept on the task record before the mark was saved again is still on disk after a
 * restart, and its click is refused there. The record is a real SQLite database reopened from its saved bytes,
 * the asks are the task record's own, and the interruption is the cleanup write failing after the file was saved.
 */
function open(image: Buffer | undefined, root?: string, stopCleanup = { on: false }) {
  const db = image ? new Database(image) : freshDatabase();
  registerViewFunctions(db);
  if (!image)
    seedProject(db, {
      id: "r1",
      name: "nimbus-api",
      path: "/fleet/nimbus-api",
      delivery: "direct-pr",
      addedAt: 1,
    });
  const tasks = new TaskService({
    db,
    repos: { get: () => ({ delivery: "direct-pr" as const }) },
    now: () => 1_000,
    strict: true,
  });
  if (!image) seedTask(tasks, { id: "t-docs", title: "Docs", repoId: "r1", status: "running" });
  const kept: IntegrationAsk[] = [];
  const w = taskReachService({}, undefined, {
    projectOf: (id) => tasks.get(id)?.projectId ?? null,
    ...(root ? { root } : {}),
    reach: {
      entries: (id) => tasks.delivery.taskReach(id),
      holders: () =>
        tasks.listLive().flatMap((row) => (row.delivery?.taskReach?.length ? [row.id] : [])),
      set: (id, entries) => {
        if (stopCleanup.on) throw new Error("the app stopped");
        tasks.delivery.setTaskReach(id, entries, 1_000);
      },
      revoke: (id, connection, keep) => tasks.delivery.revokeIntegrationYeses(id, connection, keep),
      revokeAll: () => {},
      note: () => {},
      audit: () => {},
    },
    asks: {
      keep: (taskId, ask, replaces) => {
        kept.push(ask);
        tasks.delivery.keepWriteAsk(taskId, ask, replaces);
      },
      take: (taskId, askId) => tasks.delivery.takeWriteAsk(taskId, askId, askId),
      record: (taskId, askId, outcome) =>
        tasks.delivery.recordWriteAskOutcome(taskId, askId, outcome),
      allow: (taskId, allowance) => tasks.delivery.allowIntegration(taskId, allowance),
      allowances: (taskId) => tasks.delivery.integrationAllowances(taskId),
    },
  });
  return { db, tasks, w, kept };
}

describe("a rule grant's waiting click after the entry is gone and the home starts again", () => {
  it("is refused from the saved record, with the ask still waiting", async () => {
    const first = open(undefined);
    first.w.service.configure("mcp-work-notes", { tasksGiven: true });
    first.w.service.reach.give({
      taskId: "t-docs",
      connection: "Work notes",
      actions: "all",
      by: "rule",
      why: "the automation gives this to the one task its run starts",
    });
    await first.w.callAs("t-docs", "read_note", { title: "A" });
    const askId = first.kept[0]?.id as string;
    const ref = first.tasks.delivery.taskReach("t-docs")[0]?.connection;
    if (!ref) throw new Error("The rule grant was not saved");
    expect(first.w.service.reach.dropEntry("t-docs", ref, "rule")).toBeDefined();
    expect(first.tasks.delivery.taskReach("t-docs")).toEqual([]);
    expect(first.tasks.get("t-docs")?.delivery?.writeAsks?.map((ask) => ask.id)).toEqual([askId]);

    const file = join(scratchDir("infinitary-reach-restart-"), "rule-grant.sqlite");
    writeFileSync(file, first.db.serialize());
    first.db.close();
    const second = open(new Database(file).serialize(), first.w.root);
    const clicked = await second.w.service.sendAsk("t-docs", askId, "once");
    expect(clicked.ok).toBe(false);
    expect(second.w.ran).toEqual([]);
  });
});

describe("an ask kept before a recovered mark, clicked after the home started again", () => {
  it("is refused from the saved record, and a fresh give asks again", async () => {
    const stop = { on: false };
    const first = open(undefined, undefined, stop);
    first.w.service.configure("mcp-work-notes", { tasksGiven: true });
    first.w.give("t-docs", "all");
    await first.w.callAs("t-docs", "read_note", { title: "A" });
    expect(first.kept).toHaveLength(1);
    const askId = first.kept[0]?.id as string;
    await first.w.callAs("t-docs", "read_note", { title: "B" });
    expect(first.kept).toHaveLength(2);
    const secondId = first.kept[1]?.id as string;

    writeFileSync(join(first.w.root, "use-on.json"), "{not json");
    stop.on = true;
    expect(() =>
      first.w.service.configure("mcp-work-notes", { useOn: null, tasksGiven: true }),
    ).toThrow();
    stop.on = false;
    expect(first.tasks.delivery.taskReach("t-docs")).toHaveLength(1);

    const file = join(scratchDir("infinitary-reach-restart-"), "tasks.sqlite");
    writeFileSync(file, first.db.serialize());
    first.db.close();
    const second = open(new Database(file).serialize(), first.w.root);
    expect(
      second.tasks
        .get("t-docs")
        ?.delivery?.writeAsks?.map((ask) => ask.id)
        .sort(),
    ).toEqual([askId, secondId].sort());

    const clicked = await second.w.service.sendAsk("t-docs", askId, "once");
    expect(clicked.ok).toBe(false);
    expect(second.w.ran).toEqual([]);

    second.w.give("t-docs", "all");
    // Its own click, never taken before: only an identity the new grant lacks can refuse it.
    const again = await second.w.service.sendAsk("t-docs", secondId, "once");
    expect(again.ok).toBe(false);
    expect(second.w.ran).toEqual([]);
    await second.w.callAs("t-docs", "read_note", { title: "A" });
    expect(second.kept).toHaveLength(1);
    expect(second.w.ran).toEqual([]);
  });
});
