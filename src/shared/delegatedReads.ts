import { z } from "zod";
import * as m from "./i18n/messages.generated";
import { integrationActionNameSchema, integrationIdSchema, PLACE_TEXT_MAX } from "./integrations";

/**
 * The owner's delegated read policy (docs/integrations.md, "Delegated
 * reads"): one switch, off until the person turns it on in a window, and
 * entries naming the reads the first mate may allow a crewmate without the
 * person's card. `IntegrationsService` is the one writer of the file that
 * holds it (`src/core/integrations/delegatedReads.ts`); this file is the wire
 * shape Settings draws and the requests it sends.
 */

/** The most entries one policy holds. */
export const DELEGATED_ENTRIES_MAX = 128;
/** The most fields one entry binds, and the most exact values one field takes. */
export const DELEGATED_FIELDS_MAX = 16;
export const DELEGATED_VALUES_MAX = 16;
/** The longest exact value, which no free text may exceed. */
export const DELEGATED_VALUE_MAX = 2048;
/** The longest an entry's exact values may be in all, so the policy stays small enough to send whole. */
export const DELEGATED_RESOURCE_BYTES_MAX = 8192;
/** The most decisions kept for Settings' recent list; the oldest go first. */
export const DELEGATED_DECISIONS_MAX = 20;

/** An input field's name, as an action's schema writes it. */
export const delegatedFieldNameSchema = z.string().regex(/^[A-Za-z_$][A-Za-z0-9_.$-]{0,63}$/);

/** One exact value an input field must equal. */
export const delegatedValueSchema = z.union([
  z.string().max(DELEGATED_VALUE_MAX),
  z.number().finite(),
  z.boolean(),
]);
export type DelegatedValue = z.infer<typeof delegatedValueSchema>;

/** Which limit an entry's exact values go over first, in the order the form checks them. */
export type DelegatedLimit =
  | { limit: "fields"; max: number; count: number }
  | { limit: "values"; field: string; max: number; count: number }
  | { limit: "value"; field: string; max: number }
  | { limit: "total"; max: number; count: number };

/** The characters an entry's exact values take once written out, names and punctuation included: the size the contract's limit counts. */
export function delegatedFieldsSize(
  fields: Readonly<Record<string, readonly DelegatedValue[]>>,
): number {
  return JSON.stringify(fields).length;
}

/** The first limit these exact values exceed, or undefined; the contract refuses the same ones without saying which. */
export function delegatedLimitOver(
  fields: Readonly<Record<string, readonly DelegatedValue[]>>,
): DelegatedLimit | undefined {
  const names = Object.keys(fields);
  if (names.length > DELEGATED_FIELDS_MAX)
    return { limit: "fields", max: DELEGATED_FIELDS_MAX, count: names.length };
  for (const field of names) {
    const values = fields[field] ?? [];
    if (values.length > DELEGATED_VALUES_MAX)
      return { limit: "values", field, max: DELEGATED_VALUES_MAX, count: values.length };
    if (values.some((value) => typeof value === "string" && value.length > DELEGATED_VALUE_MAX))
      return { limit: "value", field, max: DELEGATED_VALUE_MAX };
  }
  const total = delegatedFieldsSize(fields);
  return total > DELEGATED_RESOURCE_BYTES_MAX
    ? { limit: "total", max: DELEGATED_RESOURCE_BYTES_MAX, count: total }
    : undefined;
}

const fieldValuesSchema = z
  .record(delegatedFieldNameSchema, z.array(delegatedValueSchema).min(1).max(DELEGATED_VALUES_MAX))
  // i18n-exempt: a contract refusal for a request no form of Settings builds
  .refine((fields) => Object.keys(fields).length <= DELEGATED_FIELDS_MAX, "too many fields")
  // i18n-exempt: a contract refusal for a request no form of Settings builds
  .refine((fields) => delegatedFieldsSize(fields) <= DELEGATED_RESOURCE_BYTES_MAX, "too large");

/**
 * What an entry covers of a call's input: the exact values of named input
 * fields, or the place facts of a kind that declares a scope, such as one
 * GitHub project (`IntegrationActionSpec.scope`), kept as the scope's key.
 */
export const delegatedResourceSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("fields"), fields: fieldValuesSchema }),
  z.strictObject({ kind: z.literal("place"), key: z.string().min(1).max(PLACE_TEXT_MAX) }),
]);
export type DelegatedResource = z.infer<typeof delegatedResourceSchema>;

/**
 * The owner's own answers about an MCP tool, whose read mark is the
 * server's claim: whether it takes a statement (SQL, a query language, a
 * command) and whether it returns a credential. Kept with the entry that
 * relied on them.
 */
export const delegatedOwnerSaysSchema = z.strictObject({
  takesStatement: z.boolean(),
  returnsKey: z.boolean(),
});
export type DelegatedOwnerSays = z.infer<typeof delegatedOwnerSaysSchema>;

/** One entry as the policy file keeps it. */
export const delegatedEntrySchema = z.strictObject({
  id: z.string().min(1).max(64),
  /** The project whose tasks it covers, by project id. */
  project: z.string().min(1).max(64),
  /** The connection by its reference (docs/integrations.md, "Which connection"). */
  connection: z.string().min(1).max(64),
  action: integrationActionNameSchema,
  /** The action's revision (`actionRevision`) and rule mark when the owner added the entry; a change of either ends it. */
  signature: z.string().max(65_536),
  mark: z.string().max(64),
  resource: delegatedResourceSchema,
  ownerSays: delegatedOwnerSaysSchema.optional(),
  at: z.number().int().nonnegative(),
});
export type DelegatedEntry = z.infer<typeof delegatedEntrySchema>;

/** A decision the first mate made inside the policy, as the recent list shows it. */
export const delegatedDecisionSchema = z.strictObject({
  at: z.number().int().nonnegative(),
  decision: z.enum(["allowed", "denied"]),
  project: z.string().max(64),
  integration: z.string().max(256),
  action: integrationActionNameSchema,
  /** The first mate's own reason. */
  reason: z.string().max(1024),
  task: z.string().max(64).optional(),
});
export type DelegatedDecision = z.infer<typeof delegatedDecisionSchema>;

/**
 * `userData/integrations/delegated-reads.json`: the switch with its mark, the
 * entries, and the recent decisions. The mark is made again on every change
 * of the switch or an entry, so whatever waited on an older one has ended.
 */
export const delegatedReadsFileSchema = z.strictObject({
  version: z.literal(1),
  on: z.boolean(),
  mark: z.string().min(1).max(64),
  entries: z.array(delegatedEntrySchema).max(DELEGATED_ENTRIES_MAX),
  decisions: z.array(delegatedDecisionSchema).max(DELEGATED_DECISIONS_MAX),
  /** The id of the saved off a fresh start replaced (`writeOffOver`); that record is inert once the file names it. */
  supersedes: z.string().min(1).max(64).optional(),
});
export type DelegatedReadsFile = z.infer<typeof delegatedReadsFileSchema>;

/** One input field of an action, as the form lists it. */
export const delegatedFieldViewSchema = z.strictObject({
  name: delegatedFieldNameSchema,
  /** Free text: no entry covers the action until the field is bound to exact values. */
  text: z.boolean(),
  required: z.boolean(),
  /** The type of exact value the field takes. */
  value: z.enum(["string", "number", "boolean"]),
});

/** An action the form can name, with why an entry for it would be refused now. */
export const delegatedChoiceSchema = z.strictObject({
  connection: z.string().min(1).max(64),
  integration: integrationIdSchema,
  name: z.string().max(256),
  action: integrationActionNameSchema,
  label: z.string().max(64),
  /** The action's revision as the form shows it, which a request for it must carry back. */
  revision: z.string().max(64),
  fields: z.array(delegatedFieldViewSchema).max(64),
  /** The kind declares a place for the action, so an entry may cover a place instead of exact values. */
  place: z.boolean(),
  /** The action is an MCP tool, so the form asks whether it takes a statement or returns a key. */
  asksOwner: z.boolean(),
  /** In words, why an entry for this action is refused whatever its resource; absent when one may pass. */
  refusal: z.string().max(1024).optional(),
});
export type DelegatedChoice = z.infer<typeof delegatedChoiceSchema>;

export const delegatedEntryViewSchema = z.strictObject({
  id: z.string().min(1).max(64),
  project: z.string().min(1).max(64),
  connection: z.string().min(1).max(64),
  /** The connection's name now, or absent once it is gone or replaced. */
  name: z.string().max(256).optional(),
  action: integrationActionNameSchema,
  label: z.string().max(64).optional(),
  resource: delegatedResourceSchema,
  /** Whether the connection, the action's signature and its rule mark are still the ones it was added under. */
  live: z.boolean(),
  at: z.number().int().nonnegative(),
});
export type DelegatedEntryView = z.infer<typeof delegatedEntryViewSchema>;

export const delegatedReadsViewSchema = z.strictObject({
  on: z.boolean(),
  /** Whether the policy file could be read; an unreadable one reads as off. */
  readable: z.boolean(),
  mark: z.string().max(64),
  entries: z.array(delegatedEntryViewSchema).max(DELEGATED_ENTRIES_MAX),
  decisions: z.array(delegatedDecisionSchema).max(DELEGATED_DECISIONS_MAX),
  choices: z.array(delegatedChoiceSchema).max(4096),
});
export type DelegatedReadsView = z.infer<typeof delegatedReadsViewSchema>;

/**
 * The owner's request to add an entry, from Settings alone. A resource of
 * `fields` names each field's exact values; one of `place` gives an example
 * input, from which the kind's own scope names the place, and the example
 * itself is not kept.
 */
export const delegatedEntryRequestSchema = z.strictObject({
  project: z.string().min(1).max(64),
  connection: z.string().min(1).max(64),
  action: integrationActionNameSchema,
  /** The revision of the action the form showed (`DelegatedChoice.revision`); another ends the request. */
  revision: z.string().max(64),
  resource: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("fields"), fields: fieldValuesSchema }),
    z.strictObject({ kind: z.literal("place"), example: z.record(z.string(), z.unknown()) }),
  ]),
  ownerSays: delegatedOwnerSaysSchema.optional(),
});
export type DelegatedEntryRequest = z.infer<typeof delegatedEntryRequestSchema>;

/** The words an entry's resource reads as in a list, in the order its fields are saved. */
export function delegatedResourceText(resource: DelegatedResource): string {
  return resource.kind === "place"
    ? m.settingsDelegatedPlaceOf({ place: resource.key })
    : Object.entries(resource.fields)
        .map(
          ([name, values]) =>
            `${name} = ${values.map((value) => JSON.stringify(value)).join(", ")}`,
        )
        .join("; ");
}
