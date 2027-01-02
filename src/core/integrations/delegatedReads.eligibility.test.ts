import { delegatedEntryRequestSchema } from "@shared/delegatedReads";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  CONNECTIONS,
  DESTRUCTIVE_READ,
  GITHUB_READ,
  GITHUB_WRITE,
  KEY_READ,
  MCP_TEXT_TOOL,
  MCP_TOOL,
  PROJECT,
  policyIn,
  revisionOf,
  SEARCH_READ,
  SQL_READ,
  UNDECLARED_READ,
} from "../../../tests/helpers/delegatedReadsWorld";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import type { IntegrationActionSpec } from "./binding";
import { actionRefusal, actionRevision, inputFields } from "./delegatedEligibility";
import { githubIntegration } from "./providers/github";
import { WHOLE_ACTION } from "./scopes";

/**
 * An entry is refused, in words saying what passes, unless the action
 * declares reads and is not destructive, yields no query or credential, and
 * every free-text input is bound to exact values (INA-6's approved plan,
 * part 2).
 */

const GITHUB = CONNECTIONS[0]?.ref ?? "";
const DESK = CONNECTIONS[1]?.ref ?? "";

function request(connection: string, action: string, resource: unknown, ownerSays?: unknown) {
  return delegatedEntryRequestSchema.parse({
    project: PROJECT,
    connection,
    action,
    revision: revisionOf(connection, action),
    resource,
    ...(ownerSays ? { ownerSays } : {}),
  });
}
const fields = (values: Record<string, unknown[]>) => ({ kind: "fields", fields: values });

function adding(connection: string, action: string, resource: unknown, ownerSays?: unknown) {
  const { policy } = policyIn(scratchDir("delegated-eligibility-"));
  return () => policy.add(request(connection, action, resource, ownerSays));
}

describe("which reads the owner may delegate", () => {
  it("takes a read the kind declares harmless, bound to the exact paths the owner names", () => {
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const entry = policy.add(
      request(GITHUB, GITHUB_READ.name, fields({ path: ["/repos/acme/api/issues"] })),
    );
    expect(entry.resource).toEqual({
      kind: "fields",
      fields: { path: ["/repos/acme/api/issues"] },
    });
  });

  it("takes a read of one place by an example and keeps the scope's key", () => {
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const entry = policy.add(
      request(GITHUB, GITHUB_READ.name, {
        kind: "place",
        example: { path: "/repos/acme/api/pulls/12" },
      }),
    );
    expect(entry.resource).toEqual({
      kind: "place",
      key: "GET /repos/acme/api",
    });
  });

  it.each([
    [
      "an action that changes things",
      GITHUB_WRITE.name,
      fields({ path: ["/x"] }),
      /Pick an action that only reads/,
    ],
    [
      "a read that removes what it reads",
      DESTRUCTIVE_READ.name,
      fields({ queue: ["orders"] }),
      /can destroy data/,
    ],
    [
      "a read that returns a key",
      KEY_READ.name,
      fields({ name: ["deploy"] }),
      /can return a credential/,
    ],
    [
      "a read that takes a statement",
      SQL_READ.name,
      fields({ sql: ["select 1"] }),
      /runs a query the owner did not write/,
    ],
    [
      "a read whose kind declares nothing",
      UNDECLARED_READ.name,
      fields({ team: ["web"] }),
      /does not say whether/,
    ],
  ])("refuses %s, saying what passes", (_what, action, resource, words) => {
    expect(adding(GITHUB, action, resource)).toThrow(words);
  });

  it("refuses a free-text input left open and names it, and takes it once exact", () => {
    expect(adding(GITHUB, SEARCH_READ.name, fields({ notebook: ["work"] }))).toThrow(
      /accepts free text in words\. Give exact values/,
    );
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    expect(
      policy.add(
        request(
          GITHUB,
          SEARCH_READ.name,
          fields({ words: ["invoice"], notebook: ["work", "home"] }),
        ),
      ).resource,
    ).toEqual({ kind: "fields", fields: { words: ["invoice"], notebook: ["work", "home"] } });
  });

  it("refuses an input the action does not take and a non-text value for a text input", () => {
    expect(adding(GITHUB, GITHUB_READ.name, fields({ path: ["/user"], token: ["x"] }))).toThrow(
      /token is not an input of Read from GitHub/,
    );
    expect(adding(GITHUB, GITHUB_READ.name, fields({ path: [7] }))).toThrow(
      /A value for path is not one that input accepts/,
    );
  });

  it("refuses a place for an action whose kind declares none, and an example that is no place", () => {
    expect(
      adding(GITHUB, SEARCH_READ.name, {
        kind: "place",
        example: { words: "a", notebook: "work" },
      }),
    ).toThrow(/cannot be delegated by place/);
    expect(adding(GITHUB, GITHUB_READ.name, { kind: "place", example: { method: "GET" } })).toThrow(
      /example request for Read from GitHub was refused/,
    );
  });

  it("refuses a place that names no single place", () => {
    const whole: IntegrationActionSpec = {
      ...GITHUB_READ,
      input: z.strictObject({ path: z.string() }),
      scope: () => WHOLE_ACTION,
    };
    const { policy } = policyIn(scratchDir("delegated-eligibility-"), {
      rows: [{ ref: GITHUB, id: "github", name: "GitHub · octo", actions: [whole] }],
    });
    expect(() =>
      policy.add({
        ...request(GITHUB, whole.name, { kind: "place", example: { path: "/user" } }),
        revision: actionRevision(whole),
      }),
    ).toThrow(/names no single place/);
  });

  it("refuses a place that leaves a free-text input of the action unplaced", () => {
    const loose: IntegrationActionSpec = {
      ...GITHUB_READ,
      input: z.strictObject({ path: z.string(), note: z.string().optional() }),
      scopeBinds: ["path"],
    };
    const { policy } = policyIn(scratchDir("delegated-eligibility-"), {
      rows: [{ ref: GITHUB, id: "github", name: "GitHub · octo", actions: [loose] }],
    });
    expect(() =>
      policy.add({
        ...request(GITHUB, loose.name, { kind: "place", example: { path: "/repos/a/b" } }),
        revision: actionRevision(loose),
      }),
    ).toThrow(/accepts free text in note/);
  });

  it("asks the owner both questions for an MCP tool and keeps the answers with the entry", () => {
    expect(adding(DESK, MCP_TOOL.name, fields({ number: [41], board: ["support"] }))).toThrow(
      /answer both questions about it first/,
    );
    expect(
      adding(DESK, MCP_TOOL.name, fields({ number: [41], board: ["support"] }), {
        takesStatement: true,
        returnsKey: false,
      }),
    ).toThrow(/takes a statement or returns a key/);
    expect(
      adding(DESK, MCP_TOOL.name, fields({ number: [41], board: ["support"] }), {
        takesStatement: false,
        returnsKey: true,
      }),
    ).toThrow(/takes a statement or returns a key/);
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const entry = policy.add(
      request(DESK, MCP_TOOL.name, fields({ number: [41, 42], board: ["support"] }), {
        takesStatement: false,
        returnsKey: false,
      }),
    );
    expect(entry.ownerSays).toEqual({ takesStatement: false, returnsKey: false });
  });

  it("holds an MCP tool's free text to exact values whatever the owner says of it", () => {
    expect(
      adding(DESK, MCP_TEXT_TOOL.name, fields({}), { takesStatement: false, returnsKey: false }),
    ).toThrow(/accepts free text in words/);
  });

  it("does not delegate a forge's read, which sends any path the sign-in may read", () => {
    const [connection] = githubIntegration({
      signIns: {
        stateOf: () => "ok",
        loginOf: () => "octo",
        checkNow: async () => {},
        signOut: () => {},
      },
      gateway: {} as never,
    }).connections();
    const read = connection?.actions.find((action) => action.name === "read");
    expect(read && actionRefusal(read)).toMatch(
      /does not say whether it returns a query or a credential/,
    );
    expect(read?.scopeBinds).toBeUndefined();
  });

  it("asks exact values for every input of an MCP tool, since its advertised bounds are not enforced", () => {
    expect(
      adding(DESK, MCP_TOOL.name, fields({ number: [41] }), {
        takesStatement: false,
        returnsKey: false,
      }),
    ).toThrow(/accepts free text in board/);
  });

  it("refuses an MCP tool whose schema names no properties", () => {
    const bare: IntegrationActionSpec = { ...MCP_TOOL, schema: { type: "object" } };
    const { policy } = policyIn(scratchDir("delegated-eligibility-"), {
      rows: [{ ref: DESK, id: "mcp", name: "Support desk", actions: [bare] }],
    });
    expect(() =>
      policy.add({
        ...request(DESK, bare.name, fields({}), { takesStatement: false, returnsKey: false }),
        revision: actionRevision(bare),
      }),
    ).toThrow(/inputs of Get a ticket cannot be read/);
  });

  it("refuses a value its input's schema does not admit, and reads only a field's own values", () => {
    const answer = { takesStatement: false, returnsKey: false };
    expect(
      adding(DESK, MCP_TOOL.name, fields({ number: [4.5], board: ["support"] }), answer),
    ).toThrow(/A value for number is not one that input accepts/);
    expect(adding(DESK, MCP_TOOL.name, fields({ number: [41], board: ["other"] }), answer)).toThrow(
      /A value for board is not one that input accepts/,
    );
    const inherited: IntegrationActionSpec = {
      ...MCP_TOOL,
      schema: { type: "object", properties: { toString: { type: "string" } } },
    };
    const { policy } = policyIn(scratchDir("delegated-eligibility-"), {
      rows: [{ ref: DESK, id: "mcp", name: "Support desk", actions: [inherited] }],
    });
    expect(() =>
      policy.add({
        ...request(DESK, inherited.name, fields({}), answer),
        revision: actionRevision(inherited),
      }),
    ).toThrow(/accepts free text in toString/);
  });

  it.each([
    ["a number below its minimum", { type: "integer", minimum: 10 }, 9, false],
    ["a number at its minimum", { type: "integer", minimum: 10 }, 10, true],
    ["a number above its maximum", { type: "integer", maximum: 10 }, 11, false],
    ["a number at its maximum", { type: "integer", maximum: 10 }, 10, true],
    ["a schema of bounds alone", { minLength: 1 }, "x", false],
    ["an empty schema inside oneOf", { oneOf: [{}, { type: "integer" }] }, "x", false],
    [
      "an empty list of alternatives beside a valid match",
      { anyOf: [{ type: "string" }, { oneOf: [] }] },
      "x",
      false,
    ],
    ["a malformed enum", { type: "string", enum: "x" }, "x", false],
    ["a malformed bound", { type: "integer", minimum: "10" }, 3, false],
    ["a malformed length", { type: "string", minLength: "5" }, "x", false],
    ["an unknown type beside a known one", { type: ["string", "object"] }, "x", false],
    [
      "a string under a pattern, which is never run in the home",
      { type: "string", pattern: "^[a-z]+$" },
      "abc",
      false,
    ],
    ["a string of one emoji under a maximum of one", { type: "string", maxLength: 1 }, "😀", true],
    ["a schema that is only a boolean", false, "x", false],
    [
      "a value one alternative admits beside one the check cannot read",
      { oneOf: [{ type: "string" }, { not: { type: "string" } }] },
      "x",
      false,
    ],
    [
      "a number under a multiple the check cannot judge",
      { type: "number", multipleOf: 0.1 },
      0.3,
      false,
    ],
    ["a string past its length", { type: "string", maxLength: 3 }, "abcd", false],
    ["a string short of its length", { type: "string", minLength: 3 }, "ab", false],
    ["a string at its length", { type: "string", minLength: 3 }, "abc", true],
    [
      "a value two alternatives both admit",
      { oneOf: [{ type: "number" }, { type: "integer" }] },
      4,
      false,
    ],
    [
      "a value one alternative admits",
      { oneOf: [{ type: "string" }, { type: "integer" }] },
      4,
      true,
    ],
    [
      "a value under a keyword the check cannot enforce",
      { type: "string", format: "uri" },
      "x",
      false,
    ],
  ])("checks %s as the field's schema does", (_what, schema, value, passes) => {
    const tool: IntegrationActionSpec = {
      ...MCP_TOOL,
      schema: { type: "object", properties: { pick: schema } },
    };
    const { policy } = policyIn(scratchDir("delegated-eligibility-"), {
      rows: [{ ref: DESK, id: "mcp", name: "Support desk", actions: [tool] }],
    });
    const add = () =>
      policy.add({
        ...request(DESK, tool.name, fields({ pick: [value] }), {
          takesStatement: false,
          returnsKey: false,
        }),
        revision: actionRevision(tool),
      });
    if (passes) expect(add).not.toThrow();
    else expect(add).toThrow(/A value for pick is not one that input accepts/);
  });

  it("takes the value type of an enumeration of numbers that declares no type", () => {
    const fieldsOf = inputFields({
      ...MCP_TOOL,
      schema: { type: "object", properties: { page: { enum: [1, 2, 3] } } },
    });
    expect(fieldsOf?.map((one) => one.value)).toEqual(["number"]);
  });

  it("ends a request, and an entry, once the action changed after the form showed it", () => {
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const stale = {
      ...request(GITHUB, GITHUB_READ.name, fields({ path: ["/user"] })),
      revision: "old",
    };
    expect(() => policy.add(stale)).toThrow(/changed after this form showed it/);
    const changed: IntegrationActionSpec = { ...GITHUB_READ, scopeBinds: ["path", "method"] };
    expect(actionRevision(changed)).not.toBe(actionRevision(GITHUB_READ));
    expect(actionRevision({ ...GITHUB_READ, yields: "credential" })).not.toBe(
      actionRevision(GITHUB_READ),
    );
  });

  it("refuses a project, a connection or an action that does not exist, and a repeat", () => {
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const same = request(GITHUB, GITHUB_READ.name, fields({ path: ["/user"] }));
    expect(() => policy.add({ ...same, project: "p-gone" })).toThrow(/That project does not exist/);
    expect(() => policy.add({ ...same, connection: "c-gone" })).toThrow(
      /That connection does not exist/,
    );
    expect(() => policy.add({ ...same, action: "nothing" })).toThrow(/has no action nothing/);
    policy.add(same);
    expect(() => policy.add(same)).toThrow(/That entry already exists/);
  });

  it("lists the same refusal in the form that the request would meet", () => {
    const { policy } = policyIn(scratchDir("delegated-eligibility-"));
    const choices = policy.view().choices;
    for (const action of [GITHUB_WRITE, DESTRUCTIVE_READ, KEY_READ, SQL_READ, UNDECLARED_READ])
      expect(choices.find((one) => one.action === action.name)?.refusal).toContain(action.label);
    expect(choices.find((one) => one.action === GITHUB_READ.name)?.refusal).toBeUndefined();
  });
});
