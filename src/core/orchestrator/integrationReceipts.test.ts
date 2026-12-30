import { placedTaskFolders } from "@shared/work";
import { type IntegrationAsk, WRITE_ASK_CAP } from "@shared/writeAsk";
import { describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  reboot,
  setup,
  tick,
  workComputer,
} from "../../../tests/helpers/crewHarness";
import { nextLaunch } from "../../../tests/helpers/crewRestart";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { CLAUDE_CONTROL_PROFILE } from "../claude/claudeQueryCore";
import { FIRSTMATE_RECIPIENT, InboxStore } from "../storage/inboxStore";
import { INBOX_BACKOFF_MS } from "../storage/laneHolds";
import type { WriteAnswered } from "./deliveryWakes";
import { FINISHED_OPEN_MS } from "./idleLadder";
import { writeAnsweredOnce } from "./integrationAsks";
import { GUIDANCE_MARK_WORDS, renderWake, type TypedWake, withGuidanceMark } from "./wakes";

fakeCrewTimersEachTest();

/**
 * A question a place asked partway through an action keeps a receipt
 * naming what already ran, in the place's own words, so a key its
 * connection holds can be among them. These cases hold the host's own joins
 * of a saved receipt to the integrations' redactor - a card's Not now, a
 * send that throws after the click, a connection replaced while the
 * question waited, a click a stop left untold, and a wake an earlier build
 * queued or handed to another computer - in the recorded outcome, the
 * wake and the first mate's excerpt of it. The receipts are synthetic; the
 * redactor stand-in replaces their one kept key, as the service's does.
 */

const KEY = "ya29.synthetic-kept-key";
const MINI = "mini-device";
const MARK = "[stand-in key]";
const RAN = `Before Google asked, this action already ran Google Drive create_file (id 1sheetLens7-${KEY}), which no answer undoes.`;
/** What already ran, with the key the receipt held replaced by the stand-in's mark. */
const MADE = `Google Drive create_file (id 1sheetLens7-${MARK})`;
const RAN_REDACTED = `Before Google asked, this action already ran ${MADE}, which no answer undoes.`;

const tabs = (id: string, by?: "firstmate"): IntegrationAsk => ({
  id,
  kind: "integration",
  ...(by ? { by } : {}),
  integration: "google",
  connection: "google#1",
  place: "Google",
  action: "create_spreadsheet",
  label: "Make a Google Sheet",
  description: "Makes a Google Sheet with the tabs and rows given.",
  effect: "changes",
  signature: '["Make a Google Sheet","changes"]',
  reason: "Track the lens rentals.",
  input: JSON.stringify({ title: "Lens rental", tabs: ["Lenses"] }),
  confirm: {
    message: "**Update** the spreadsheet Lens rental?",
    options: [{ value: "ALLOW_ONCE", label: "Allow once" }],
    state: '{"tool":"update_spreadsheet"}',
    asker: "Google Sheets",
    ran: RAN,
  },
  at: 2,
});

const integrations = (standing: Set<string> = new Set(["google#1"])) => ({
  forTask: () => ({}) as never,
  standing: { refs: () => standing },
  redactKept: (text: string) => text.split(KEY).join(MARK),
});

/** A task whose crewmate waits on the question's card, and what that crewmate has heard. */
async function waitingTask(send = vi.fn(), standing?: Set<string>) {
  const crewmate = fakeCrewmate();
  const h = setup(crewmate, {
    sendTakenIntegrationAsk: send,
    integrations: integrations(standing),
  });
  // Withdrawing an ask kept for a replaced connection starts once these are set.
  h.supervisor.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
  const { taskId } = await h.supervisor.intake.commission({
    title: "Track lens rentals",
    intent: intentOf("track lens rentals"),
  });
  await tick();
  const ask = tabs("ia-tabs");
  h.tasks.delivery.keepWriteAsk(taskId, ask);
  h.supervisor.integrationAsks.askIntegration(taskId, ask);
  await endTurn(crewmate, taskId, "Google's question waits on the captain.");
  const heard = () =>
    [...crewmate.promptCalls, ...crewmate.steer.mock.calls.map(([text]) => String(text))].join(
      "\n",
    );
  const outcome = () =>
    h.tasks.get(taskId)?.delivery?.writeAsks?.find((kept) => kept.id === ask.id)?.outcome;
  const press = (pick: (action: { declines?: boolean; label: string }) => boolean) => {
    const cardId = `integration-ask-${ask.id}`;
    const card = h.supervisor.cards.get(cardId);
    const action = card?.actions.find(pick);
    h.supervisor.cardActions.act(
      cardId,
      action?.id ?? "",
      "chrome",
      { answers: [] },
      { id: "gesture-0001", offerId: card?.offerId },
    );
  };
  return { h, crewmate, taskId, ask, heard, outcome, press };
}

describe("a saved receipt the host tells again keeps no key", () => {
  it("names what ran, redacted, when the captain says Not now on the task's card", async () => {
    const send = vi.fn();
    const { heard, outcome, press } = await waitingTask(send);

    press((action) => action.declines === true);
    await tick();
    await tick();

    expect(send).not.toHaveBeenCalled();
    expect(outcome()).toEqual({
      kind: "refused",
      why: `The captain chose Not now. Nothing ran. ${RAN_REDACTED}`,
      declined: true,
    });
    expect(heard()).toContain(RAN_REDACTED);
    expect(heard()).not.toContain(KEY);
  });

  it("names what ran, redacted, when the send throws after the captain's click", async () => {
    const send = vi.fn(async () => {
      throw new Error("the record could not be read");
    });
    const { heard, outcome, press } = await waitingTask(send);

    press((action) => action.label === "Allow once");
    await tick();
    await tick();

    expect(send).toHaveBeenCalledTimes(1);
    expect(outcome()).toEqual({
      kind: "unknown",
      why: `the record could not be read. ${RAN_REDACTED}`,
    });
    expect(heard()).toContain(RAN_REDACTED);
    expect(heard()).not.toContain(KEY);
  });

  it("names what ran, redacted, when the first mate's send throws after the click", async () => {
    const h = setup(fakeCrewmate(), {
      sendTakenIntegrationAsk: async () => {
        throw new Error("the record could not be read");
      },
      integrations: integrations(),
    });
    h.supervisor.setFirstmateHooks({
      notifyOp: (wake, origin, ref) => {
        h.inbox.enqueueWake(FIRSTMATE_RECIPIENT, wake, origin, ref);
      },
      retryConverse: vi.fn(),
    });
    const cardId = h.supervisor.integrationAsks.askIntegrationForFirstmate(
      tabs("ia-fm-tabs", "firstmate"),
    );
    const row = h.tasks.capture.openCardTaskFor(cardId);
    const card = h.supervisor.cards.get(cardId);
    const allow = card?.actions.find((action) => action.label === "Allow once");

    h.supervisor.cardActions.act(
      cardId,
      allow?.id ?? "",
      "chrome",
      { answers: [] },
      { id: "gesture-0001", offerId: card?.offerId },
    );
    await tick();
    await tick();

    expect(h.tasks.get(row?.id ?? "")?.delivery?.writeAsks?.[0]?.outcome).toEqual({
      kind: "unknown",
      why: `the record could not be read. ${RAN_REDACTED}`,
    });
    const wakes = h.inbox
      .allFor(FIRSTMATE_RECIPIENT)
      .map((wake) => renderWake(wake))
      .filter((text) => text.includes("ia-fm-tabs"));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toContain(RAN_REDACTED);
    expect(wakes[0]).not.toContain(KEY);
  });

  it("names what ran, redacted, when the connection was replaced while the question waited", async () => {
    const standing = new Set(["google#1"]);
    const { h, heard, outcome } = await waitingTask(vi.fn(), standing);

    standing.delete("google#1");
    standing.add("google#2");
    h.supervisor.integrationAsks.withdrawReplaced();
    await tick();
    await tick();

    expect(outcome()).toEqual({
      kind: "refused",
      why: `Google was removed or replaced since it was asked; ask again. ${RAN_REDACTED}`,
    });
    expect(heard()).toContain(`ask again. ${RAN_REDACTED}`);
    expect(heard()).not.toContain(KEY);
  });

  it("names what ran, redacted, for a click a stop left untold, and in outcomes an earlier build recorded", async () => {
    const { h, taskId, ask } = await waitingTask();
    const earlier: IntegrationAsk = { ...tabs("ia-earlier"), at: 3 };
    // An approval the place answered with a question carrying the receipt.
    const { confirm: _asked, ...plain } = tabs("ia-plain");
    h.tasks.delivery.keepWriteAsk(taskId, earlier);
    h.tasks.delivery.keepWriteAsk(taskId, { ...plain, at: 4 });
    // The click took all three, then the app stopped before anyone heard; an
    // earlier build had recorded two outcomes with the receipt as the place wrote it.
    h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
    h.tasks.delivery.takeWriteAsk(taskId, earlier.id, ask.id);
    h.tasks.delivery.takeWriteAsk(taskId, plain.id, ask.id);
    h.tasks.delivery.recordWriteAskOutcome(taskId, earlier.id, {
      kind: "refused",
      why: `The captain chose Not now. Nothing ran. ${RAN}`,
      declined: true,
    });
    h.tasks.delivery.recordWriteAskOutcome(taskId, plain.id, {
      kind: "refused",
      why: `Google asked the captain to confirm it first, on a new card (ask ia-again). ${RAN} The rest has not run; you hear that ask's outcome once through write-answered.`,
      confirming: "ia-again",
    });

    const crewmate = fakeCrewmate();
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => crewmate,
      {
        sendTakenIntegrationAsk: vi.fn(),
        integrations: integrations(),
      },
    );
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await tick();
    await tick();

    expect(
      h.tasks.get(taskId)?.delivery?.writeAsks?.find((kept) => kept.id === ask.id)?.outcome,
    ).toEqual({
      kind: "unknown",
      why: `The app stopped part way through that click, so this may or may not have run. ${RAN_REDACTED}`,
    });
    const told = [
      ...crewmate.promptCalls,
      ...crewmate.steer.mock.calls.map(([text]) => String(text)),
    ].join("\n");
    expect(told).toContain(`may or may not have run. ${RAN_REDACTED}`);
    expect(told).toContain(`Nothing ran. ${RAN_REDACTED}`);
    expect(told).toContain(`(ask ia-again). ${RAN_REDACTED} The rest has not run`);
    expect(told).not.toContain(KEY);
    await restarted.disposeAll();
  });

  it("names what ran, redacted, in write-answered wakes an earlier build queued that no lane served, once newer asks pushed theirs off the task's list", async () => {
    const { h, taskId, ask } = await waitingTask();
    const earlier: IntegrationAsk = { ...tabs("ia-earlier"), at: 3 };
    h.tasks.delivery.keepWriteAsk(taskId, earlier);
    const cardId = h.supervisor.integrationAsks.askIntegrationForFirstmate(
      tabs("ia-fm-tabs", "firstmate"),
    );
    const row = h.tasks.capture.openCardTaskFor(cardId)?.id ?? "";
    await h.supervisor.disposeAll();
    // An earlier build's click: its outcomes recorded, the press told and one
    // wake queued on each lane with the receipt as the place wrote it, then
    // the app stopped before either lane served them.
    const notNow = `The captain chose Not now. Nothing ran. ${RAN}`;
    const cut = `The app stopped part way through that click, so this may or may not have run. ${RAN}`;
    h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
    h.tasks.delivery.takeWriteAsk(taskId, earlier.id, ask.id);
    h.tasks.delivery.recordWriteAskOutcome(taskId, ask.id, { kind: "refused", why: notNow });
    h.tasks.delivery.recordWriteAskOutcome(taskId, earlier.id, { kind: "unknown", why: cut });
    h.tasks.delivery.pressTold(taskId, ask.id);
    // The crewmate asked to open more pages since: the list keeps its newest
    // asks, so the two answered and told ones leave it while their wake waits.
    for (let n = 0; n < WRITE_ASK_CAP; n++) {
      const url = `https://lens-rentals.example/page-${n}`;
      h.tasks.delivery.keepWriteAsk(taskId, {
        id: `wa-page-${n}`,
        kind: "web",
        url,
        place: "lens-rentals.example",
        at: 10 + n,
      });
    }
    const kept = h.tasks.get(taskId)?.delivery?.writeAsks?.map((one) => one.id);
    expect(kept).not.toContain(ask.id);
    expect(kept).not.toContain(earlier.id);
    const said = { call: "create_spreadsheet", place: "Google" };
    const queued: WriteAnswered = {
      kind: "write-answered",
      ask: ask.id,
      ...said,
      outcome: "refused",
      why: notNow,
      also: [{ ask: earlier.id, ...said, outcome: "unknown", why: cut }],
    };
    const earlierInbox = new InboxStore(h.db);
    earlierInbox.enqueueSteerOnce(taskId, { facts: queued, once: writeAnsweredOnce(ask.id) });
    const fm: WriteAnswered = {
      kind: "write-answered",
      to: "firstmate",
      ask: "ia-fm-tabs",
      ...said,
      outcome: "unknown",
      why: cut,
    };
    earlierInbox.enqueueWake(
      FIRSTMATE_RECIPIENT,
      { facts: fm, once: writeAnsweredOnce("ia-fm-tabs") },
      "agent",
      row,
    );

    const crewmate = fakeCrewmate();
    const send = vi.fn();
    const restarted = reboot(
      { paths: h.paths, db: h.db, workspace: h.workspace },
      async () => crewmate,
      { sendTakenIntegrationAsk: send, integrations: integrations() },
    );
    restarted.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    await restarted.watch.sweepInbox(Date.now());
    await tick();

    expect(send).not.toHaveBeenCalled();
    const told = [
      ...crewmate.promptCalls,
      ...crewmate.steer.mock.calls.map(([text]) => String(text)),
    ].join("\n");
    expect(told).toContain(`Nothing ran. ${RAN_REDACTED}`);
    expect(told).toContain(`may or may not have run. ${RAN_REDACTED}`);
    expect(told.split(`ask ${ask.id} (create_spreadsheet)`)).toHaveLength(2);
    expect(told).not.toContain(KEY);
    // The first mate's lane is not run here; it serves each row as renderWake words it.
    const firstmate = earlierInbox.allFor(FIRSTMATE_RECIPIENT).map((wake) => renderWake(wake));
    expect(firstmate.filter((text) => text.includes(RAN_REDACTED))).toHaveLength(1);
    expect(firstmate.join("\n")).not.toContain(KEY);
    await restarted.disposeAll();
  });

  it("names what ran, redacted, in a write-answered wake an earlier build left in flight to another computer, once that computer catches up", async () => {
    const { h, taskId, ask } = await waitingTask();
    h.tasks.placement.setDevice(taskId, MINI);
    await h.supervisor.disposeAll();
    // An earlier build's click on a task that runs on the Mac mini: its
    // outcome recorded, the press told and its wake handed to that computer,
    // which never took it into a turn before the app stopped.
    const notNow = `The captain chose Not now. Nothing ran. ${RAN}`;
    h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
    h.tasks.delivery.recordWriteAskOutcome(taskId, ask.id, { kind: "refused", why: notNow });
    h.tasks.delivery.pressTold(taskId, ask.id);
    const earlierInbox = new InboxStore(h.db);
    const queued: WriteAnswered = {
      kind: "write-answered",
      ask: ask.id,
      call: "create_spreadsheet",
      place: "Google",
      outcome: "refused",
      why: notNow,
    };
    const row = earlierInbox.enqueueSteerOnce(taskId, {
      facts: queued,
      once: writeAnsweredOnce(ask.id),
    });
    earlierInbox.markDelivered([row]);

    const crewmate = fakeCrewmate();
    const there = scratchDir("infinitary-mini-");
    const factory = {
      backend: "claude" as const,
      controlProfile: CLAUDE_CONTROL_PROFILE,
      open: async () => crewmate,
    };
    const send = vi.fn();
    const { fresh, boot } = nextLaunch(h, crewmate, {
      machines: workComputer(MINI, "Studio Mac mini", {
        factories: () => ({ claude: factory, pi: { ...factory, backend: "pi" as const } }),
        folders: (_machine: string, task: string) => placedTaskFolders(there, task),
      }),
      sendTakenIntegrationAsk: send,
      integrations: integrations(),
    });
    fresh.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    void boot();
    await tick();
    const told = () =>
      [...crewmate.promptCalls, ...crewmate.steer.mock.calls.map(([text]) => String(text))].join(
        "\n",
      );
    expect(told()).toBe("");

    fresh.placedCaughtUp([taskId]);
    await vi.waitFor(() => expect(told()).toContain(ask.id));
    await tick();

    expect(send).not.toHaveBeenCalled();
    expect(told()).toContain(`Nothing ran. ${RAN_REDACTED}`);
    expect(told().split(`ask ${ask.id} (create_spreadsheet)`)).toHaveLength(2);
    expect(told()).not.toContain(KEY);
    await fresh.disposeAll();
  });

  // An earlier build's click while the captain's kept merge approval stood:
  // its wake took the guidance mark as its row was recorded (`withGuidanceMark`).
  it.each([
    ["waiting on its lane at the restart", false],
    ["handed to that computer, once it catches up", true],
  ])(
    "names what ran, redacted, and keeps the guidance mark, in an earlier build's marked write-answered wake for a task on another computer, %s",
    async (_where, handed) => {
      const { h, taskId, ask } = await waitingTask();
      h.tasks.placement.setDevice(taskId, MINI);
      await h.supervisor.disposeAll();
      const notNow = `The captain chose Not now. Nothing ran. ${RAN}`;
      h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
      h.tasks.delivery.recordWriteAskOutcome(taskId, ask.id, { kind: "refused", why: notNow });
      h.tasks.delivery.pressTold(taskId, ask.id);
      const inbox = new InboxStore(h.db);
      const once = writeAnsweredOnce(ask.id);
      const queued: WriteAnswered = {
        kind: "write-answered",
        ask: ask.id,
        call: "create_spreadsheet",
        place: "Google",
        outcome: "refused",
        why: notNow,
      };
      const row = inbox.enqueueSteerOnce(taskId, {
        ...withGuidanceMark({ facts: queued, once }, 7),
        once,
      });
      if (handed) inbox.markDelivered([row]);

      const crewmate = fakeCrewmate();
      const there = scratchDir("infinitary-mini-");
      const factory = {
        backend: "claude" as const,
        controlProfile: CLAUDE_CONTROL_PROFILE,
        open: async () => crewmate,
      };
      const send = vi.fn();
      const { fresh, boot } = nextLaunch(h, crewmate, {
        machines: workComputer(MINI, "Studio Mac mini", {
          factories: () => ({ claude: factory, pi: { ...factory, backend: "pi" as const } }),
          folders: (_machine: string, task: string) => placedTaskFolders(there, task),
        }),
        sendTakenIntegrationAsk: send,
        integrations: integrations(),
      });
      fresh.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
      void boot();
      await tick();
      const told = () =>
        [...crewmate.promptCalls, ...crewmate.steer.mock.calls.map(([text]) => String(text))].join(
          "\n",
        );

      fresh.placedCaughtUp([taskId]);
      await vi.waitFor(() => expect(told()).toContain(ask.id));
      await tick();

      expect(send).not.toHaveBeenCalled();
      expect(crewmate.promptOrders[0]?.startsWith(`rows:${row}`)).toBe(true);
      expect(told()).toContain(`Nothing ran. ${RAN_REDACTED}`);
      expect(told()).toContain(`${GUIDANCE_MARK_WORDS} 7 `);
      expect(told().split(`ask ${ask.id} (create_spreadsheet)`)).toHaveLength(2);
      expect(told()).not.toContain(KEY);
      await fresh.disposeAll();
    },
  );

  it("names what ran, redacted, when a turn another computer carried on with an earlier build's write-answered wake fails before reading it, and the wake goes again", async () => {
    const { h, taskId, ask } = await waitingTask();
    h.tasks.placement.setDevice(taskId, MINI);
    await h.supervisor.disposeAll();
    // An earlier build's click on a task that runs on the Mac mini: its
    // outcome recorded, the press told and its wake handed to a turn there,
    // which still ran when the app stopped.
    const notNow = `The captain chose Not now. Nothing ran. ${RAN}`;
    h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
    h.tasks.delivery.recordWriteAskOutcome(taskId, ask.id, { kind: "refused", why: notNow });
    h.tasks.delivery.pressTold(taskId, ask.id);
    const inbox = new InboxStore(h.db);
    const once = writeAnsweredOnce(ask.id);
    const row = inbox.enqueueSteerOnce(taskId, {
      facts: {
        kind: "write-answered",
        ask: ask.id,
        call: "create_spreadsheet",
        place: "Google",
        outcome: "refused",
        why: notNow,
      },
      once,
    });
    inbox.markDelivered([row]);

    const crewmate = fakeCrewmate();
    const there = scratchDir("infinitary-mini-");
    const factory = {
      backend: "claude" as const,
      controlProfile: CLAUDE_CONTROL_PROFILE,
      open: async () => crewmate,
    };
    const send = vi.fn();
    const { fresh, boot } = nextLaunch(h, crewmate, {
      machines: workComputer(MINI, "Studio Mac mini", {
        factories: () => ({ claude: factory, pi: { ...factory, backend: "pi" as const } }),
        folders: (_machine: string, task: string) => placedTaskFolders(there, task),
      }),
      sendTakenIntegrationAsk: send,
      integrations: integrations(),
    });
    fresh.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    void boot();
    await tick();
    const told = () =>
      [...crewmate.promptCalls, ...crewmate.steer.mock.calls.map(([text]) => String(text))].join(
        "\n",
      );
    // The Mac mini answers that its turn still runs on the wake, and catches up around it.
    await fresh.adoptPlaced(taskId);
    crewmate.emit({ type: "continuation_started", order: `rows:${row}` });
    fresh.placedCaughtUp([taskId]);
    await tick();
    expect(inbox.inFlight(taskId).map((held) => held.id)).toEqual([row]);
    // Its provider fails the turn before its session read the wake.
    crewmate.emit({ type: "turn_failed", taskId, error: "The provider is overloaded." });
    crewmate.emit({ type: "continuation_ended" });
    await tick();
    expect(told()).toBe("");

    // The honest retry: the watch's sweep finds the wake due once its backoff passed.
    await vi.advanceTimersByTimeAsync(INBOX_BACKOFF_MS[0] ?? 0);
    await fresh.watch.sweepTaskLane(taskId, Date.now());
    await vi.waitFor(() => expect(told()).toContain(ask.id));
    await tick();

    expect(send).not.toHaveBeenCalled();
    expect(crewmate.promptCalls).toHaveLength(1);
    // The same row goes again, under the same once-name.
    expect(crewmate.promptOrders[0]?.startsWith(`rows:${row}`)).toBe(true);
    expect(inbox.woken(taskId, once)).toBe(true);
    expect(told()).toContain(`Nothing ran. ${RAN_REDACTED}`);
    expect(told().split(`ask ${ask.id} (create_spreadsheet)`)).toHaveLength(2);
    expect(told()).not.toContain(KEY);
    await fresh.disposeAll();
  });

  it("names what ran, redacted, where the first mate is told of an earlier build's write-answered wake a turn on another computer still holds", async () => {
    const earlier = fakeCrewmate();
    const h = setup(earlier, { integrations: integrations() });
    h.supervisor.setFirstmateHooks({ notifyOp: vi.fn(), retryConverse: vi.fn() });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Track lens rentals",
      intent: intentOf("track lens rentals"),
    });
    await tick();
    await endTurn(earlier, taskId, "The lens rental sheet is made.");
    h.tasks.placement.setDevice(taskId, MINI);
    await h.supervisor.disposeAll();
    // An earlier build's click on a task that runs on the Mac mini, whose
    // crewmate had said its work was finished over an hour before: its
    // outcome recorded, the press told and its wake handed to that computer,
    // where no turn has finished with it.
    const ask = tabs("ia-tabs");
    const notNow = `The captain chose Not now. Nothing ran. ${RAN}`;
    h.tasks.delivery.keepWriteAsk(taskId, ask);
    h.tasks.delivery.takeWriteAsk(taskId, ask.id, ask.id);
    h.tasks.delivery.recordWriteAskOutcome(taskId, ask.id, { kind: "refused", why: notNow });
    h.tasks.delivery.pressTold(taskId, ask.id);
    seedDelivery(h.tasks, taskId, { finishedAt: Date.now() - FINISHED_OPEN_MS - 60_000 });
    const inbox = new InboxStore(h.db);
    const row = inbox.enqueueSteerOnce(taskId, {
      facts: {
        kind: "write-answered",
        ask: ask.id,
        call: "create_spreadsheet",
        place: "Google",
        outcome: "refused",
        why: notNow,
      },
      once: writeAnsweredOnce(ask.id),
    });
    inbox.markDelivered([row]);
    const handed = inbox.get(row)?.facts;

    const crewmate = fakeCrewmate();
    const send = vi.fn();
    const notifyOp = vi.fn();
    const { fresh, boot } = nextLaunch(h, crewmate, {
      machines: workComputer(MINI, "Studio Mac mini"),
      sendTakenIntegrationAsk: send,
      integrations: integrations(),
    });
    fresh.setFirstmateHooks({ notifyOp, retryConverse: vi.fn() });
    // The start's idle pass wakes the first mate about the finished task.
    void boot();
    const woken = () =>
      notifyOp.mock.calls
        .map(([wake]) => wake as TypedWake)
        .filter((wake) => wake.facts.kind === "finished-open")
        .map((wake) => renderWake(wake));
    await vi.waitFor(() => expect(woken()).not.toEqual([]));
    const closed = await fresh.settling.done.close(taskId, {
      why: "finished",
      evidence: "The lens rental sheet is made.",
    });

    for (const told of [...woken(), closed.text]) {
      expect(told).toContain(`message ${row}`);
      expect(told).toContain(`ask ${ask.id} (create_spreadsheet)`);
      expect(told).toContain("Nothing ran. Before Google asked");
      expect(told).toContain(MADE);
      expect(told).not.toContain(KEY);
      expect(told).not.toContain("ya29.");
    }
    expect(closed).toMatchObject({ ok: false });
    // The row its turn was handed is left as it was, and nothing is sent again.
    expect(inbox.inFlight(taskId).map((held) => held.facts)).toEqual([handed]);

    // The first mate drops it as the close goes through: the timeline names it as told.
    const dropped = await fresh.settling.done.close(taskId, {
      why: "finished",
      evidence: "The lens rental sheet is made.",
      dropWaiting: [row],
    });
    expect(dropped).toMatchObject({ ok: true });
    const note = h.tasks
      .timeline(taskId)
      .filter((event) => event.actor === "firstmate" && event.text?.includes("dropped guidance"))
      .map((event) => event.text ?? "");
    expect(note).toHaveLength(1);
    expect(note[0]).toContain(`ask ${ask.id} (create_spreadsheet)`);
    expect(note[0]).toContain("Nothing ran. Before Google asked");
    expect(note[0]).toContain(MADE);
    expect(note[0]).not.toContain(KEY);
    expect(note[0]).not.toContain("ya29.");
    expect(inbox.get(row)).toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(crewmate.promptCalls).toEqual([]);
    await fresh.disposeAll();
  });
});
