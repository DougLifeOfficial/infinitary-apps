import { englishOf, type Said } from "@shared/i18n/said";
import { describe, expect, it } from "vitest";
import { freshDatabase } from "../../../tests/helpers/database";
import { taskReachService } from "../../../tests/helpers/taskReachService";
import { seedTask } from "../tasks/seedTask";
import { TaskService } from "../tasks/taskService";
import { seedProject } from "../workspace/seedProject";

/**
 * The captain's INAF-6 plan, part 2: "children, follow-ups, program parts and
 * review children start empty", and a connection marked "Only tasks given it"
 * never reaches a task of a project Use on leaves out. Every row here is filed
 * through the path the app files it by, over a real task record, and then
 * calls the connection through the real door.
 */
const NOT_GIVEN = /given to tasks one at a time/;
const REVIEW = { kind: "review", kind_source: "host:review" } as never;

function world() {
  const db = freshDatabase();
  for (const [id, name] of [
    ["r1", "nimbus-api"],
    ["r2", "harbour-web"],
  ] as const)
    seedProject(db, { id, name, path: `/fleet/${name}`, delivery: "direct-pr", addedAt: 1 });
  const tasks = new TaskService({
    db,
    repos: {
      get: (id) => (id === "r1" || id === "r2" ? { delivery: "direct-pr" as const } : undefined),
    },
    now: () => 1_000,
    strict: true,
  });
  const audits: unknown[] = [];
  const lines: Said[] = [];
  const w = taskReachService({}, undefined, {
    projectOf: (id) => tasks.get(id)?.projectId ?? null,
    reach: {
      entries: (id) => tasks.delivery.taskReach(id),
      holders: () =>
        tasks.listLive().flatMap((row) => (row.delivery?.taskReach?.length ? [row.id] : [])),
      set: (id, entries) => tasks.delivery.setTaskReach(id, entries, 1_000),
      revoke: (id, connection, keep) => tasks.delivery.revokeIntegrationYeses(id, connection, keep),
      revokeAll: (connection) => {
        for (const row of tasks.listLive())
          tasks.delivery.revokeIntegrationYeses(row.id, connection, () => false);
      },
      note: (id, line) => {
        lines.push(line);
        tasks.note(id, line, { news: false, feed: true, actor: "host" });
      },
      audit: (_id, event) => audits.push(event),
    },
  });
  tasks.onReachEnded((id, entries) => w.service.reach.closed(id, entries));
  w.service.configure("mcp-work-notes", { tasksGiven: true });
  // An Always allow on the action: only the connection's reach, never a missing yes, may refuse a task.
  w.service.setRule("mcp-work-notes", "read_note", true);
  return { tasks, w, audits, lines };
}

describe("a task given a connection, and the rows filed beside and under it", () => {
  it("starts every kind of filed row with none, though the task they come from reads the connection", async () => {
    const { tasks, w } = world();
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    w.give("parent", "reads");
    tasks.create({ id: "part", title: "A part", prompt: "", repoId: null, parentId: "parent" });
    tasks.create({
      id: "review",
      title: "Review",
      prompt: "",
      repoId: null,
      parentId: "parent",
      shape: REVIEW,
    });
    tasks.fileFollowup({
      id: "followup",
      originId: "parent",
      title: "A follow-up",
      goal: "Fix it",
      why: "Found on the way",
      prompt: "Fix the thing.",
    });
    tasks.capture.fileOperation({
      id: "operation",
      title: "An operation",
      outcome: "Done",
      tool: "settle",
      repoId: "r1",
    });
    expect(await w.callAs("parent", "read_note", { title: "Plan" })).toMatchObject({
      text: "Done.",
    });
    const ranWithParent = w.ran.length;
    for (const id of ["part", "review", "followup", "operation"]) {
      const answer = await w.callAs(id, "read_note", { title: "Plan" });
      expect(answer.text, id).toMatch(NOT_GIVEN);
      expect(tasks.delivery.taskReach(id), id).toEqual([]);
    }
    expect(w.ran.length).toBe(ranWithParent);
    expect(w.asks.asks.size).toBe(0);
  });

  // A bounded stand-in for the replay's grant and no-grant cases, which the generic replay gate does not hold.
  it("lets the part given the database's reads read and never send, while the docs part and a reviewer with no entry are refused", async () => {
    const { tasks, w } = world();
    seedTask(tasks, { id: "plan", title: "Plan", repoId: "r1", status: "running" });
    for (const id of ["database", "docs"])
      tasks.create({ id, title: id, prompt: "", repoId: null, parentId: "plan" });
    tasks.create({
      id: "reviewer",
      title: "Review",
      prompt: "",
      repoId: null,
      parentId: "plan",
      shape: REVIEW,
    });
    w.give("database", "reads");
    expect(await w.callAs("database", "read_note", { title: "Schema" })).toMatchObject({
      text: "Done.",
    });
    const sent = await w.callAs("database", "send_note", { to: "Sam", body: "Hello" });
    expect(sent.refused).toBe("refused");
    expect(w.ran).toEqual(["read_note"]);
    for (const id of ["docs", "reviewer"])
      expect((await w.callAs(id, "read_note", { title: "Schema" })).text, id).toMatch(NOT_GIVEN);
    expect(w.ran).toEqual(["read_note"]);
    expect(w.asks.asks.size).toBe(0);
  });

  it("never reaches a task of a project Use on leaves out, nor accepts an entry for one", async () => {
    const { tasks, w } = world();
    seedTask(tasks, { id: "inside", title: "Inside", repoId: "r1", status: "running" });
    seedTask(tasks, { id: "outside", title: "Outside", repoId: "r2", status: "running" });
    const inside = tasks.get("inside")?.projectId as string;
    w.service.configure("mcp-work-notes", { useOn: [inside] });
    w.give("inside", "all");
    expect(() => w.give("outside", "all")).toThrow(/Use on|project/);
    expect(tasks.delivery.taskReach("outside")).toEqual([]);
    const before = w.ran.length;
    const answer = await w.callAs("outside", "read_note", { title: "Plan" });
    expect(answer.refused).toBe("refused");
    expect(answer.text).not.toMatch(/Done/);
    expect(w.ran.length).toBe(before);
    expect(await w.callAs("inside", "read_note", { title: "Plan" })).toMatchObject({
      text: "Done.",
    });
  });

  it("ends with the close of its task: the next call is refused and the close is on the timeline and audit stream", async () => {
    const { tasks, w, audits, lines } = world();
    seedTask(tasks, { id: "parent", title: "Schema work", repoId: "r1", status: "running" });
    w.give("parent", "reads");
    tasks.close("parent", { status: "dropped", reason: "cancelled", actor: "firstmate" });
    expect(tasks.delivery.taskReach("parent")).toEqual([]);
    expect((await w.callAs("parent", "read_note", { title: "Plan" })).text).toMatch(NOT_GIVEN);
    expect(w.ran).toEqual([]);
    expect(audits).toHaveLength(2);
    expect(audits.at(-1)).toMatchObject({ change: "ended", by: "host", connection: "Work notes" });
    expect(lines.map(englishOf)).toEqual([
      "The first mate gave this task Work notes (reads only): Its brief needs the notes.",
      "Work notes was taken back from this task: the task closed.",
    ]);
    expect(
      tasks.timeline("parent").filter((event) => event.text.includes("taken back")),
    ).toHaveLength(1);
  });
});
