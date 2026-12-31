import { NOTICE_ACCEPTED } from "@shared/integrations";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { startGoogleStandIn } from "../../../tests/helpers/googleStandIn";
import { allowIntegrationReads } from "../../../tests/helpers/integrationApprovals";
import { placedWorldHooks, stops, world } from "../../../tests/helpers/placedWorld";
import { collectEach, keptBy } from "../../../tests/helpers/shellAnswers";
import { renderIntegrationReply } from "../axi/integrationCommands";
import { INTEGRATIONS_COMMAND } from "../integrations";

// A connection pinned to one computer (INAF-6's approved plan, part 5, the
// captain's "A pinned connection answers a task only through that computer's
// work link"): a task that runs on the pinned computer reaches it through the
// real work link, and the same task id through this computer's own channel is
// refused before any rule. Real supervisor, database, paired connection, task
// channel and command process; only Google's servers stand in.
// Integration: real loopback transport, on the placed world's 10 s budget.
vi.setConfig({ testTimeout: 10_000 });
vi.mock("../utilityQos", async (importOriginal) =>
  (await import("../../../tests/helpers/unclampedQos")).unclampedQos(importOriginal),
);
placedWorldHooks({ now: Date.now, reset: () => {} });

const INTEGRATIONS_KEPT = keptBy(INTEGRATIONS_COMMAND, renderIntegrationReply);
const LENA = {
  from: "Lena Ortiz <lena@ortiz-studio.com>",
  subject: "Invoice 2214 for the October shoot",
  text: "Hi Ada,\n\nThe invoice for the October shoot is attached.\n\nThanks,\nLena",
};
const REASON = "Lena asked for an answer about her invoice.";

describe("a connection pinned to the computer that runs a task", () => {
  let entry: string;
  beforeAll(async () => {
    entry = await bundleAxiProcess();
  }, 60_000);

  it("answers the task through that computer's work link and refuses the same task id through this computer's channel", async () => {
    const google = await startGoogleStandIn();
    stops.push(() => google.close());
    const at = await world(undefined, {
      jobs: true,
      taskChannel: entry,
      google: { base: google.base },
    });
    const home = at.home();
    const integrations = home.integrations;
    if (!integrations) throw new Error("The home composes its integrations here.");
    await integrations.signIn("google", NOTICE_ACCEPTED);
    // Always allowed, so only the pin can stop a read.
    allowIntegrationReads(integrations);
    const row = integrations.view().integrations.find((each) => each.kind === "google");
    if (!row) throw new Error("Google is connected here.");
    integrations.configure(row.id, { onlyOn: at.deviceId });

    const id = google.deliver(LENA);
    const answers = collectEach(
      [
        `${INTEGRATIONS_COMMAND} call Google read_message '${JSON.stringify({ id })}' --reason '${REASON}'`,
      ],
      INTEGRATIONS_KEPT,
      "Lena's message is read.",
    );
    await at.start("t-pinned", "Read Lena's message.");
    await expect.poll(() => home.tasks.get("t-pinned")?.outcome).toBe("Lena's message is read.");
    expect(answers[0]?.exit).toBe(0);
    expect(answers[0]?.output).toContain(LENA.subject);
    const reached = google.calls().length;
    expect(reached).toBeGreaterThan(0);

    // The same task id through the home's own channel never reaches Google.
    const refused = await integrations
      .forTask("t-pinned")
      .call("Google", "read_message", { id }, undefined, REASON);
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("is pinned to tasks running on");
    expect(refused.text).toContain("only through that computer's work link");
    expect(google.calls().length).toBe(reached);
  });

  it("runs a kept ask on the click only when it came through the pinned computer's link, and keeps none from the home's channel once pinned", async () => {
    const google = await startGoogleStandIn();
    stops.push(() => google.close());
    const at = await world(undefined, {
      jobs: true,
      taskChannel: entry,
      google: { base: google.base },
    });
    const home = at.home();
    const integrations = home.integrations;
    if (!integrations) throw new Error("The home composes its integrations here.");
    await integrations.signIn("google", NOTICE_ACCEPTED);
    const row = integrations.view().integrations.find((each) => each.kind === "google");
    if (!row) throw new Error("Google is connected here.");
    // Asks you, so the read waits for the captain's click.
    integrations.setRule(row.id, "read_message", false, row.runsRevision);
    const id = google.deliver(LENA);
    // The home's own channel asks for another message, so the stand-in tells the two clicks apart.
    const homeId = google.deliver({ ...LENA, subject: "Invoice 2215 for the November shoot" });
    const call = `${INTEGRATIONS_COMMAND} call Google read_message '${JSON.stringify({ id })}' --reason '${REASON}'`;
    const asked = collectEach([call], INTEGRATIONS_KEPT, "The read waits for the captain.");
    await at.start("t-asked", "Read Lena's message.");
    await expect
      .poll(() => home.tasks.get("t-asked")?.outcome)
      .toBe("The read waits for the captain.");
    // The same task id through this computer's own channel keeps an ask too, before any pin.
    const homeAsk = await integrations
      .forTask("t-asked")
      .call("Google", "read_message", { id: homeId }, undefined, REASON);
    expect(homeAsk.asking).toBeDefined();
    expect(asked[0]?.output).toContain("approval card");
    integrations.configure(row.id, { onlyOn: at.deviceId });

    const cards = home.supervisor.cards.snapshot().filter((card) => card.taskId === "t-asked");
    expect(cards.length).toBeGreaterThan(0);
    const click = () => {
      for (const card of home.supervisor.cards.snapshot().filter((c) => c.taskId === "t-asked"))
        home.supervisor.cardActions.act(card.id, "once", "chrome", undefined, {
          id: `gesture-${card.id}`,
          offerId: card.offerId,
        });
    };
    click();
    const outcomes = () =>
      Object.fromEntries(
        (home.tasks.get("t-asked")?.delivery?.writeAsks ?? []).map((ask) => [
          ask.id,
          ask.outcome?.kind,
        ]),
      );
    await expect.poll(() => Object.values(outcomes()).filter(Boolean).length).toBe(2);
    expect(outcomes()[homeAsk.asking as string]).toBe("refused");
    expect(Object.values(outcomes())).toContain("ran");
    const read = google.calls().map((entry) => JSON.stringify(entry.args));
    expect(read.some((args) => args.includes(id))).toBe(true);
    expect(read.some((args) => args.includes(homeId))).toBe(false);

    // Pinned and still asking, the home's own channel keeps no ask, allowance or card and reaches no provider.
    const record = () => ({
      asks: home.tasks.get("t-asked")?.delivery?.writeAsks ?? [],
      allowances: home.tasks.get("t-asked")?.delivery?.integrationAllowances ?? [],
      cards: home.supervisor.cards.snapshot().filter((card) => card.taskId === "t-asked"),
      provider: google.calls().length,
    });
    const before = record();
    const refused = await integrations
      .forTask("t-asked")
      .call("Google", "read_message", { id: homeId }, undefined, REASON);
    expect(refused.refused).toBe("refused");
    expect(refused.text).toContain("is pinned to tasks running on");
    expect(refused.asking).toBeUndefined();
    expect(record()).toEqual(before);
  });
});
