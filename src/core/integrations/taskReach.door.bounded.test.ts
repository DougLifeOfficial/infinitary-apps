import { rmSync } from "node:fs";
import type { IntegrationApprovalChoice } from "@shared/integrations";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { memoryAsks } from "../../../tests/helpers/memoryIntegrationAsks";
import { memoryReach } from "../../../tests/helpers/memoryTaskReach";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec, IntegrationBinding } from "./binding";
import { mcpService } from "./providers/mcp/runs";
import { IntegrationsService } from "./service";
import { IntegrationSettingsStore } from "./store";

/**
 * Only tasks given it, over every case up to its bound (method bounded; the
 * captain's INAF-6 plan, part 2: "Every door refuses a marked connection not
 * given"):
 *
 * A connection the captain marked `Only tasks given it` never answers a task
 * that was not given it, nor an action outside what its entry gives, whatever
 * rule or yes exists, raises no card, and starts nothing; every other caller
 * and every unmarked connection is untouched.
 *
 * Bound: one MCP connection, "Work notes", with a reading and a sending
 * action; six callers (the first mate, a task given all, a task given the
 * reads, a task given nothing, an unsafe data reader given nothing, a panel
 * granted the connection); two states (unmarked, marked); five yeses held
 * before the mark (none, Always allow, Allow for this task, an ask kept and
 * still waiting, a task's ask-ahead row); both actions; and, for a marked
 * connection, a second project the task's work sits in. Each case reaches the
 * connection by every door its caller has: call, show, the list, the kept
 * ask's click and, for a task, asking ahead.
 *
 * Two doors are not in the bound by construction. Inside-job screening
 * (`insideJob`) is reached only through a forge change's scope (`scopes.ts`),
 * and forge connections do not take Use on (`integrationTakesUseOn`), so a
 * connection that takes the mark is never screened. A work computer's call
 * reaches the home through the same `forTask` entry the matrix drives; its
 * own end is held by src/core/connection/taskReachCompatibility.test.ts.
 */

const READ: IntegrationActionSpec = {
  name: "read_note",
  label: "Read a note",
  effect: "reads",
  description: "Reads one note.",
  input: z.strictObject({ title: z.string() }),
};
const SEND: IntegrationActionSpec = {
  name: "send_note",
  label: "Send a note",
  effect: "sends",
  description: "Sends one note to a person.",
  input: z.strictObject({ to: z.string(), body: z.string() }),
};
const INPUT: Record<string, unknown> = {
  read_note: { title: "Release checklist" },
  send_note: { to: "dana@harbour.example", body: "The release moves to Thursday." },
};
const ADDRESS = "https://notes.work.example/mcp";

type Caller = "firstmate" | "task all" | "task reads" | "task none" | "reader none" | "panel";
const CALLERS: Caller[] = [
  "firstmate",
  "task all",
  "task reads",
  "task none",
  "reader none",
  "panel",
];
type Yes = "none" | "always" | "task" | "waiting" | "ahead";
const YESES: Yes[] = ["none", "always", "task", "waiting", "ahead"];
const TASK_OF: Partial<Record<Caller, string>> = {
  "task all": "t-all",
  "task reads": "t-reads",
  "task none": "t-none",
  "reader none": "t-reader",
};

/** The rule's own answer, apart from the service's: whether the caller reaches this action. */
function reaches(caller: Caller, marked: boolean, spec: IntegrationActionSpec): boolean {
  if (!marked || caller === "firstmate" || caller === "panel") return true;
  if (caller === "task all") return true;
  if (caller === "task reads") return spec.effect === "reads";
  return false;
}

const panel = {
  key: "workspace:notes",
  title: "Notes board",
  uses: [{ integration: "Work notes", actions: ["read_note", "send_note"], why: "Shows notes." }],
};

async function run(
  caller: Caller,
  marked: boolean,
  yes: Yes,
  spec: IntegrationActionSpec,
  project = "home-site",
) {
  const root = scratchDir("infinitary-task-reach-");
  const ran: string[] = [];
  let prepared = 0;
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => [
      {
        id: "mcp-work-notes",
        name: "Work notes",
        runs: ADDRESS,
        service: mcpService(ADDRESS),
        account: null,
        health: "ok" as const,
        actions: [READ, SEND],
      },
    ],
    prepare: async () => {
      prepared += 1;
    },
    check: async () => {},
    remove: () => {},
    call: async (_id, action) => {
      ran.push(action);
      return { text: "Done." };
    },
  };
  const asks = memoryAsks();
  const held = memoryReach(asks.revoke);
  const service = new IntegrationsService({
    bindings: [binding],
    store: new IntegrationSettingsStore(root),
    asks: asks.store,
    projectOf: () => project,
    reach: held.host,
    readers: { is: (taskId) => taskId === "t-reader", holds: () => {} },
  });
  const task = TASK_OF[caller];
  const as = (kind: "task" | "reader") =>
    kind === "reader" ? service.forReader(task as string) : service.forTask(task as string);
  const reach =
    caller === "firstmate"
      ? {
          call: (input: unknown) =>
            service.call({ kind: "firstmate" }, "Work notes", spec.name, input, "Sam asked"),
          show: async () => service.show("Work notes"),
          list: async () => service.roster(),
        }
      : caller === "panel"
        ? {
            call: (input: unknown) => service.forPanel(panel).call("Work notes", spec.name, input),
            show: async () => service.forPanel(panel).show("Work notes"),
            list: async () => service.forPanel(panel).list(),
          }
        : {
            call: (input: unknown) =>
              as(caller === "reader none" ? "reader" : "task").call(
                "Work notes",
                spec.name,
                input,
                undefined,
                "Sam asked",
              ),
            show: () => as(caller === "reader none" ? "reader" : "task").show("Work notes"),
            list: () => as(caller === "reader none" ? "reader" : "task").list(),
          };
  const input = INPUT[spec.name];
  const click = (id: string, choice: IntegrationApprovalChoice) =>
    service.sendAsk(task ?? "host", id, choice);

  // The yes, held while the connection served every task.
  let waiting: string | undefined;
  if (yes === "always") service.setRule("mcp-work-notes", spec.name, true);
  if (yes === "task" || yes === "waiting") {
    await reach.call(input);
    const kept = [...asks.asks.keys()];
    if (yes === "task" && kept[0]) await click(kept[0], "task");
    else waiting = kept[0];
  }
  if (yes === "ahead" && task && caller !== "reader none") {
    await service
      .forTask(task)
      .ahead?.([{ name: "Work notes", action: spec.name, input, reason: "Sam asked" }]);
    waiting = [...asks.asks.keys()][0];
  }

  // The mark, then what each task was given.
  if (marked) {
    service.configure("mcp-work-notes", { tasksGiven: true });
    if (caller === "task all")
      service.reach.give({
        taskId: "t-all",
        connection: "Work notes",
        actions: "all",
        by: "firstmate",
        why: "Its brief edits notes.",
      });
    if (caller === "task reads")
      service.reach.give({
        taskId: "t-reads",
        connection: "Work notes",
        actions: "reads",
        by: "firstmate",
        why: "Its brief only reads notes.",
      });
  }

  // Every door.
  const ranBefore = ran.length;
  const preparedBefore = prepared;
  // Whether the yes the case names is really in place, so a count of refusals behind a yes counts yeses held.
  const yesHeld =
    yes === "none" ||
    yes === "always" ||
    (yes === "task" && task !== undefined && (asks.store.allowances?.(task) ?? []).length > 0) ||
    ((yes === "waiting" || yes === "ahead") && waiting !== undefined && asks.asks.has(waiting));
  const keptBefore = asks.asks.size;
  const answers: unknown[] = [await reach.call(input)];
  const shown = caller === "firstmate" ? undefined : await reach.show();
  const listing = (await reach.list()).find((entry) => entry.name === "Work notes");
  if (task && caller !== "reader none")
    answers.push(
      await service
        .forTask(task)
        .ahead?.([{ name: "Work notes", action: spec.name, input, reason: "Sam asked" }]),
    );
  const keptAsks = asks.asks.size - keptBefore;
  const clicked =
    waiting !== undefined
      ? await click(waiting, yes === "task" || yes === "ahead" ? "task" : "once")
      : undefined;
  rmSync(root, { recursive: true, force: true });
  return {
    project,
    held: yesHeld,
    prepared: prepared - preparedBefore,
    ran: ran.length - ranBefore,
    keptAsks,
    answers,
    listing,
    shown,
    clicked,
  };
}

/** The refusal's words (`TaskReachGate.refused`), wherever an answer carries them, an ask-ahead row's included. */
const refusedByReach = (answer: unknown) =>
  /Not run: [^"]*(given to tasks one at a time|was given)/.test(JSON.stringify(answer));

describe("only tasks given it over every case up to its bound", () => {
  it("never answers a task outside what it was given, whatever yes it holds, and never refuses one inside it", async () => {
    let cases = 0;
    let refusedWithYes = 0;
    for (const caller of CALLERS)
      for (const marked of [false, true])
        for (const yes of YESES)
          for (const spec of [READ, SEND]) {
            const label = `${caller}, ${marked ? "marked" : "unmarked"}, ${yes}, ${spec.name}`;
            const result = await run(caller, marked, yes, spec);
            cases += 1;
            if (!reaches(caller, marked, spec)) {
              if (yes !== "none" && result.held) refusedWithYes += 1;
              // A refusal comes before the connection is prepared: nothing started.
              expect(marked, label).toBe(true);
              expect(result.prepared, label).toBe(0);
              expect(result.ran, label).toBe(0);
              expect(result.keptAsks, label).toBe(0);
              for (const answer of result.answers) expect(refusedByReach(answer), label).toBe(true);
              // A click may be refused earlier for its own reason; it never runs.
              if (result.clicked) expect(result.clicked.ok, label).toBe(false);
            } else {
              for (const answer of result.answers)
                expect(refusedByReach(answer), label).toBe(false);
              expect(result.listing, label).toBeDefined();
            }
            // A show is refused to a task given nothing, and names only the actions another was given.
            if (marked && (caller === "task none" || caller === "reader none"))
              expect(refusedByReach(result.shown), label).toBe(true);
            if (marked && caller === "task reads")
              expect(JSON.stringify(result.shown), label).not.toContain("send_note");
            // A list names only the actions a task was given.
            if (marked && caller === "task none") expect(result.listing, label).toBeUndefined();
            if (marked && caller === "task reads") {
              const names = (result.listing?.actions as { name: string }[] | undefined)?.map(
                (a) => a.name,
              );
              expect(names, label).toEqual(["read_note"]);
            }
          }
    // 6 callers × 2 states × 5 yeses × 2 actions.
    expect(cases).toBe(120);
    // Refused marked cases that hold the yes they name: the task given reads is refused the sending action
    // (1 action × 4 yeses), the task given nothing both (2 × 4) and the reader both (2 × 4, only two of them held).
    expect(refusedWithYes).toBe(16);
  }, 300_000);

  it("holds in a second project: a task's reach follows the task, not the project it works in", async () => {
    for (const caller of ["task all", "task reads", "task none", "reader none"] as Caller[])
      for (const yes of ["none", "always", "waiting"] as Yes[])
        for (const spec of [READ, SEND]) {
          const label = `${caller}, other-site, ${yes}, ${spec.name}`;
          const result = await run(caller, true, yes, spec, "other-site");
          if (reaches(caller, true, spec)) {
            for (const answer of result.answers) expect(refusedByReach(answer), label).toBe(false);
          } else {
            expect(result.prepared, label).toBe(0);
            expect(result.ran, label).toBe(0);
            expect(result.keptAsks, label).toBe(0);
            for (const answer of result.answers) expect(refusedByReach(answer), label).toBe(true);
          }
        }
  }, 300_000);
});
