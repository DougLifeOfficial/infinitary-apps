import { createHash } from "node:crypto";
import type {
  DelegatedEntryRequest,
  DelegatedOwnerSays,
  DelegatedResource,
} from "@shared/delegatedReads";
import * as m from "@shared/i18n/messages.generated";
import { actionSignature } from "../yeses/integrationYeses";
import type { IntegrationActionSpec } from "./binding";
import { WHOLE_ACTION } from "./scopes";

/**
 * Which reads the owner may delegate (docs/integrations.md, "Delegated
 * reads"): an action that declares it reads, is not destructive, takes no
 * statement and returns no credential, and whose every free-text input is
 * bound to exact values or to a place. Every refusal says what passes, in
 * the person's language, since Settings draws it.
 */

/** A refusal in words; thrown to the window that asked, never kept. */
export class DelegatedRefusal extends Error {}

/** One input field of an action, as its schema declares it. */
export type InputField = {
  name: string;
  text: boolean;
  required: boolean;
  /** The type of value the field takes, for a form that builds exact values. */
  value: "string" | "number" | "boolean";
  /** The schema the field's exact values are checked against. */
  schema: unknown;
};

const SCALARS = new Set(["boolean", "integer", "number", "null"]);

function scalarValue(value: unknown): boolean {
  return value === null || ["string", "number", "boolean"].includes(typeof value);
}

/**
 * Whether a field's schema admits only values that cannot carry a statement:
 * an enumeration, a constant, a number, a boolean. A string, an array, an
 * object, a reference and anything unreadable count as free text.
 */
function bounded(schema: unknown): boolean {
  if (!schema || typeof schema !== "object") return false;
  const field = schema as Record<string, unknown>;
  if (Array.isArray(field.enum)) return field.enum.every(scalarValue);
  if ("const" in field) return scalarValue(field.const);
  const type = field.type;
  if (typeof type === "string") return SCALARS.has(type);
  if (Array.isArray(type)) return type.every((one) => typeof one === "string" && SCALARS.has(one));
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = field[key];
    if (Array.isArray(options)) return options.length > 0 && options.every(bounded);
  }
  return false;
}

/**
 * The top-level input fields an action takes, from the schema the place
 * declared or the action's own; undefined when the schema cannot be read,
 * which no entry may rest on.
 */
export function inputFields(spec: IntegrationActionSpec): InputField[] | undefined {
  let schema: unknown;
  try {
    schema = spec.schema ?? spec.input.toJSONSchema({ io: "input" });
  } catch {
    return undefined;
  }
  if (!schema || typeof schema !== "object") return undefined;
  const { properties, required } = schema as { properties?: unknown; required?: unknown };
  // A schema naming no properties says nothing of what the action accepts.
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) return undefined;
  const needed = new Set(Array.isArray(required) ? required : []);
  // An MCP server's input parser does not enforce the schema it advertises,
  // so none of its bounds can be trusted: every field needs exact values.
  const trusted = spec.mcpTool === undefined;
  return Object.entries(properties).map(([name, field]) => ({
    name,
    text: !trusted || !bounded(field),
    required: needed.has(name),
    value: valueKind(field),
    schema: field,
  }));
}

/** The type of exact value a field's schema declares; text when it declares none. */
function valueKind(schema: unknown): InputField["value"] {
  const kinds = new Set<string>();
  const gather = (one: unknown): void => {
    if (!one || typeof one !== "object") return;
    const field = one as Record<string, unknown>;
    for (const value of Array.isArray(field.enum)
      ? field.enum
      : "const" in field
        ? [field.const]
        : [])
      kinds.add(typeof value);
    if (field.type !== undefined)
      for (const type of Array.isArray(field.type) ? field.type : [field.type])
        kinds.add(type === "integer" ? "number" : String(type));
    for (const key of ["anyOf", "oneOf"] as const)
      if (Array.isArray(field[key])) field[key].forEach(gather);
  };
  gather(schema);
  return kinds.size === 1 && (kinds.has("number") || kinds.has("boolean"))
    ? (kinds.values().next().value as InputField["value"])
    : "string";
}

/** Schema words that only describe a field, never narrow what it admits. */
const ANNOTATIONS = new Set([
  "title",
  "description",
  "default",
  "examples",
  "$schema",
  "deprecated",
]);

/** The keywords `admits` enforces; `pattern` is left out because the schema is a server's and its expression would run in the home process. */
const ENFORCED = [
  "enum",
  "const",
  "anyOf",
  "oneOf",
  "type",
  "minLength",
  "maxLength",
  "minimum",
  "maximum",
  "exclusiveMinimum",
  "exclusiveMaximum",
];

const TYPES = ["string", "boolean", "integer", "number"];

/** Whether every keyword of a schema and of its branches is one `admits` enforces. */
function enforceable(schema: unknown): boolean {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) return false;
  const field = schema as Record<string, unknown>;
  const used = Object.keys(field).filter((key) => !ANNOTATIONS.has(key));
  if (used.some((key) => !ENFORCED.includes(key))) return false;
  // A schema that names no type, enumeration, constant or alternatives constrains nothing the check can match, so it is unreadable, never a non-match.
  if (!["type", "enum", "const", "anyOf", "oneOf"].some((key) => field[key] !== undefined))
    return false;
  for (const key of ["anyOf", "oneOf"] as const)
    if (field[key] !== undefined) {
      const branches = field[key];
      if (!Array.isArray(branches) || branches.length === 0 || !branches.every(enforceable))
        return false;
    }
  // Every operand is of the shape its keyword takes, so `matches` never skips a constraint it cannot read.
  if (field.enum !== undefined && !Array.isArray(field.enum)) return false;
  if (field.type !== undefined) {
    const types = Array.isArray(field.type) ? field.type : [field.type];
    if (types.length === 0 || !types.every((type) => TYPES.includes(type))) return false;
  }
  for (const key of ["minLength", "maxLength"])
    if (field[key] !== undefined && !(Number.isInteger(field[key]) && (field[key] as number) >= 0))
      return false;
  for (const key of ["minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum"])
    if (field[key] !== undefined && !Number.isFinite(field[key])) return false;
  return true;
}

/**
 * Whether one exact value is one the field's own schema admits. Only the
 * keywords in `ENFORCED` narrow a value; a schema using any other (`format`,
 * `pattern`, `not`, `$ref`, `items`, a boolean schema...) admits nothing, so
 * no entry rests on a constraint this check cannot enforce.
 */
function admits(schema: unknown, value: unknown): boolean {
  return enforceable(schema) && matches(schema as Record<string, unknown>, value);
}

function matches(field: Record<string, unknown>, value: unknown): boolean {
  if (Array.isArray(field.enum) && !field.enum.includes(value)) return false;
  if ("const" in field && field.const !== value) return false;
  const branch = (one: unknown) => matches(one as Record<string, unknown>, value);
  if (Array.isArray(field.anyOf) && !field.anyOf.some(branch)) return false;
  if (Array.isArray(field.oneOf) && field.oneOf.filter(branch).length !== 1) return false;
  if (field.type !== undefined) {
    const types = Array.isArray(field.type) ? field.type : [field.type];
    const typed = types.some((type) => {
      if (type === "string") return typeof value === "string";
      if (type === "boolean") return typeof value === "boolean";
      if (type === "integer") return Number.isInteger(value);
      if (type === "number") return typeof value === "number";
      return false;
    });
    if (!typed) return false;
  }
  if (typeof value === "string") {
    // JSON Schema counts code points, not UTF-16 units.
    const length = [...value].length;
    if (typeof field.minLength === "number" && length < field.minLength) return false;
    if (typeof field.maxLength === "number" && length > field.maxLength) return false;
  }
  if (typeof value === "number") {
    if (typeof field.minimum === "number" && value < field.minimum) return false;
    if (typeof field.maximum === "number" && value > field.maximum) return false;
    if (typeof field.exclusiveMinimum === "number" && value <= field.exclusiveMinimum) return false;
    if (typeof field.exclusiveMaximum === "number" && value >= field.exclusiveMaximum) return false;
  }
  return true;
}

/**
 * The one revision an entry, the form that built it and its liveness check
 * share: the action's signature with everything an entry rests on that the
 * signature leaves out. Any change of it ends the entry.
 */
export function actionRevision(spec: IntegrationActionSpec): string {
  let schema: unknown = null;
  try {
    schema = spec.schema ?? spec.input.toJSONSchema({ io: "input" });
  } catch {
    // An unreadable schema keeps its entry out anyway (`inputFields`).
  }
  return createHash("sha256")
    .update(
      JSON.stringify([
        actionSignature(spec),
        spec.effect,
        spec.destructive ?? false,
        spec.yields ?? null,
        spec.scopeBinds ?? null,
        spec.mcpTool ?? null,
        schema,
      ]),
    )
    .digest("hex");
}

/**
 * Why no entry may name this action whatever its resource, or undefined: it
 * must declare that it reads, not be destructive, and not yield a statement
 * or a credential. An MCP tool declares neither mark, so the owner's own two
 * answers decide, and an action no kind declared is refused.
 */
export function actionRefusal(
  spec: IntegrationActionSpec,
  ownerSays?: DelegatedOwnerSays,
): string | undefined {
  const action = spec.label;
  if (spec.effect !== "reads") return m.integrationsDelegatedNotRead({ action });
  if (spec.destructive) return m.integrationsDelegatedDestructive({ action });
  if (spec.yields === "query") return m.integrationsDelegatedYieldsQuery({ action });
  if (spec.yields === "credential") return m.integrationsDelegatedYieldsCredential({ action });
  if (spec.yields === "none") return undefined;
  if (spec.mcpTool === undefined) return m.integrationsDelegatedYieldsUndeclared({ action });
  if (!ownerSays) return m.integrationsDelegatedOwnerAsk({ action });
  if (ownerSays.takesStatement || ownerSays.returnsKey)
    return m.integrationsDelegatedOwnerYes({ action });
  return undefined;
}

/** A field's values, kept apart from the request's so it holds text for a text field. */
function checkedFields(
  spec: IntegrationActionSpec,
  fields: InputField[],
  given: Record<string, readonly unknown[]>,
): void {
  for (const name of Object.keys(given)) {
    const field = fields.find((one) => one.name === name);
    if (!field)
      throw new DelegatedRefusal(
        m.integrationsDelegatedUnknownField({ field: name, action: spec.label }),
      );
    if (!given[name]?.every((value) => admits(field.schema, value)))
      throw new DelegatedRefusal(m.integrationsDelegatedValueType({ field: name }));
  }
}

/**
 * The resource an entry keeps for a request, or the refusal in words: exact
 * values bind every free-text field, and a place binds the fields its kind
 * says the place binds. `ownerSays` is kept only for a tool the owner
 * answered for.
 */
export function resourceFor(
  spec: IntegrationActionSpec,
  request: DelegatedEntryRequest,
): { resource: DelegatedResource; ownerSays?: DelegatedOwnerSays } {
  const refusal = actionRefusal(spec, request.ownerSays);
  if (refusal) throw new DelegatedRefusal(refusal);
  const fields = inputFields(spec);
  if (!fields)
    throw new DelegatedRefusal(m.integrationsDelegatedInputsUnread({ action: spec.label }));
  const ownerSays = spec.yields === undefined ? request.ownerSays : undefined;
  const said = ownerSays ? { ownerSays } : {};
  if (request.resource.kind === "fields") {
    const given = request.resource.fields;
    checkedFields(spec, fields, given);
    const unbound = fields.filter((field) => field.text && !Object.hasOwn(given, field.name));
    if (unbound.length > 0)
      throw new DelegatedRefusal(
        m.integrationsDelegatedFreeText({
          action: spec.label,
          fields: unbound.map((field) => field.name).join(", "),
        }),
      );
    return { resource: { kind: "fields", fields: given }, ...said };
  }
  if (!spec.scope)
    throw new DelegatedRefusal(m.integrationsDelegatedNoPlace({ action: spec.label }));
  const binds = new Set(spec.scopeBinds ?? []);
  const loose = fields.filter((field) => field.text && !binds.has(field.name));
  if (loose.length > 0)
    throw new DelegatedRefusal(
      m.integrationsDelegatedFreeText({
        action: spec.label,
        fields: loose.map((field) => field.name).join(", "),
      }),
    );
  let placed: ReturnType<NonNullable<IntegrationActionSpec["scope"]>>;
  try {
    placed = spec.scope(spec.input.parse(request.resource.example));
  } catch (error) {
    throw new DelegatedRefusal(
      m.integrationsDelegatedExample({
        action: spec.label,
        why: error instanceof Error ? error.message.slice(0, 200) : "",
      }),
    );
  }
  if (placed.key === WHOLE_ACTION.key)
    throw new DelegatedRefusal(m.integrationsDelegatedPlaceNone());
  return { resource: { kind: "place", key: placed.key }, ...said };
}
