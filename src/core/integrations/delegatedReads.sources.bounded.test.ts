import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { CONNECTION_MAX_FRAME_BYTES } from "@shared/connection";
import {
  DELEGATED_DECISIONS_MAX,
  DELEGATED_ENTRIES_MAX,
  DELEGATED_FIELDS_MAX,
  DELEGATED_RESOURCE_BYTES_MAX,
  DELEGATED_VALUE_MAX,
  DELEGATED_VALUES_MAX,
  delegatedEntryRequestSchema,
} from "@shared/delegatedReads";
import { describe, expect, it } from "vitest";
import {
  CONNECTIONS,
  GITHUB_READ,
  PROJECT,
  policyIn,
  revisionOf,
} from "../../../tests/helpers/delegatedReadsWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";

/**
 * Everything the policy takes from outside is bounded (INA-6's approved
 * plan, part 2): the entries it keeps, the fields, values and length of what
 * an entry names, the decisions it records, and what it reads back from a
 * file someone else wrote.
 */

const GITHUB = CONNECTIONS[0]?.ref ?? "";
const read = (values: unknown) => ({
  project: PROJECT,
  connection: GITHUB,
  action: GITHUB_READ.name,
  revision: revisionOf(GITHUB, GITHUB_READ.name),
  resource: { kind: "fields", fields: { path: values } },
});

describe("what the delegated read policy takes in", () => {
  it(`keeps at most ${DELEGATED_ENTRIES_MAX} entries and refuses the next, saying how many`, () => {
    const { policy } = policyIn(scratchDir("delegated-bounded-"));
    for (let n = 0; n < DELEGATED_ENTRIES_MAX; n += 1)
      policy.add(delegatedEntryRequestSchema.parse(read([`/repos/acme/api/issues/${n}`])));
    expect(() =>
      policy.add(delegatedEntryRequestSchema.parse(read(["/repos/acme/api/issues/last"]))),
    ).toThrow(new RegExp(`Entries allowed: ${DELEGATED_ENTRIES_MAX}`));
    expect(policy.view().entries).toHaveLength(DELEGATED_ENTRIES_MAX);
  });

  it(`takes at most ${DELEGATED_VALUES_MAX} values of a field, ${DELEGATED_VALUE_MAX} characters each, and ${DELEGATED_FIELDS_MAX} fields`, () => {
    const paths = (count: number) => Array.from({ length: count }, (_, n) => `/user/${n}`);
    expect(delegatedEntryRequestSchema.safeParse(read(paths(DELEGATED_VALUES_MAX))).success).toBe(
      true,
    );
    expect(
      delegatedEntryRequestSchema.safeParse(read(paths(DELEGATED_VALUES_MAX + 1))).success,
    ).toBe(false);
    expect(delegatedEntryRequestSchema.safeParse(read([])).success).toBe(false);
    expect(
      delegatedEntryRequestSchema.safeParse(read(["/".padEnd(DELEGATED_VALUE_MAX, "a")])).success,
    ).toBe(true);
    expect(
      delegatedEntryRequestSchema.safeParse(read(["/".padEnd(DELEGATED_VALUE_MAX + 1, "a")]))
        .success,
    ).toBe(false);
    const many = (count: number) =>
      Object.fromEntries(Array.from({ length: count }, (_, n) => [`field${n}`, ["x"]]));
    const withFields = (count: number) => ({
      ...read(["/user"]),
      resource: { kind: "fields", fields: many(count) },
    });
    expect(delegatedEntryRequestSchema.safeParse(withFields(DELEGATED_FIELDS_MAX)).success).toBe(
      true,
    );
    expect(
      delegatedEntryRequestSchema.safeParse(withFields(DELEGATED_FIELDS_MAX + 1)).success,
    ).toBe(false);
  });

  it(`keeps one entry's exact values within ${DELEGATED_RESOURCE_BYTES_MAX} characters, so a full policy still fits a link`, () => {
    const long = (count: number) =>
      read(Array.from({ length: count }, (_, n) => `/${n}`.padEnd(DELEGATED_VALUE_MAX, "a")));
    expect(delegatedEntryRequestSchema.safeParse(long(3)).success).toBe(true);
    expect(delegatedEntryRequestSchema.safeParse(long(4)).success).toBe(false);
    const { policy } = policyIn(scratchDir("delegated-bounded-"));
    for (let n = 0; n < DELEGATED_ENTRIES_MAX; n += 1)
      policy.add(
        delegatedEntryRequestSchema.parse({
          ...long(4),
          resource: {
            kind: "fields",
            fields: { path: Array.from({ length: 4 }, (_, v) => `/${n}-${v}`.padEnd(2000, "a")) },
          },
        }),
      );
    expect(JSON.stringify(policy.view()).length).toBeLessThan(CONNECTION_MAX_FRAME_BYTES / 8);
  });

  it(`reads a file holding more than ${DELEGATED_ENTRIES_MAX} entries or ${DELEGATED_DECISIONS_MAX} decisions as unreadable and off`, () => {
    const root = scratchDir("delegated-bounded-");
    const { policy } = policyIn(root);
    policy.turnOn();
    const entry = policy.add(delegatedEntryRequestSchema.parse(read(["/user"])));
    const whole = (extra: object) =>
      writeFileSync(
        join(root, "delegated-reads.json"),
        JSON.stringify({
          version: 1,
          on: true,
          mark: "m",
          entries: [],
          decisions: [],
          ...extra,
        }),
      );
    whole({ entries: Array.from({ length: DELEGATED_ENTRIES_MAX + 1 }, () => entry) });
    expect(policy.view()).toMatchObject({ on: false, readable: false });
    whole({
      decisions: Array.from({ length: DELEGATED_DECISIONS_MAX + 1 }, (_, at) => ({
        at,
        decision: "allowed",
        project: PROJECT,
        integration: "GitHub · octo",
        action: "read",
        reason: "A read of the project's issues.",
      })),
    });
    expect(policy.view()).toMatchObject({ on: false, readable: false });
    whole({});
    expect(policy.view()).toMatchObject({ on: true, readable: true });
  });

  it("reads a file that adds a field of its own as unreadable, so nothing unreviewed is honored", () => {
    const root = scratchDir("delegated-bounded-");
    const { policy } = policyIn(root);
    writeFileSync(
      join(root, "delegated-reads.json"),
      JSON.stringify({
        version: 1,
        on: true,
        mark: "m",
        entries: [],
        decisions: [],
        everything: true,
      }),
    );
    expect(policy.view()).toMatchObject({ on: false, readable: false });
  });
});
