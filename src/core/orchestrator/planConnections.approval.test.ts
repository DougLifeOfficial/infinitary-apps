import { describe, expect, it } from "vitest";
import { fakeCrewTimersEachTest, tick } from "../../../tests/helpers/crewHarness";
import { GUARD, plannerWithPlanCard } from "../../../tests/helpers/planCards";

fakeCrewTimersEachTest();

/**
 * INAF-6 plan, part 2: "a plan part may declare entries approved with the
 * plan". The entries are given only by the captain's kept choice of the plan
 * card's approving button, to the part that declared them, through the
 * supervisor's own start of the plan. Whether a button that does not decline
 * means "build" is the first mate's judgment, which starts the plan or does
 * not; the host holds only the typed fact that the captain chose one.
 */
const DOCS = {
  ...GUARD,
  id: "docs",
  title: "Write the style guide",
  connections: [{ connection: "Work notes", actions: "reads", why: "It reads the house style." }],
};
const DATABASE = { ...GUARD, id: "database", title: "Migrate the database" };

const FACTS = { connection: "mcp-work-notes", actions: [{ name: "read_note", signature: "sig" }] };

async function plan(wired = true, facts: typeof FACTS | null = FACTS) {
  const gave: { taskId: string; connection: string; by: string; approved?: unknown }[] = [];
  const h = await plannerWithPlanCard(
    {
      parts: [DOCS, DATABASE],
      required_actions: [],
      actions: [
        { id: "abandon", label: "Abandon", declines: true },
        { id: "build", label: "Approve and build", default: true },
      ],
    },
    undefined,
    wired
      ? {
          integrations: {
            reach: {
              approvalFacts: () => facts ?? undefined,
              give: (input: { taskId: string; connection: string; by: string }) => {
                gave.push(input);
                return undefined as never;
              },
            },
          } as never,
        }
      : {},
  );
  return { h, gave };
}

describe("a plan part's declared connections under the plan card's answer", () => {
  it("gives only the declaring part's task its connection when the captain chose to build", async () => {
    const { h, gave } = await plan();
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome");
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    const docs = started.filed.find((entry) => entry.id === "docs");
    expect(gave).toMatchObject([{ taskId: docs?.task.id, connection: "Work notes", by: "plan" }]);
    // What the app saw when the card went up travels with the give, for the gate to compare.
    expect(gave[0]?.approved).toEqual(FACTS);
  });

  it("gives nothing, and names it, when what the card showed could not be read", async () => {
    const { h, gave } = await plan(true, null);
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome");
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(gave).toEqual([]);
    expect(started.reachRefused).toEqual([expect.stringContaining("could not be verified")]);
  });

  it("gives nothing again when the start is replayed, so a connection taken back stays taken back", async () => {
    const { h, gave } = await plan();
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome");
    await tick();
    h.supervisor.startPlan(h.taskId);
    expect(gave).toHaveLength(1);
    const again = h.supervisor.startPlan(h.taskId);
    if ("refused" in again) throw new Error(again.refused);
    expect(gave).toHaveLength(1);
  });

  it("gives nothing when the captain's choice was on another offer of the card than the one the declarations were kept for", async () => {
    const { h, gave } = await plan();
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome");
    await tick();
    const offer = h.tasks.get(h.taskId)?.delivery?.requiredActionOffer;
    if (!offer) throw new Error("the plan card kept no offer");
    h.tasks.delivery.recordPermissionRecords(h.taskId, {
      requiredActionOffer: { ...offer, offerId: "an-offer-the-captain-never-chose-on" },
    });
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(gave).toEqual([]);
    expect(started.reachRefused).toEqual([expect.stringContaining("on this offer of it")]);
  });

  it("gives nothing when the captain chose to abandon the plan", async () => {
    const { h, gave } = await plan();
    h.supervisor.cardActions.act(h.plan.id, "abandon", "chrome");
    await tick();
    h.supervisor.startPlan(h.taskId);
    expect(gave).toEqual([]);
  });

  it("gives nothing when the plan card was only acknowledged, never answered", async () => {
    const { h, gave } = await plan();
    h.supervisor.startPlan(h.taskId);
    expect(gave).toEqual([]);
  });

  it("names a declared connection it had no way to give, and still starts the part", async () => {
    const { h } = await plan(false);
    h.supervisor.cardActions.act(h.plan.id, "build", "chrome");
    await tick();
    const started = h.supervisor.startPlan(h.taskId);
    if ("refused" in started) throw new Error(started.refused);
    expect(started.reachRefused).toEqual([
      expect.stringContaining("docs: Work notes was not given"),
    ]);
    expect(started.filed.map((entry) => entry.id)).toEqual(["docs", "database"]);
  });
});
