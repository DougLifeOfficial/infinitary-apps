import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  CONNECTIONS,
  GITHUB_READ,
  KEY_READ,
  MCP_TOOL,
  PROJECT,
  policyIn,
  revisionOf,
} from "../../../tests/helpers/delegatedReadsWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { delegatedReadsViewSchema } from "../../shared/delegatedReads";
import type { IntegrationActionSpec } from "./binding";
import { DelegatedReadsDoor } from "./delegatedDoor";
import { actionRevision } from "./delegatedEligibility";
import type { PolicyRow } from "./delegatedReads";

/**
 * The owner's delegated read policy starts off and is kept whole in one file
 * (INA-6's approved plan, part 2): off until turned on, 0600, written whole,
 * and an unreadable file reads as off.
 */

const FILE = "delegated-reads.json";
const GITHUB = CONNECTIONS[0]?.ref ?? "";

const exact = (path: string) => ({
  project: PROJECT,
  connection: GITHUB,
  action: GITHUB_READ.name,
  revision: revisionOf(GITHUB, GITHUB_READ.name),
  resource: { kind: "fields" as const, fields: { path: [path] } },
});

describe("the delegated read policy's file", () => {
  it("is off, with no entries, before anything is written", () => {
    const { policy } = policyIn(scratchDir("delegated-store-"));
    expect(policy.view()).toMatchObject({ on: false, readable: true, entries: [], decisions: [] });
  });

  it("keeps the switch in a 0600 file inside a 0700 folder and moves its mark on every change", () => {
    const root = join(scratchDir("delegated-store-"), "integrations");
    const { policy } = policyIn(root);
    policy.turnOn();
    const first = policy.view();
    expect(first.on).toBe(true);
    expect(first.mark).not.toBe("");
    expect(statSync(join(root, FILE)).mode & 0o777).toBe(0o600);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(JSON.parse(readFileSync(join(root, FILE), "utf8"))).toMatchObject({
      version: 1,
      on: true,
    });
    expect(policy.turnOff()).toBe(true);
    const off = policy.view();
    expect(off.on).toBe(false);
    expect(off.mark).not.toBe(first.mark);
  });

  it("answers that turning off moved nothing when it was already off and readable", () => {
    const { policy } = policyIn(scratchDir("delegated-store-"));
    expect(policy.turnOff()).toBe(false);
  });

  it("reads as off, unreadable, when the file holds something else, and turning off moves its mark and leaves the bytes", () => {
    const root = scratchDir("delegated-store-");
    writeFileSync(
      join(root, FILE),
      '{"version":1,"on":true,"mark":"x","entries":"all","decisions":[]}',
    );
    const { policy } = policyIn(root);
    const before = policy.view();
    expect(before).toMatchObject({ on: false, readable: false });
    expect(policy.turnOff()).toBe(true);
    const after = policy.view();
    expect(after).toMatchObject({ on: false, readable: false });
    expect(after.mark).not.toBe(before.mark);
    expect(readFileSync(join(root, FILE), "utf8")).toContain('"entries":"all"');
  });

  it("reads as off, unreadable, when the file cannot be read at all", () => {
    const root = scratchDir("delegated-store-");
    // A folder where the file belongs makes the read itself fail, as a file the process may not open does.
    mkdirSync(join(root, FILE));
    const { policy } = policyIn(root);
    expect(policy.view()).toMatchObject({ on: false, readable: false, entries: [] });
  });

  it("keeps an entry across a restart and removes it by its id", () => {
    const root = scratchDir("delegated-store-");
    const { policy } = policyIn(root);
    const entry = policy.add(exact("/repos/acme/api/issues"));
    expect(policyIn(root).policy.view().entries).toEqual([
      expect.objectContaining({ id: entry.id, project: PROJECT, action: "read", live: true }),
    ]);
    policy.remove(entry.id);
    expect(policyIn(root).policy.view().entries).toEqual([]);
  });

  it("keeps the 20 newest decisions and never moves the mark for one", () => {
    const { policy } = policyIn(scratchDir("delegated-store-"));
    policy.turnOn();
    const mark = policy.view().mark;
    for (let n = 1; n <= 25; n += 1)
      policy.record({
        at: n,
        decision: n % 2 ? "allowed" : "denied",
        project: PROJECT,
        integration: "GitHub · octo",
        action: GITHUB_READ.name,
        reason: `Task ${n} reads the project's issues.`,
      });
    const { decisions, mark: after } = policy.view();
    expect(decisions.map((one) => one.at)).toEqual(Array.from({ length: 20 }, (_, i) => 25 - i));
    expect(after).toBe(mark);
  });

  it("marks an entry ended once its action's rule mark or signature no longer holds", () => {
    const root = scratchDir("delegated-store-");
    const marks: Record<string, string> = {};
    const { policy } = policyIn(root, { marks });
    policy.add(exact("/repos/acme/api"));
    expect(policy.view().entries[0]?.live).toBe(true);
    marks[`${GITHUB}/${GITHUB_READ.name}`] = "rule-changed";
    expect(policy.view().entries[0]?.live).toBe(false);
    const changed = policyIn(root, { revised: true });
    expect(changed.policy.view().entries[0]?.live).toBe(false);
  });

  it("answers a valid add and turn-off through the door while an unsupported action is listed", () => {
    const { store } = policyIn(scratchDir("delegated-store-"));
    const rows = [...CONNECTIONS, TWO_WORD_FIELD].map((row) => ({
      ref: row.ref,
      name: row.name,
      connection: { id: row.id, actions: row.actions },
    }));
    const changes: number[] = [];
    const door = new DelegatedReadsDoor(
      { store, now: () => 1_767_000_000_000, projects: () => [PROJECT] },
      { ruleMark: () => "" },
      { rowName: (row) => row.name },
      () => rows,
      () => changes.push(1),
    );
    door.settle(rows);
    const added = door.add(exact("/repos/acme/api"));
    expect(delegatedReadsViewSchema.safeParse(added).success).toBe(true);
    expect(added.entries.map((one) => [one.action, one.live])).toEqual([[GITHUB_READ.name, true]]);
    expect(added.choices.find((one) => one.action === "odd_read")?.refusal).toContain("Odd read");
    door.turnOn();
    const onMark = door.view().mark;
    const off = door.turnOff();
    expect(delegatedReadsViewSchema.safeParse(off).success).toBe(true);
    expect(off).toMatchObject({ on: false, readable: true });
    expect(off.mark).not.toBe(onMark);
    expect(off.entries).toHaveLength(1);
    expect(changes).toHaveLength(3);
  });

  it("lists every action of every connection with why an entry for it would be refused", () => {
    const { policy } = policyIn(scratchDir("delegated-store-"));
    const choices = policy.view().choices;
    expect(choices.find((one) => one.action === GITHUB_READ.name)).not.toHaveProperty("refusal");
    expect(choices.find((one) => one.action === KEY_READ.name)?.refusal).toContain("Show a secret");
    expect(choices.find((one) => one.action === "get_ticket")).toMatchObject({ asksOwner: true });
  });

  // A server's tool schema is the server's own claim: a field name the wire shape refuses must refuse that action, not the whole view.
  const TWO_WORD_FIELD: PolicyRow = {
    ref: "c-77aa0001",
    id: "mcp",
    name: "Odd server",
    actions: [
      {
        ...MCP_TOOL,
        name: "odd_read",
        label: "Odd read",
        schema: { type: "object", properties: { "ticket number": { type: "integer" } } },
        mcpTool: "odd_read",
      },
    ],
  };

  it("refuses an action whose input names cannot be drawn without taking the view down", () => {
    const rows = [...CONNECTIONS, TWO_WORD_FIELD];
    const { policy } = policyIn(scratchDir("delegated-store-"), { rows });
    const view = policy.view();
    expect(delegatedReadsViewSchema.safeParse(view).success).toBe(true);
    expect(view.choices.find((one) => one.action === "odd_read")?.refusal).toContain("Odd read");
    expect(view.choices.find((one) => one.action === GITHUB_READ.name)).not.toHaveProperty(
      "refusal",
    );
    expect(() =>
      policy.add({
        project: PROJECT,
        connection: TWO_WORD_FIELD.ref,
        action: "odd_read",
        revision: actionRevision(TWO_WORD_FIELD.actions[0] as IntegrationActionSpec),
        ownerSays: { takesStatement: false, returnsKey: false },
        resource: { kind: "fields", fields: { "ticket number": [1] } },
      }),
    ).toThrow("The inputs of Odd read cannot be read, so it cannot be delegated.");
    // A supported action still saves and the switch still turns off, each answering a view the contract carries.
    const saved = policy.add(exact("/repos/acme/api"));
    policy.turnOn();
    const onView = policy.view();
    expect(delegatedReadsViewSchema.safeParse(onView).success).toBe(true);
    expect(onView.entries.map((one) => [one.id, one.live])).toEqual([[saved.id, true]]);
    expect(policy.turnOff()).toBe(true);
    const offView = policy.view();
    expect(delegatedReadsViewSchema.safeParse(offView).success).toBe(true);
    expect(offView).toMatchObject({ on: false, readable: true });
    expect(offView.mark).not.toBe(onView.mark);
    expect(offView.entries.map((one) => one.id)).toEqual([saved.id]);
  });

  it("keeps an ended entry as history and still accepts the same read again", () => {
    const root = scratchDir("delegated-store-");
    const marks: Record<string, string> = {};
    const { policy } = policyIn(root, { marks });
    const first = policy.add(exact("/repos/acme/api"));
    marks[`${GITHUB}/${GITHUB_READ.name}`] = "rule-changed";
    expect(policy.view().entries.map((one) => one.live)).toEqual([false]);
    const again = policy.add(exact("/repos/acme/api"));
    expect(again.id).not.toBe(first.id);
    expect(policy.view().entries.map((one) => [one.id, one.live])).toEqual([
      [first.id, false],
      [again.id, true],
    ]);
    expect(() => policy.add(exact("/repos/acme/api"))).toThrow(/already exists/);
  });

  it("copies an unreadable policy file before the first write replaces it, and never over a copy", () => {
    const root = scratchDir("delegated-store-");
    const bad = '{"version":1,"on":true,"mark":"x","entries":"all","decisions":[]}';
    writeFileSync(join(root, FILE), bad);
    const { policy } = policyIn(root);
    policy.turnOn();
    const kept = () => readdirSync(root).filter((name) => name.includes("unreadable"));
    expect(kept()).toEqual(["delegated-reads.unreadable-1.json"]);
    expect(readFileSync(join(root, kept()[0] ?? ""), "utf8")).toBe(bad);
    expect(statSync(join(root, kept()[0] ?? "")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(root, FILE), "utf8"))).toMatchObject({ on: true });
    writeFileSync(join(root, FILE), "not json");
    policyIn(root).policy.turnOn();
    expect(kept()).toEqual([
      "delegated-reads.unreadable-1.json",
      "delegated-reads.unreadable-2.json",
    ]);
    expect(readFileSync(join(root, "delegated-reads.unreadable-1.json"), "utf8")).toBe(bad);
  });

  // The owner's fresh start (turning on, adding) keeps the unreadable bytes or does not happen; turning off never replaces them.
  it("leaves the unreadable file as it was when a fresh start cannot keep its copy", () => {
    const root = scratchDir("delegated-store-");
    const bad = "not json";
    writeFileSync(join(root, FILE), bad);
    // A folder in every copy's place makes keeping a copy fail, as a full disk would.
    for (let n = 1; n <= 5; n += 1) mkdirSync(join(root, `delegated-reads.unreadable-${n}.json`));
    const { policy } = policyIn(root);
    expect(() => policy.turnOn()).toThrow();
    expect(readFileSync(join(root, FILE), "utf8")).toBe(bad);
    expect(policy.view()).toMatchObject({ on: false, readable: false });
  });

  it("saves off with a new mark and the original bytes when no copy can be kept, and a later fresh start keeps them", () => {
    const root = scratchDir("delegated-store-");
    const bad = "not json";
    writeFileSync(join(root, FILE), bad);
    for (let n = 1; n <= 5; n += 1) mkdirSync(join(root, `delegated-reads.unreadable-${n}.json`));
    const { policy } = policyIn(root);
    const before = policy.view().mark;
    expect(policy.turnOff()).toBe(true);
    expect(policy.view().mark).not.toBe(before);
    expect(readFileSync(join(root, FILE), "utf8")).toBe(bad);
    for (let n = 1; n <= 5; n += 1)
      rmSync(join(root, `delegated-reads.unreadable-${n}.json`), { recursive: true });
    policy.turnOn();
    expect(readFileSync(join(root, "delegated-reads.unreadable-1.json"), "utf8")).toBe(bad);
    expect(policy.view()).toMatchObject({ on: true, readable: true });
    expect(readdirSync(root).filter((name) => name.includes("off-mark"))).toEqual([]);
  });

  // A temporary read error (a file the process may not open for a while) must not bring the old On back once the file reads again.
  it.skipIf(process.getuid?.() === 0)(
    "keeps the saved off and its mark when the unreadable file reads again, through a restart, until a write replaces it",
    () => {
      const root = scratchDir("delegated-store-");
      const file = join(root, FILE);
      const on = JSON.stringify({
        version: 1,
        on: true,
        mark: "old-mark",
        entries: [],
        decisions: [],
      });
      writeFileSync(file, on, { mode: 0o600 });
      chmodSync(file, 0o000);
      const first = policyIn(root).policy;
      expect(first.view()).toMatchObject({ on: false, readable: false });
      expect(first.turnOff()).toBe(true);
      const mark = first.view().mark;
      chmodSync(file, 0o600);
      for (const policy of [first, policyIn(root).policy]) {
        expect(policy.view()).toMatchObject({ on: false, readable: true, mark });
      }
      expect(readFileSync(file, "utf8")).toBe(on);
      const restarted = policyIn(root).policy;
      restarted.turnOn();
      expect(restarted.view()).toMatchObject({ on: true, readable: true });
      expect(restarted.view().mark).not.toBe(mark);
    },
  );

  it("ignores a leftover saved off once a write has replaced the file it was made over", () => {
    const root = scratchDir("delegated-store-");
    writeFileSync(join(root, FILE), "not json");
    const { policy } = policyIn(root);
    policy.turnOff();
    const leftover = readFileSync(join(root, "delegated-reads.off-mark.json"), "utf8");
    policy.turnOn();
    writeFileSync(join(root, "delegated-reads.off-mark.json"), leftover);
    expect(policyIn(root).policy.view()).toMatchObject({ on: true, readable: true });
  });

  it("replaces the last copy whole and owner-only once the numbered names run out", () => {
    const root = scratchDir("delegated-store-");
    for (let n = 1; n <= 5; n += 1)
      writeFileSync(join(root, `delegated-reads.unreadable-${n}.json`), `older ${n}`, {
        mode: 0o644,
      });
    writeFileSync(join(root, FILE), "newest bytes");
    policyIn(root).policy.turnOn();
    const last = join(root, "delegated-reads.unreadable-5.json");
    expect(readFileSync(last, "utf8")).toBe("newest bytes");
    expect(statSync(last).mode & 0o777).toBe(0o600);
    expect(readFileSync(join(root, "delegated-reads.unreadable-4.json"), "utf8")).toBe("older 4");
  });

  it("copies nothing when the file was readable or absent", () => {
    const root = scratchDir("delegated-store-");
    const { policy } = policyIn(root);
    policy.turnOn();
    policy.turnOff();
    expect(readdirSync(root).filter((name) => name.includes("unreadable"))).toEqual([]);
  });
});
