import { z } from "zod";
import type { IntegrationActionSpec } from "../../src/core/integrations/binding";
import { actionRevision } from "../../src/core/integrations/delegatedEligibility";
import {
  DelegatedReadPolicy,
  type PolicyRow,
  type PolicyWorld,
} from "../../src/core/integrations/delegatedReads";
import { forgeScope } from "../../src/core/integrations/scopes";
import { IntegrationSettingsStore } from "../../src/core/integrations/store";

/** A forge-style read that declares a place: a path anyone could write, bound to one project by its scope. */
export const GITHUB_READ: IntegrationActionSpec = {
  name: "read",
  label: "Read from GitHub",
  effect: "reads",
  description: "GET or HEAD one path of GitHub's REST API.",
  input: z.strictObject({
    path: z.string().min(1).max(2048),
    method: z.enum(["GET", "HEAD"]).optional(),
  }),
  yields: "none",
  scopeBinds: ["path"],
  scope: forgeScope("github"),
};

/** GitHub's write: it sends, so no delegated read may name it. */
export const GITHUB_WRITE: IntegrationActionSpec = {
  name: "write",
  label: "Change GitHub",
  effect: "changes",
  description: "POST, PATCH, PUT or DELETE one path of GitHub's REST API.",
  input: z.strictObject({ path: z.string().min(1), method: z.enum(["POST", "DELETE"]) }),
  yields: "none",
  scope: forgeScope("github"),
};

/** A reading that removes what it reads, as a queue's "take the next message" does. */
export const DESTRUCTIVE_READ: IntegrationActionSpec = {
  name: "take_next",
  label: "Take the next message",
  effect: "reads",
  destructive: true,
  description: "Reads the oldest message and removes it from the queue.",
  input: z.strictObject({ queue: z.enum(["orders", "refunds"]) }),
  yields: "none",
};

/** A reading whose answer is a key, as a vault's "show a secret" is. */
export const KEY_READ: IntegrationActionSpec = {
  name: "show_secret",
  label: "Show a secret",
  effect: "reads",
  description: "Returns the stored value of one secret.",
  input: z.strictObject({ name: z.enum(["deploy", "billing"]) }),
  yields: "credential",
};

/** A database's reading, which takes a statement the owner did not write. */
export const SQL_READ: IntegrationActionSpec = {
  name: "run_query",
  label: "Run a query",
  effect: "reads",
  description: "Runs one SQL statement read-only.",
  input: z.strictObject({ sql: z.string() }),
  yields: "query",
};

/** A reading whose kind declares nothing about its answer. */
export const UNDECLARED_READ: IntegrationActionSpec = {
  name: "list_reports",
  label: "List reports",
  effect: "reads",
  description: "Lists the reports.",
  input: z.strictObject({ team: z.enum(["web", "api"]) }),
};

/** A reading with a free-text field the scope does not place. */
export const SEARCH_READ: IntegrationActionSpec = {
  name: "search_notes",
  label: "Search notes",
  effect: "reads",
  description: "Searches the notes for words.",
  input: z.strictObject({ words: z.string(), notebook: z.enum(["work", "home"]) }),
  yields: "none",
};

/** An MCP server's tool: the server's schema and read mark are its own claim, and it declares no `yields`. */
export const MCP_TOOL: IntegrationActionSpec = {
  name: "get_ticket",
  label: "Get a ticket",
  effect: "reads",
  description: "Reads one ticket by its number.",
  input: z.looseObject({}),
  schema: {
    type: "object",
    properties: { number: { type: "integer" }, board: { enum: ["support", "billing"] } },
    required: ["number"],
  },
  mcpTool: "get_ticket",
};

/** An MCP tool that takes free text. */
export const MCP_TEXT_TOOL: IntegrationActionSpec = {
  name: "find_tickets",
  label: "Find tickets",
  effect: "reads",
  description: "Finds tickets by words.",
  input: z.looseObject({}),
  schema: { type: "object", properties: { words: { type: "string" } } },
  mcpTool: "find_tickets",
};

export const PROJECT = "p-acme";
export const OTHER_PROJECT = "p-harbour";

export const CONNECTIONS: readonly PolicyRow[] = [
  {
    ref: "c-9f2b7a10",
    id: "github",
    name: "GitHub · octo",
    actions: [
      GITHUB_READ,
      GITHUB_WRITE,
      DESTRUCTIVE_READ,
      KEY_READ,
      SQL_READ,
      UNDECLARED_READ,
      SEARCH_READ,
    ],
  },
  { ref: "c-41d0c3e8", id: "mcp", name: "Support desk", actions: [MCP_TOOL, MCP_TEXT_TOOL] },
];

/** The marks the rules of each action carry; a test changes one to end an entry. */
export type RuleMarks = Record<string, string>;

export function policyIn(
  root: string,
  options: {
    rows?: readonly PolicyRow[];
    marks?: RuleMarks;
    now?: () => number;
    /** The actions have changed since the entries were written. */
    revised?: boolean;
  } = {},
): { policy: DelegatedReadPolicy; store: IntegrationSettingsStore; marks: RuleMarks } {
  const marks = options.marks ?? {};
  const rows = options.rows ?? CONNECTIONS;
  const world: PolicyWorld = {
    rows: () => rows,
    projects: () => [PROJECT, OTHER_PROJECT],
    revision: actionRevision,
    bound: (row, spec) => ({
      signature: options.revised ? `${actionRevision(spec)}-revised` : actionRevision(spec),
      mark: marks[`${row.ref}/${spec.name}`] ?? "",
    }),
  };
  const store = new IntegrationSettingsStore(root);
  return {
    policy: new DelegatedReadPolicy(store, world, options.now ?? (() => 1_767_000_000_000)),
    store,
    marks,
  };
}

/** The revision a form would carry back for one action of the fixture connections. */
export function revisionOf(connection: string, action: string): string {
  const spec = CONNECTIONS.find((row) => row.ref === connection)?.actions.find(
    (one) => one.name === action,
  );
  if (!spec) throw new Error(`no fixture action ${connection}/${action}`);
  return actionRevision(spec);
}
