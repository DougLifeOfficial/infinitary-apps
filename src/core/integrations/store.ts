import {
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { type UseOn, useOnSchema } from "@shared/accountUseOn";
import { type DelegatedReadsFile, delegatedReadsFileSchema } from "@shared/delegatedReads";
import {
  forgePlaceViewSchema,
  integrationGroupEffectSchema,
  integrationNameSchema,
  integrationRenameSchema,
  PLACE_TEXT_MAX,
} from "@shared/integrations";
import type { IntegrationPlaceGrant } from "@shared/writeAsk";
import { z } from "zod";
import { RuleReads } from "./ruleReads";

/**
 * The integrations' own settings (docs/integrations.md, "Where it lives"):
 * one file, `userData/integrations/settings.json` (0600 in a 0700 folder),
 * keyed by integration id - its name, whether it is paused, and which
 * actions are off. No sign-in is kept here: a kind's sign-in stays with
 * its own owner. `IntegrationsService` is its one writer.
 * Name-repair explanations and off actions past an older build's count live
 * separately: older builds strictly parse settings.json, so adding a field
 * there, or a longer off list, would lose every saved setting.
 */

const SETTINGS_FILE = "settings.json";
const REPAIRS_FILE = "name-repairs.json";
const MORE_OFF_FILE = "actions-off.json";
const CONNECTIONS_FILE = "connections.json";
const COMMAND_RECOVERY_FILE = "command-recovery.json";
const PLACES_FILE = "place-approvals.json";
const PLACE_KEEPS_FILE = "place-keeps.json";
const CHOSEN_ASKS_FILE = "chosen-asks.json";
const GROUP_RULES_FILE = "group-rules.json";
const DELEGATED_READS_FILE = "delegated-reads.json";
/** An unreadable policy file's kept copies (`writeDelegatedReads`). */
export const UNREADABLE_COPY = (number: number) => `delegated-reads.unreadable-${number}.json`;
const UNREADABLE_COPIES_MAX = 5;
const ACTION_EPOCHS_FILE = "action-epochs.json";
const UNREADABLE_OFF_MARK_FILE = "delegated-reads.off-mark.json";
const HELD_PREFIX = `${UNREADABLE_OFF_MARK_FILE}.held-`;

/** The policy of a data folder with none: off, with no entries and no mark. */
export const NO_DELEGATED_READS: DelegatedReadsFile = {
  version: 1,
  on: false,
  mark: "",
  entries: [],
  decisions: [],
};

/**
 * A connection's standing group rules (docs/integrations.md, "Group
 * rules"): the effects whose group line the captain set to Always allowed,
 * and the action names whose own rule decides (`known`, set by
 * `afterGroupPress` and `afterActionPress`). A tool the server adds later
 * is in no `known`, so it takes its group's rule; a known one keeps its own.
 */
const groupRuleSchema = z.strictObject({
  allow: z.array(integrationGroupEffectSchema),
  known: z.array(z.string().min(1).max(48)),
});
export type IntegrationGroupRule = z.infer<typeof groupRuleSchema>;

const USE_ON_FILE = "use-on.json";

/** A connection's saved Use on: its projects, or `unread` (`useOn`). */
export type SavedUseOn = UseOn | "unread";

/**
 * One Always choice the app sent to a place's question for the captain
 * (INF-9048): the action asked for, the place's own call (`tool`), the
 * choice's value and label as the place gave them, the place that keeps it
 * (`asker`, such as Gmail) and when it was sent.
 */
const placeKeepSchema = z.strictObject({
  action: z.string().min(1).max(48),
  tool: z.string().min(1).max(128),
  choice: z.string().min(1).max(128),
  label: z.string().min(1).max(256),
  asker: z.string().min(1).max(64),
  at: z.number().int().nonnegative(),
});
export type IntegrationPlaceKeep = z.infer<typeof placeKeepSchema>;

/** One saved place (`IntegrationPlaceGrant`); a forge's place keeps its typed facts for Settings' words. */
const placeGrantSchema = z.strictObject({
  scope: z.string().max(PLACE_TEXT_MAX),
  words: z.string().max(PLACE_TEXT_MAX),
  forge: forgePlaceViewSchema.optional(),
  signature: z.string().max(65_536),
  mark: z.string().max(64),
  at: z.number(),
  card: z.string().max(128),
});

/**
 * The most off actions an older build's strict reader takes in one
 * settings.json entry (INF-1407); one more and it reads every setting as
 * the defaults. A connection that has had more keeps its whole off list in
 * actions-off.json, and settings.json its first ones.
 */
export const OLDER_BUILD_OFF_MAX = 64;

const actionNameSchema = z.string().min(1).max(48);
const entrySchema = z
  .object({
    name: integrationNameSchema.optional(),
    paused: z.boolean().optional(),
    // Any length: a build before INF-1407 wrote every off action here.
    off: z.array(actionNameSchema).optional(),
  })
  .strict();
export type IntegrationSettings = z.infer<typeof entrySchema> & {
  renamed?: z.infer<typeof integrationRenameSchema>;
};

const idSchema = z.string().min(1).max(48);
const fileSchema = z.record(idSchema, entrySchema);
const moreOffSchema = z.record(idSchema, z.array(actionNameSchema));
const repairsSchema = z.record(
  idSchema,
  z.strictObject({
    name: integrationNameSchema,
    renamed: integrationRenameSchema,
  }),
);

/**
 * Which connection an id stands for now (docs/integrations.md, "Which
 * connection"): a reference made once for each connection and never
 * reused, and the account it was first signed in as, if any.
 */
const connectionsSchema = z.record(
  idSchema,
  z.strictObject({ ref: z.string().min(1).max(64), account: z.string().max(320).nullable() }),
);
export type IntegrationConnectionRefs = z.infer<typeof connectionsSchema>;

const commandRecoverySchema = z.record(
  idSchema,
  z.strictObject({
    before: z.string().regex(/^c-[0-9a-f-]{36}$/),
    rotated: z.string().regex(/^c-[0-9a-f-]{36}$/),
    revision: z.string().regex(/^[0-9a-f]{64}$/),
  }),
);
type CommandRecovery = z.infer<typeof commandRecoverySchema>;

export class IntegrationSettingsStore {
  constructor(readonly root: string) {}

  /** Every integration's settings; an unreadable file reads as none, with a warning. */
  read(): Record<string, IntegrationSettings> {
    let raw: string;
    try {
      raw = readFileSync(join(this.root, SETTINGS_FILE), "utf8");
    } catch {
      return {};
    }
    let all: Record<string, IntegrationSettings>;
    try {
      all = fileSchema.parse(JSON.parse(raw));
    } catch {
      console.warn("[integrations] the settings file could not be read; using defaults");
      return {};
    }
    // A missing or unreadable explanation never discards the settings. Match
    // its resulting name so a rename by an older app cannot show stale words.
    try {
      const repairs = repairsSchema.parse(
        JSON.parse(readFileSync(join(this.root, REPAIRS_FILE), "utf8")),
      );
      for (const [id, repair] of Object.entries(repairs)) {
        const entry = all[id];
        if (entry?.name === repair.name) entry.renamed = repair.renamed;
      }
    } catch {
      // Older installations have no name-repair file.
    }
    // A whole off list applies only while the connection still has its
    // settings: an older build that forgot the connection leaves it behind.
    // Joined, an action off in either file stays off.
    for (const [id, off] of Object.entries(this.moreOff())) {
      const entry = all[id];
      if (entry) entry.off = [...new Set([...(entry.off ?? []), ...off])].sort();
    }
    return all;
  }

  /**
   * Keep the old settings shape readable, with name-bound explanations and
   * the whole off lists an older build cannot read alongside it.
   */
  write(all: Record<string, IntegrationSettings>): void {
    const settings: z.infer<typeof fileSchema> = {};
    const repairs: z.infer<typeof repairsSchema> = {};
    const more: z.infer<typeof moreOffSchema> = {};
    const kept = this.moreOff();
    for (const [id, { renamed, ...entry }] of Object.entries(all)) {
      settings[id] = entry;
      // Once a connection has had more off actions than an older build
      // reads, its whole list stays here while any is off, so dropping back
      // under the count never depends on two files written together.
      if (entry.off && (entry.off.length > OLDER_BUILD_OFF_MAX || (kept[id] && entry.off.length))) {
        more[id] = entry.off;
        settings[id] = { ...entry, off: entry.off.slice(0, OLDER_BUILD_OFF_MAX) };
      }
      if (renamed && entry.name) repairs[id] = { name: entry.name, renamed };
    }
    // Write explanations and whole off lists first: if interrupted, they
    // apply only beside the matching settings, and joined with the older
    // settings every action off in the new list is still off.
    this.writeFile(REPAIRS_FILE, repairs);
    this.writeFile(MORE_OFF_FILE, more);
    this.writeFile(SETTINGS_FILE, settings);
  }

  /** Each connection's whole off list past an older build's count; unreadable reads as none. */
  private moreOff(): z.infer<typeof moreOffSchema> {
    try {
      return moreOffSchema.parse(JSON.parse(readFileSync(join(this.root, MORE_OFF_FILE), "utf8")));
    } catch {
      return {};
    }
  }

  /** Each id's connection reference; an unreadable file reads as none, so every one is made again. */
  connections(): IntegrationConnectionRefs {
    try {
      return this.readConnections();
    } catch {
      return {};
    }
  }

  private readConnections(): IntegrationConnectionRefs {
    return connectionsSchema.parse(
      JSON.parse(readFileSync(join(this.root, CONNECTIONS_FILE), "utf8")),
    );
  }

  writeConnections(refs: IntegrationConnectionRefs): void {
    this.writeFile(CONNECTIONS_FILE, refs);
  }

  commandRecovery(): CommandRecovery {
    try {
      return commandRecoverySchema.parse(
        JSON.parse(readFileSync(join(this.root, COMMAND_RECOVERY_FILE), "utf8")),
      );
    } catch {
      return {};
    }
  }

  writeCommandRecovery(value: CommandRecovery): void {
    this.writeFile(COMMAND_RECOVERY_FILE, value);
  }

  /** A view's reads of the rule files, each read at most once however many actions it draws. */
  ruleReads(): RuleReads {
    return new RuleReads(this);
  }

  /** INF-950: connection-bound grants live beside the older strict settings file. */
  approvals(): Record<string, Record<string, string>> {
    try {
      return z
        .record(z.string(), z.record(z.string(), z.string()))
        .parse(JSON.parse(readFileSync(join(this.root, "action-approvals.json"), "utf8")));
    } catch {
      return {};
    }
  }

  writeApprovals(value: Record<string, Record<string, string>>): void {
    this.writeFile("action-approvals.json", value);
  }

  /**
   * Each action's saved places by connection reference (INF-7339 piece 2):
   * Always allow here, kept apart from `action-approvals.json`, whose shape
   * an older build reads strictly. An older build never reads this file, so
   * it runs none of these calls without a card. An unreadable file reads as
   * none, which asks again; each grant reads on its own, so one that does
   * not fit loses only itself, never the others the next write keeps.
   */
  places(): Record<string, Record<string, IntegrationPlaceGrant[]>> {
    let saved: Record<string, Record<string, unknown[]>>;
    try {
      saved = z
        .record(z.string(), z.record(z.string(), z.array(z.unknown())))
        .parse(JSON.parse(readFileSync(join(this.root, PLACES_FILE), "utf8")));
    } catch {
      return {};
    }
    const places: Record<string, Record<string, IntegrationPlaceGrant[]>> = {};
    for (const [ref, actions] of Object.entries(saved))
      for (const [action, grants] of Object.entries(actions)) {
        const kept = grants.flatMap((grant) => {
          const read = placeGrantSchema.safeParse(grant);
          return read.success ? [read.data] : [];
        });
        if (kept.length) places[ref] = { ...(places[ref] ?? {}), [action]: kept };
      }
    return places;
  }

  /**
   * The Always choices sent to each connection's place, by connection
   * reference (INF-9048). An unreadable file reads as none; each entry reads
   * on its own, so one that does not fit loses only itself.
   */
  placeKeeps(): Record<string, IntegrationPlaceKeep[]> {
    let saved: Record<string, unknown[]>;
    try {
      saved = z
        .record(z.string(), z.array(z.unknown()))
        .parse(JSON.parse(readFileSync(join(this.root, PLACE_KEEPS_FILE), "utf8")));
    } catch {
      return {};
    }
    const keeps: Record<string, IntegrationPlaceKeep[]> = {};
    for (const [ref, entries] of Object.entries(saved)) {
      const kept = entries.flatMap((entry) => {
        const read = placeKeepSchema.safeParse(entry);
        return read.success ? [read.data] : [];
      });
      if (kept.length) keeps[ref] = kept;
    }
    return keeps;
  }

  /** Whether a choice would read back as kept; one that would not is never written. */
  placeKeepFits(keep: IntegrationPlaceKeep): boolean {
    return placeKeepSchema.safeParse(keep).success;
  }

  writePlaceKeeps(value: Record<string, IntegrationPlaceKeep[]>): void {
    this.writeFile(PLACE_KEEPS_FILE, value);
  }

  /** Retry deletion only if no saved connection can ever use the entries left behind. */
  pruneGrants<T>(before: Record<string, T>, after: Record<string, T>, write: () => void): void {
    if (isDeepStrictEqual(before, after)) return;
    try {
      write();
    } catch (error) {
      if (
        !(error instanceof Error) ||
        !("code" in error) ||
        Object.values(this.readConnections()).some(
          ({ ref }) => !isDeepStrictEqual(before[ref], after[ref]),
        )
      )
        throw error;
      console.warn("[integrations] could not prune retired grants; will retry");
    }
  }

  /** Whether a place would read back as kept; one that would not is never written. */
  placeFits(grant: IntegrationPlaceGrant): boolean {
    return placeGrantSchema.safeParse(grant).success;
  }

  writePlaces(value: Record<string, Record<string, IntegrationPlaceGrant[]>>): void {
    this.writeFile(PLACES_FILE, value);
  }

  /**
   * Each action's rule mark by connection reference (INF-2993): a fresh one
   * whenever its rule or its switch changes, so an Allow for the rest of
   * this task chosen under an older mark has ended. An unreadable file reads
   * as none, which ends every allowance chosen under a mark.
   */
  ruleMarks(): Record<string, Record<string, string>> {
    try {
      return z
        .record(z.string(), z.record(z.string(), z.string()))
        .parse(JSON.parse(readFileSync(join(this.root, "rule-marks.json"), "utf8")));
    } catch {
      return {};
    }
  }

  writeRuleMarks(value: Record<string, Record<string, string>>): void {
    this.writeFile("rule-marks.json", value);
  }

  /**
   * Each action's revision as last seen, with the epoch minted when that
   * revision first appeared (`ActionEpochs`). Undefined when the file is
   * there but unreadable, so nothing is written over what it held.
   */
  actionEpochs(): Record<string, Record<string, { revision: string; epoch: string }>> | undefined {
    let text: string;
    try {
      text = readFileSync(join(this.root, ACTION_EPOCHS_FILE), "utf8");
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ENOENT" ? {} : undefined;
    }
    try {
      return z
        .record(
          z.string(),
          z.record(z.string(), z.strictObject({ revision: z.string(), epoch: z.string() })),
        )
        .parse(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  writeActionEpochs(
    value: Record<string, Record<string, { revision: string; epoch: string }>>,
  ): void {
    this.writeFile(ACTION_EPOCHS_FILE, value);
  }

  /**
   * The actions the person set to Asks you on a connection whose place asks
   * itself (`IntegrationBinding.asksItself`), by connection reference: such
   * an action otherwise starts at Always allowed. A missing file holds none;
   * one that is there but unreadable answers undefined, so every such action
   * asks rather than lose a choice to ask.
   */
  chosenAsks(): Record<string, string[]> | undefined {
    let text: string;
    try {
      text = readFileSync(join(this.root, CHOSEN_ASKS_FILE), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      return undefined;
    }
    try {
      return z.record(z.string(), z.array(z.string())).parse(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  writeChosenAsks(value: Record<string, string[]>): void {
    this.writeFile(CHOSEN_ASKS_FILE, value);
  }

  /**
   * Each connection's standing group rules, by connection reference. An
   * unreadable file reads as none, so every tool no rule of its own allows
   * asks; each connection reads on its own, so one that does not fit loses
   * only itself. An older build never reads this file, so there a tool the
   * server adds asks.
   */
  groupRules(): Record<string, IntegrationGroupRule> {
    let saved: Record<string, unknown>;
    try {
      saved = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(join(this.root, GROUP_RULES_FILE), "utf8")));
    } catch {
      return {};
    }
    const rules: Record<string, IntegrationGroupRule> = {};
    for (const [ref, rule] of Object.entries(saved)) {
      const read = groupRuleSchema.safeParse(rule);
      if (read.success) rules[ref] = read.data;
    }
    return rules;
  }

  writeGroupRules(value: Record<string, IntegrationGroupRule>): void {
    this.writeFile(GROUP_RULES_FILE, value);
  }

  /**
   * Use on (docs/integrations.md, "Use on"): each limited connection's
   * projects, by connection id; a connection it does not name is on
   * All projects. A missing file names none; one that is there but
   * unreadable answers undefined, and the service then serves no work on
   * any connection that takes Use on, since a limit it held could be any.
   * `unread` marks a connection whose limit was lost with an unreadable
   * file and is not yet saved again, so it stays refused while another is
   * saved.
   */
  readUseOn(): Record<string, SavedUseOn> | undefined {
    let text: string;
    try {
      text = readFileSync(join(this.root, USE_ON_FILE), "utf8");
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return {};
      return undefined;
    }
    try {
      return z
        .record(z.string().min(1).max(64), z.union([useOnSchema, z.literal("unread")]))
        .parse(JSON.parse(text));
    } catch {
      return undefined;
    }
  }

  writeUseOn(value: Record<string, SavedUseOn>): void {
    this.writeFile(USE_ON_FILE, value);
  }

  /**
   * The owner's delegated read policy (docs/integrations.md, "Delegated
   * reads"). A missing file is the policy of a fresh data folder: off. One
   * that is there but unreadable reads as off too, with `readable` false, so
   * nothing the person never turned on is ever delegated. A turn-off made
   * over such a file saved its mark beside it (`writeOffOver`); that off and
   * mark stand, and the file reads as unreadable even if it parses again,
   * until the owner's fresh start commits a write, which first keeps a copy.
   */
  readDelegatedReads(): { file: DelegatedReadsFile; readable: boolean } {
    const off = this.offOver();
    const unreadable = { file: { ...NO_DELEGATED_READS, mark: off?.mark ?? "" }, readable: false };
    let text: string;
    try {
      text = readFileSync(join(this.root, DELEGATED_READS_FILE), "utf8");
    } catch (error) {
      const missing = error instanceof Error && "code" in error && error.code === "ENOENT";
      if (!missing) return unreadable;
      // A turn-off saved while the file is gone stands: the mark moved and must not return to the fresh folder's.
      return {
        file: off?.mark === undefined ? NO_DELEGATED_READS : unreadable.file,
        readable: true,
      };
    }
    try {
      const file = delegatedReadsFileSchema.parse(JSON.parse(text));
      return off ? unreadable : { file, readable: true };
    } catch {
      return unreadable;
    }
  }

  /**
   * The turn-off saved beside the policy file, until a fresh start commits.
   * A marker that is there but cannot be read or parsed still counts as a
   * saved off, with no mark of its own, so the state it held is never taken
   * for absence. A fresh start sets the marker aside under a name ending in
   * the new policy's mark (`writeDelegatedReads`): that one still governs
   * until the policy file holds that mark, so an interrupted start leaves the
   * saved off in force and a committed one leaves a leftover that is inert.
   */
  private offOver(): { mark?: string } | undefined {
    const marker = join(this.root, UNREADABLE_OFF_MARK_FILE);
    const own = this.markerAt(marker);
    if (own !== "absent") return own;
    const committed = this.policyMark();
    for (const name of this.heldNames()) {
      if (name.slice(HELD_PREFIX.length) === committed) continue;
      const held = this.markerAt(join(this.root, name));
      if (held !== "absent") return held;
    }
    return undefined;
  }

  private markerAt(path: string): { mark?: string } | "absent" {
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch (error) {
      return error instanceof Error && "code" in error && error.code === "ENOENT" ? "absent" : {};
    }
    try {
      return z.strictObject({ mark: z.string().max(64) }).parse(JSON.parse(text));
    } catch {
      return {};
    }
  }

  /** The mark of the policy file when it parses. */
  private policyMark(): string | undefined {
    try {
      const file = readFileSync(join(this.root, DELEGATED_READS_FILE), "utf8");
      return delegatedReadsFileSchema.parse(JSON.parse(file)).mark;
    } catch {
      return undefined;
    }
  }

  private heldNames(): string[] {
    try {
      return readdirSync(this.root).filter((name) => name.startsWith(HELD_PREFIX));
    } catch {
      return [];
    }
  }

  /**
   * Only `IntegrationsService`, through its policy, writes this file. A file
   * that is there but cannot be read, or was turned off over while it could
   * not be (`writeOffOver`), is the person's only copy of whatever it held,
   * so a write that replaces it (the owner's fresh start: turning on or
   * adding) first keeps a whole copy beside it, owner-only, and throws
   * leaving the bytes as they were when none can be kept.
   */
  writeDelegatedReads(value: DelegatedReadsFile): void {
    const parsed = delegatedReadsFileSchema.parse(value);
    if (!this.readDelegatedReads().readable) this.keepUnreadable();
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, DELEGATED_READS_FILE);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(parsed)}\n`, { mode: 0o600 });
    // Leftovers of committed starts go first, while their mark is still the file's; once this write moves the mark they would no longer read as committed.
    this.dropCommitted();
    // The saved off is set aside before the new policy lands: a refusal leaves the original file and the saved off as they were, and a failed landing puts it back.
    let held: string | undefined;
    try {
      held = this.holdSavedOff(parsed.mark);
      renameSync(temp, file);
    } catch (error) {
      rmSync(temp, { force: true });
      if (held) {
        try {
          renameSync(held, join(this.root, UNREADABLE_OFF_MARK_FILE));
        } catch {
          // The held copy still governs until a policy with its mark lands.
        }
      }
      throw error;
    }
    this.dropHeld(held);
  }

  /** Sets the saved off aside under the mark of the policy about to land; undefined when there is none. */
  private holdSavedOff(mark: string): string | undefined {
    const marker = join(this.root, UNREADABLE_OFF_MARK_FILE);
    const held = `${marker}.held-${mark}`;
    try {
      renameSync(marker, held);
      return held;
    } catch (error) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Removes a set-aside saved off once its replacement is in force; one that stays is inert, since its mark is the file's. */
  private dropHeld(held: string | undefined): void {
    if (!held) return;
    try {
      rmSync(held, { force: true });
    } catch {
      // Inert, and the next write sweeps it.
    }
  }

  private dropCommitted(): void {
    const committed = this.policyMark();
    for (const name of this.heldNames())
      if (name.slice(HELD_PREFIX.length) === committed) this.dropHeld(join(this.root, name));
  }

  /**
   * Turning off over an unreadable file: delegation already reads as off, so
   * the switch's new mark is saved beside it and the bytes stay as they were
   * for the owner's fresh start to keep.
   */
  writeOffOver(mark: string): void {
    this.writeFile(UNREADABLE_OFF_MARK_FILE, { mark });
  }

  private keepUnreadable(): void {
    const file = join(this.root, DELEGATED_READS_FILE);
    try {
      if (!statSync(file).isFile()) return;
    } catch {
      return;
    }
    const temp = join(this.root, `delegated-reads.unreadable.${process.pid}.tmp`);
    try {
      writeFileSync(temp, readFileSync(file), { mode: 0o600 });
      // A link fails when its name is taken, so a kept copy is never overwritten and each lands whole.
      for (let number = 1; number < UNREADABLE_COPIES_MAX; number++) {
        try {
          linkSync(temp, join(this.root, UNREADABLE_COPY(number)));
          return;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        }
      }
      // Once the numbered names run out the last copy is replaced whole, by rename.
      renameSync(temp, join(this.root, UNREADABLE_COPY(UNREADABLE_COPIES_MAX)));
    } finally {
      rmSync(temp, { force: true });
    }
  }

  /** Write whole, never readable by anyone else even mid-write. */
  private writeFile(name: string, value: unknown): void {
    mkdirSync(this.root, { recursive: true, mode: 0o700 });
    const file = join(this.root, name);
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value)}\n`, { mode: 0o600 });
    renameSync(temp, file);
  }
}
