import type { IntegrationView } from "@shared/integrations";
import type { IntegrationActionSpec } from "./binding";
import type { IntegrationRow as Row } from "./connectionNames";
import { commandRevision } from "./connectionRows";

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
