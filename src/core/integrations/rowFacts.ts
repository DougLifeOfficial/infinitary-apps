import { type IntegrationView, integrationRenameWords } from "@shared/integrations";
import { SEVERAL_WORDS } from "./accounts";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { commandRevision } from "./connectionRows";
import { heldFacts } from "./heldWords";
import { TASKS_GIVEN_WORDS } from "./taskReach";
import { USE_ON_ROSTER_WORDS } from "./useOn";

/**
 * What a connection row says of itself before any setting or action: the
 * facts its view carries whatever Use on, a mark or a rule decide.
 */
export function rowFacts(
  row: Row,
  name: string,
): Pick<
  IntegrationView,
  | "id"
  | "kind"
  | "host"
  | "name"
  | "renamed"
  | "account"
  | "health"
  | "paused"
  | "runs"
  | "runsAt"
  | "runsRevision"
  | "door"
  | "signIn"
  | "firstSignIn"
  | "held"
  | "blocked"
  | "outOfCredits"
  | "discord"
  | "client"
  | "asker"
> {
  return {
    id: row.connection.id,
    kind: row.binding.kind,
    ...(row.connection.host ? { host: row.connection.host } : {}),
    name,
    ...(row.settings.renamed ? { renamed: row.settings.renamed } : {}),
    account: row.connection.account,
    health: row.connection.health,
    paused: row.settings.paused === true,
    ...(row.connection.runs !== undefined ? { runs: row.connection.runs } : {}),
    ...(row.connection.runsAt ? { runsAt: row.connection.runsAt } : {}),
    ...(row.connection.canEditRuns ? { runsRevision: commandRevision(row) } : {}),
    ...(row.connection.door ? { door: row.connection.door } : {}),
    ...(row.connection.signIn ? { signIn: true as const } : {}),
    ...(row.connection.firstSignIn ? { firstSignIn: true as const } : {}),
    ...(row.connection.held ? { held: row.connection.held } : {}),
    ...(row.connection.blocked ? { blocked: true as const } : {}),
    ...(row.connection.outOfCredits ? { outOfCredits: true as const } : {}),
    ...(row.connection.discord ? { discord: row.connection.discord } : {}),
    ...(row.binding.client ? { client: row.binding.client(row.connection.id) } : {}),
    ...(row.binding.asksItself ? { asker: row.binding.asksItself.name } : {}),
  };
}

/** What a view says of one action, from what the service decided about it. */
export function actionView(
  spec: IntegrationActionSpec,
  decided: {
    enabled: boolean;
    rule: IntegrationView["actions"][number]["rule"];
    kept?: { asker: string; label: string; at: number };
    blocked: boolean;
  },
): IntegrationView["actions"][number] {
  const { enabled, rule, kept, blocked } = decided;
  return {
    name: spec.name,
    label: spec.label,
    effect: spec.effect,
    ...(spec.destructive ? { destructive: true as const } : {}),
    enabled,
    rule,
    ...(kept ? { placeKept: { asker: kept.asker, label: kept.label, at: kept.at } } : {}),
    ...(blocked ? { blocked: true as const } : {}),
  };
}

/**
 * The first mate's roster line: each connection's name with its sign-in and
 * the limits that decide who reaches it, so a first mate that gives a task
 * a connection can tell which ones want a giving.
 */
export function rosterLineOf(rows: readonly Row[], views: readonly IntegrationView[]): string {
  const line = rows
    .map((row, index) => {
      const view = views[index] as IntegrationView;
      const facts = [
        // i18n-exempt: words served to the first mate, which stay English
        view.account ? `signed in as ${view.account}` : undefined,
        // i18n-exempt: words served to the first mate, which stay English
        row.shared ? `connection ${row.ref}` : undefined,
        // i18n-exempt: words served to the first mate, which stay English
        view.useOn || view.useOnUnread ? "limited by Use on" : undefined,
        // i18n-exempt: words served to the first mate, which stay English
        view.tasksGiven ? "only tasks given it" : undefined,
        // i18n-exempt: words served to the first mate, which stay English
        view.paused ? "paused" : undefined,
        heldFacts(view).heldWhy,
        view.renamed ? integrationRenameWords(view.renamed) : undefined,
        // i18n-exempt: words served to the first mate, which stay English
        view.health === "needs_reauth" ? "needs a sign-in again" : undefined,
      ].filter(Boolean);
      return facts.length > 0 ? `${view.name} (${facts.join(", ")})` : view.name;
    })
    .join("; ");
  const notes = [
    rows.some((row) => row.shared) ? SEVERAL_WORDS : undefined,
    views.some((view) => view.useOn || view.useOnUnread) ? USE_ON_ROSTER_WORDS : undefined,
    views.some((view) => view.tasksGiven) ? TASKS_GIVEN_WORDS : undefined,
  ].filter(Boolean);
  return notes.length > 0 ? `${line}. ${notes.join(" ")}` : line;
}

/** The help for an action a connection does not have: only the actions this caller was given. */
export function unknownActionWords(
  name: string,
  action: string,
  given: readonly IntegrationActionSpec[],
): string {
  // i18n-exempt: words served to the crew, which stay English
  return `${name} has no action "${action}". Its actions: ${given.map((spec) => spec.name).join(", ")}.`;
}
