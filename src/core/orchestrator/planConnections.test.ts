import { describe, expect, it } from "vitest";
import { IntegrationRefusal } from "../integrations/serviceTypes";
import { giveDeclared, type PlanStartHost } from "./planStarts";

/**
 * INAF-6 plan part 2: "a plan part may declare entries approved with the
 * plan": only the named
 * part's task is given them, before it starts, and its siblings start empty.
 */
function hostOf(
  parts: object[],
  give: (input: { taskId: string; connection: string }) => unknown,
): PlanStartHost {
  return {
    options: {
      tasks: { get: () => ({ delivery: { requiredActionOffer: { chain: { parts } } } }) },
      integrations: { reach: { give } },
    },
  } as unknown as PlanStartHost;
}
const APPROVED = { connection: "ref", actions: [] };
const filed = ["docs", "database"].map((id) => ({
  id,
  kind: "part" as const,
  waits: [],
  task: { id: `task-${id}` },
})) as unknown as Parameters<typeof giveDeclared>[2];

describe("a plan part's declared connections", () => {
  it("gives only the declaring part's task what it declared, as the plan", () => {
    const gave: unknown[] = [];
    const refused = giveDeclared(
      hostOf(
        [
          {
            id: "docs",
            connections: [
              {
                connection: "Work notes",
                actions: "reads",
                why: "It reads the style guide.",
                approved: APPROVED,
              },
            ],
          },
          { id: "database" },
        ],
        (input) => gave.push(input),
      ),
      "plan-1",
      filed,
      true,
    );
    expect(refused).toEqual([]);
    expect(gave).toEqual([
      {
        taskId: "task-docs",
        connection: "Work notes",
        actions: "reads",
        by: "plan",
        why: "It reads the style guide.",
        approved: APPROVED,
      },
    ]);
  });

  it("names a refused declaration and still gives the rest", () => {
    const gave: string[] = [];
    const refused = giveDeclared(
      hostOf(
        [
          {
            id: "docs",
            connections: [
              { connection: "Calendar", actions: "all", why: "It books.", approved: APPROVED },
              { connection: "Work notes", actions: "reads", why: "It reads.", approved: APPROVED },
            ],
          },
        ],
        (input) => {
          if (input.connection === "Calendar")
            throw new IntegrationRefusal("Calendar is not limited to tasks given it.");
          gave.push(input.connection);
        },
      ),
      "plan-1",
      filed,
      true,
    );
    expect(refused).toEqual(["docs: Calendar is not limited to tasks given it."]);
    expect(gave).toEqual(["Work notes"]);
  });

  it("gives nothing for a declaration the card never recorded facts for, and names it", () => {
    const gave: string[] = [];
    const refused = giveDeclared(
      hostOf(
        [
          {
            id: "docs",
            connections: [{ connection: "Work notes", actions: "reads", why: "It reads." }],
          },
        ],
        (input) => gave.push(input.connection),
      ),
      "plan-1",
      filed,
      true,
    );
    expect(gave).toEqual([]);
    expect(refused).toEqual([expect.stringContaining("could not be verified")]);
  });
});
