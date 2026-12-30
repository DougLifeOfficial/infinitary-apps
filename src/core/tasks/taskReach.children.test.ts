import type { TaskReachEntry } from "@shared/taskReach";
import type { IntegrationAllowance, WriteAsk } from "@shared/writeAsk";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { seedProject } from "../workspace/seedProject";
import { seedTask } from "./seedTask";
import { TaskService } from "./taskService";

/**
 * A task starts with no connection given (the captain's INAF-6 plan, part 2:
 * "children, follow-ups, program parts and review children start empty"),
 * and a close ends what it held.
 */
const ENTRY: TaskReachEntry = {
  connection: "c-00000000-0000-0000-0000-000000000001",
  name: "Prisma",
  actions: { kind: "reads" },
  by: "firstmate",
  why: "Its brief reads the schema.",
  at: 1_000,
};

function setup() {
  const db = freshDatabase();
  seedProject(db, {
    id: "r1",
    name: "nimbus-api",
    path: "/fleet/nimbus-api",
    delivery: "direct-pr",
    addedAt: 1,
  });
  const tasks = new TaskService({
    db,
    repos: { get: (id) => (id === "r1" ? { delivery: "direct-pr" as const } : undefined) },
    now: () => 1_000,
    strict: true,
  });
  return { tasks };
}

describe("the connections given to a task on its record", () => {
  it("starts a part, a follow-up and a review child with none, though their parent holds one", () => {
    const { tasks } = setup();
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    tasks.delivery.setTaskReach("parent", [ENTRY], 1_000);
    seedTask(tasks, {
      id: "part",
      title: "A part",
      repoId: "r1",
      status: "queued",
      parentId: "parent",
    });
    seedTask(tasks, {
      id: "review",
      title: "Review",
      repoId: "r1",
      status: "queued",
      parentId: "parent",
      kind: "operation",
    });
    seedTask(tasks, {
      id: "followup",
      title: "A follow-up",
      repoId: "r1",
      status: "queued",
    });
    tasks.graph.insertLink("followup", "parent", "discovered-from", "crewmate", 1_000);
    expect(tasks.delivery.taskReach("parent")).toEqual([ENTRY]);
    for (const id of ["part", "review", "followup"])
      expect(tasks.delivery.taskReach(id), id).toEqual([]);
  });

  it("tells the close's hearer each entry it ended and why, once the close is written", () => {
    const { tasks } = setup();
    const heard: Array<[string, readonly TaskReachEntry[], string]> = [];
    tasks.onReachEnded((id, entries, reason) => {
      expect(tasks.get(id)?.status).toBe("dropped");
      heard.push([id, entries, reason]);
    });
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    seedTask(tasks, { id: "bare", title: "No connections", repoId: "r1", status: "running" });
    tasks.delivery.setTaskReach("parent", [ENTRY], 1_000);
    tasks.close("bare", { status: "dropped", reason: "cancelled", actor: "firstmate" });
    tasks.close("parent", { status: "dropped", reason: "cancelled", actor: "firstmate" });
    expect(heard).toEqual([["parent", [ENTRY], "cancelled"]]);
  });

  it("holds none once the task closes", () => {
    const { tasks } = setup();
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    tasks.delivery.setTaskReach("parent", [ENTRY], 1_000);
    tasks.close("parent", { status: "dropped", reason: "cancelled", actor: "firstmate" });
    expect(tasks.delivery.taskReach("parent")).toEqual([]);
    expect(tasks.get("parent")?.delivery?.taskReach).toBeUndefined();
  });

  // INAF-20 finding `revoked-asks-stay-ended`: what ended with the reach ends with it on the record.
  it("ends a waiting ask and a kept yes for an action no longer covered, and keeps the covered ones", () => {
    const { tasks } = setup();
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    const ask = (id: string, action: string, connection = ENTRY.connection): WriteAsk => ({
      id,
      kind: "integration",
      integration: "prisma",
      connection,
      place: "Prisma",
      action,
      input: "{}",
      at: 1_000,
    });
    const allowance = (action: string, connection = ENTRY.connection): IntegrationAllowance => ({
      connection,
      action,
      signature: "sig",
      scope: "any",
      words: "any",
      mark: "m",
      at: 1_000,
      card: "card-1",
    });
    for (const one of [
      ask("read", "read_schema"),
      ask("push", "push_schema"),
      ask("other", "x", "c-other"),
    ])
      tasks.delivery.keepWriteAsk("parent", one);
    for (const one of [
      allowance("read_schema"),
      allowance("push_schema"),
      allowance("x", "c-other"),
    ])
      tasks.delivery.allowIntegration("parent", one);
    tasks.delivery.revokeIntegrationYeses(
      "parent",
      ENTRY.connection,
      (action) => action === "read_schema",
    );
    const kept = tasks.get("parent")?.delivery;
    const waiting = (kept?.writeAsks ?? [])
      .filter((one) => one.sentAt === undefined)
      .map((one) => one.id);
    expect(waiting.sort()).toEqual(["other", "read"]);
    expect((kept?.integrationAllowances ?? []).map((one) => one.action).sort()).toEqual([
      "read_schema",
      "x",
    ]);
  });
});
