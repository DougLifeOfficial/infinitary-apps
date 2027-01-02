import { z } from "zod";
import type {
  IntegrationActionSpec,
  IntegrationAnswer,
  IntegrationBinding,
} from "../../src/core/integrations/binding";
import { mcpService } from "../../src/core/integrations/providers/mcp/runs";
import { IntegrationsService } from "../../src/core/integrations/service";
import type { IntegrationsServiceOptions } from "../../src/core/integrations/serviceTypes";
import { IntegrationSettingsStore } from "../../src/core/integrations/store";
import { memoryAsks } from "./memoryIntegrationAsks";
import { memoryReach } from "./memoryTaskReach";
import { scratchDir } from "./scratchDirs";

export const READ: IntegrationActionSpec = {
  name: "read_note",
  label: "Read a note",
  effect: "reads",
  description: "Reads one note.",
  input: z.strictObject({ title: z.string() }),
};
export const SEND: IntegrationActionSpec = {
  name: "send_note",
  label: "Send a note",
  effect: "sends",
  description: "Sends one note to a person.",
  input: z.strictObject({ to: z.string(), body: z.string() }),
};
export const ADDRESS = "https://notes.work.example/mcp";

/** A marked-capable MCP connection, "Work notes", with a service whose tasks sit in the given projects. */
export function taskReachService(
  projects: Record<string, string | null> = {},
  clock: { t: number } = { t: Date.now() },
  /** A real record to keep entries and read projects from, in place of the in-memory ones. */
  record?: {
    reach: IntegrationsServiceOptions["reach"];
    projectOf: (taskId: string) => string | null;
    /** The task record's own asks and allowances, in place of the in-memory ones. */
    asks?: IntegrationsServiceOptions["asks"];
    /** The saved files of an earlier home, which this one starts again over. */
    root?: string;
  },
) {
  const root = record?.root ?? scratchDir("infinitary-task-reach-");
  const ran: string[] = [];
  const actions = { read: { ...READ }, send: { ...SEND } };
  /** The connection's id, which a replacement under the same name changes. */
  /** Actions the connection stops offering, as a provider that drops one from its catalog does. */
  const hidden = new Set<string>();
  const identity = { id: "mcp-work-notes" };
  const binding: IntegrationBinding = {
    kind: "mcp",
    connections: () => [
      {
        id: identity.id,
        name: "Work notes",
        runs: ADDRESS,
        service: mcpService(ADDRESS),
        account: null,
        health: "ok" as const,
        actions: [actions.read, actions.send].filter((spec) => !hidden.has(spec.name)),
      },
    ],
    prepare: async () => during.prepare?.(),
    scopeWords: async () => {
      during.scope?.();
      return undefined;
    },
    check: async () => {},
    remove: () => {},
    call: async (_id, action, _input, caller) => {
      during.send?.();
      // What a provider that waits after the service's checks does: read the caller's last word before it sends.
      const stopped = caller.kind === "task" ? caller.holds?.() : undefined;
      if (stopped && !during.ignoresWait) return { text: stopped, refused: "refused" };
      ran.push(action);
      return during.run?.() ?? { text: "Done." };
    },
  };
  const during: {
    prepare?: () => void;
    scope?: () => void;
    /** What happens as the place is about to be sent to, after the service's own checks. */
    send?: () => void;
    /** What the place answers a call with, in place of Done. */
    run?: () => IntegrationAnswer | undefined;
    /** A place whose optional follow-up reads the caller's last word and goes on without it. */
    ignoresWait?: true;
  } = {};
  /** What the audit stream was told, in order. */
  const audits: { outcome: string; approval?: string; refusal?: string; input?: unknown }[] = [];
  const asks = memoryAsks();
  const held = memoryReach(asks.revoke, asks.revokeAll);
  const build = () =>
    new IntegrationsService({
      bindings: [binding],
      store: new IntegrationSettingsStore(root),
      projectOf: record?.projectOf ?? ((taskId) => projects[taskId] ?? "home-site"),
      reach: record?.reach ?? held.host,
      asks: record?.asks ?? asks.store,
      now: () => clock.t,
      audit: (_caller, event) => {
        audits.push(event);
      },
    });
  let service = build();
  /** The home started again: a new service over the same saved files, asks and entries. */
  const restart = () => {
    service = build();
  };
  const give = (taskId: string, given: "all" | "reads" | string[]) =>
    service.reach.give({
      taskId,
      connection: "Work notes",
      actions: given,
      by: "firstmate",
      why: "Its brief needs the notes.",
    });
  const callAs = (taskId: string, action: string, input: unknown) =>
    service.forTask(taskId).call("Work notes", action, input, undefined, "Sam asked");
  return {
    root,
    ran,
    actions,
    identity,
    hidden,
    get service() {
      return service;
    },
    restart,
    held,
    asks,
    audits,
    give,
    callAs,
    clock,
    during,
  };
}
