import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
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

  // The captain's choice on INA-8's review: the saved off stands until the owner's fresh start commits, whatever happens to the file.
  describe("a turn-off made over an unreadable file", () => {
    /** A saved policy that is on and holds a real entry, as the app wrote it. */
    function savedWithEntry(root: string) {
      const { policy } = policyIn(root);
      policy.turnOn();
      policy.add(exact("/repos/acme/api"));
      return readFileSync(join(root, FILE), "utf8");
    }

    /** The file comes back as a restore or an editor would leave it: same bytes, a new file. */
    function restore(root: string, bytes: string) {
      writeFileSync(join(root, "restore.tmp"), bytes, { mode: 0o600 });
      renameSync(join(root, "restore.tmp"), join(root, FILE));
    }

    it("stays off with its mark, unreadable and without entries, when the old file comes back as a new file, across a restart", () => {
      const root = scratchDir("delegated-store-");
      const on = savedWithEntry(root);
      writeFileSync(join(root, FILE), "not json");
      const first = policyIn(root).policy;
      expect(first.turnOff()).toBe(true);
      const mark = first.view().mark;
      restore(root, on);
      for (const policy of [first, policyIn(root).policy]) {
        expect(policy.view()).toMatchObject({ on: false, readable: false, mark, entries: [] });
      }
      expect(readFileSync(join(root, FILE), "utf8")).toBe(on);
    });

    it("keeps a copy of the recovered file, with its entry, before turning on starts fresh", () => {
      const root = scratchDir("delegated-store-");
      const on = savedWithEntry(root);
      writeFileSync(join(root, FILE), "not json");
      policyIn(root).policy.turnOff();
      restore(root, on);
      const restarted = policyIn(root).policy;
      restarted.turnOn();
      expect(readFileSync(join(root, "delegated-reads.unreadable-1.json"), "utf8")).toBe(on);
      expect(restarted.view()).toMatchObject({ on: true, readable: true, entries: [] });
      expect(readdirSync(root).filter((name) => name.includes("off-mark"))).toEqual([]);
    });

    it("keeps a copy of the recovered file before an add replaces it, and refuses the add when none can be kept", () => {
      const root = scratchDir("delegated-store-");
      const on = savedWithEntry(root);
      writeFileSync(join(root, FILE), "not json");
      policyIn(root).policy.turnOff();
      restore(root, on);
      for (let n = 1; n <= 5; n += 1) mkdirSync(join(root, `delegated-reads.unreadable-${n}.json`));
      const { policy } = policyIn(root);
      expect(() => policy.add(exact("/repos/acme/web"))).toThrow();
      expect(readFileSync(join(root, FILE), "utf8")).toBe(on);
      for (let n = 1; n <= 5; n += 1)
        rmSync(join(root, `delegated-reads.unreadable-${n}.json`), { recursive: true });
      policy.add(exact("/repos/acme/web"));
      expect(readFileSync(join(root, "delegated-reads.unreadable-1.json"), "utf8")).toBe(on);
      expect(policy.view().entries.map((entry) => entry.resource)).toEqual([
        { kind: "fields", fields: { path: ["/repos/acme/web"] } },
      ]);
    });

    it.skipIf(process.getuid?.() === 0)(
      "stays off when a file the app could not open reads again",
      () => {
        const root = scratchDir("delegated-store-");
        const on = savedWithEntry(root);
        const file = join(root, FILE);
        chmodSync(file, 0o000);
        const first = policyIn(root).policy;
        expect(first.turnOff()).toBe(true);
        const mark = first.view().mark;
        chmodSync(file, 0o600);
        expect(first.view()).toMatchObject({ on: false, readable: false, mark, entries: [] });
        expect(readFileSync(file, "utf8")).toBe(on);
      },
    );

    /** A store whose next landing of the policy file fails, as an interrupted start would. */
    function failingLanding(store: unknown, times: number) {
      const target = store as { writeFile(name: string, value: unknown): void };
      const real = target.writeFile.bind(target);
      let left = times;
      return vi.spyOn(target, "writeFile").mockImplementation((name, value) => {
        if (name === FILE && left > 0) {
          left -= 1;
          throw new Error("interrupted");
        }
        real(name, value);
      });
    }

    function doorIn(root: string) {
      const { store } = policyIn(root);
      const rows = CONNECTIONS.map((row) => ({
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
      return { door, store, changes };
    }

    it("keeps the original policy and the saved off through repeated interruption of a fresh start, and a retry adopts the saved off, with slots one to four taken", () => {
      const root = scratchDir("delegated-store-");
      const on = savedWithEntry(root);
      writeFileSync(join(root, FILE), "not json");
      const { door, store } = doorIn(root);
      const off = door.turnOff();
      restore(root, on);
      for (let n = 1; n <= 4; n += 1)
        writeFileSync(join(root, `delegated-reads.unreadable-${n}.json`), `older ${n}`);
      const failing = failingLanding(store, 2);
      expect(() => door.turnOn()).toThrow();
      expect(() => door.add(exact("/repos/acme/web"))).toThrow();
      expect(readFileSync(join(root, FILE), "utf8")).toBe(on);
      expect(door.view()).toMatchObject({
        on: false,
        readable: false,
        mark: off.mark,
        entries: [],
      });
      failing.mockRestore();
      const reply = door.turnOn();
      expect(reply).toMatchObject({ on: true, readable: true, entries: [] });
      const reopened = doorIn(root).door.view();
      expect(reopened).toMatchObject({ on: true, readable: true, entries: [] });
      expect(readFileSync(join(root, "delegated-reads.unreadable-5.json"), "utf8")).toBe(on);
    });

    it("lets the saved off stay inert through later writes and a restart when its removal is denied", () => {
      const root = scratchDir("delegated-store-");
      writeFileSync(join(root, FILE), "not json");
      const { door, store, changes } = doorIn(root);
      door.turnOff();
      vi.spyOn(store as unknown as { removeSavedOff(): void }, "removeSavedOff").mockImplementation(
        () => {
          throw new Error("permission denied");
        },
      );
      expect(door.turnOn()).toMatchObject({ on: true, readable: true });
      expect(changes).toHaveLength(2);
      const added = door.add(exact("/repos/acme/api"));
      expect(added.entries).toHaveLength(1);
      const off = door.turnOff();
      expect(off).toMatchObject({ on: false, readable: true });
      expect(readdirSync(root).filter((name) => name.includes("off-mark"))).toHaveLength(1);
      const reopened = doorIn(root).door;
      expect(reopened.view()).toMatchObject({ on: false, readable: true, mark: off.mark });
      expect(reopened.view().entries).toHaveLength(1);
      expect(reopened.turnOn()).toMatchObject({ on: true, readable: true });
    });

    it("keeps the saved off mark while the policy file is missing, across a restart", () => {
      const root = scratchDir("delegated-store-");
      writeFileSync(join(root, FILE), "not json");
      const first = policyIn(root).policy;
      first.turnOff();
      const mark = first.view().mark;
      rmSync(join(root, FILE));
      for (const policy of [first, policyIn(root).policy]) {
        expect(policy.view()).toMatchObject({ on: false, mark, entries: [] });
        expect(policy.turnOff()).toBe(false);
      }
    });

    it("answers from the one policy file it checked, even when the old policy is restored between reads", () => {
      const root = scratchDir("delegated-store-");
      const older = savedWithEntry(scratchDir("delegated-store-"));
      writeFileSync(join(root, FILE), "not json");
      const { policy, store } = policyIn(root);
      policy.turnOff();
      vi.spyOn(store as unknown as { removeSavedOff(): void }, "removeSavedOff").mockImplementation(
        () => {
          throw new Error("permission denied");
        },
      );
      policy.turnOn();
      vi.restoreAllMocks();
      const target = store as unknown as { savedOff(): unknown };
      const real = target.savedOff.bind(target);
      vi.spyOn(target, "savedOff").mockImplementation(() => {
        const saved = real();
        restore(root, older);
        return saved;
      });
      const read = store.readDelegatedReads();
      expect(read.file).toMatchObject({ on: true, entries: [] });
      expect(read.readable).toBe(true);
    });

    it("keeps delegation off when the saved off cannot be read, across a restart", () => {
      const root = scratchDir("delegated-store-");
      const on = savedWithEntry(root);
      writeFileSync(join(root, "delegated-reads.off-mark.json"), "{ not json");
      for (const policy of [policyIn(root).policy, policyIn(root).policy]) {
        expect(policy.view()).toMatchObject({ on: false, readable: false, entries: [] });
      }
      expect(readFileSync(join(root, FILE), "utf8")).toBe(on);
      const fresh = policyIn(root).policy;
      fresh.turnOn();
      expect(readFileSync(join(root, "delegated-reads.unreadable-1.json"), "utf8")).toBe(on);
      expect(policyIn(root).policy.view()).toMatchObject({ on: true, readable: true, entries: [] });
    });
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
