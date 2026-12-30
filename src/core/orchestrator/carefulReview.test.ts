/**
 * Careful work committed with no review open (INF-7116 fix 3): INF-6937's
 * builder reported its Careful fix "committed and ready for the Careful code
 * review" while a notice it had already heard sat on its lane, so the sort
 * filed the report routine and nobody started the review for 31 hours. The
 * host starts no Careful review by itself, so the report wakes the first
 * mate and the crew status names the wait.
 * Each case drives a real CrewSupervisor through the crew harness with a
 * stand-in for what git answers of the task branch, and reads what it sorts,
 * wakes and answers.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  endTurn,
  fakeCrewmate,
  fakeCrewTimersEachTest,
  intentOf,
  setup,
  tick,
} from "../../../tests/helpers/crewHarness";
import {
  codeClearedAt,
  environmentWriteApproved,
  internalUploadAsked,
  noSurfaceProof,
} from "../../../tests/helpers/liveValidation";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { seedDelivery } from "../../../tests/helpers/taskDelivery";
import { seedTask } from "../tasks/seedTask";
import { seedProject } from "../workspace/seedProject";
import type { TaskRuntime } from "./crewRuntime";
import { IDLE_WAKE_MS } from "./idleLadder";
import { ReviewAlreadyOpen, ReviewOfferSuperseded } from "./intakeReviews";
import { carefulUnreviewedText } from "./reportWakes";
import { TaskPlacement } from "./taskPlacement";

fakeCrewTimersEachTest();

const REPORT =
  "Intent: the meter test passes. What changed: the test awaits the flush. Verified: pnpm test. Risk: low. Not done: nothing. The fix is committed and ready for the Careful code review.";
const HEAD = "9c2e4b1a7d3f5e6c8b0a1d2e3f4a5b6c7d8e9f01";
// What a start refused for a spent allowance says (INF-10760's own refusal, its computer unnamed).
const SPENT =
  "This Mac's Claude allowance for hard tasks is spent; it resets 1pm. Signed in there with room: GPT-5.6 Luna, GPT-5.6 Sol.";
const HOUR = 60 * 60 * 1000;
// Later commits on the same branch.
const NEWER = "5d1f0e2c3b4a69788796a5b4c3d2e1f0a9b8c7d6";
const NEWEST = "a3e9c71b2f4d6085e7c1b9a3d5f20e4c8b6a1d97";
const LATEST = "e7b2d94f1a6c3085d2e9b7a4c1f60d38e5b2a917";
// The report wake's words that tell the first mate the app starts the review now.
const START_NOW = "the host is starting its review at that version now";
// The same wake for an exact effect, which the app starts no review for.
const START_NOW_EFFECT = "start its review with review_of at that version";
const HELD = "The app starts no review now: its next report without a check-back starts it.";
// The builder's crew status line while its Careful review is owed at `head`.
const waitingStatus = (head: string) =>
  `waiting for its Careful review: committed at ${head.slice(0, 7)}, no review open and no pass covering it`;
// The same line while its newest report says its work still runs (INF-11989).
const heldStatus = (head: string) =>
  `not ready for its Careful review yet: committed at ${head.slice(0, 7)}, no review open and no pass covering it, but its newest report named a check-back or closed a turn while its work still ran, so its builder is not done with that version; the app starts no review now: its next report without a check-back starts it`;

/** A plain report call, one naming a check-back (with needs_firstmate), or a turn's closing words. */
type Report = "call" | "checkBack" | "checkBackAsk" | "closing";

describe("Careful work committed with no review open", () => {
  /**
   * `hostStarts` lets the app start the review its report owes; without it
   * the app's start is refused, which leaves the state these cases read: a
   * committed version with no review open.
   */
  async function builder({ hostStarts = false }: { hostStarts?: boolean } = {}) {
    const crewmate = fakeCrewmate();
    // A background job of the builder's, as the job registry reports it.
    const job = { running: false };
    const h = setup(crewmate, { hasRunningJobs: () => job.running });
    seedProject(h.db, {
      id: "meterlab",
      name: "Meterlab",
      path: scratchDir("inf-careful-review-"),
      origin: "https://github.com/octo/meterlab.git",
      delivery: "queue-pr",
    });
    const { taskId } = await h.supervisor.intake.commission({
      title: "Fix the meter test",
      intent: intentOf("fix the meter test"),
      repoId: "meterlab",
      shape: { rigor_ask: "reviewed" },
    });
    await tick();
    if (!hostStarts)
      vi.spyOn(h.supervisor.intake, "commissionReview").mockRejectedValue(
        new ReviewOfferSuperseded("the app's start is not under test in this case"),
      );
    // What git answers of the task's branch: commits of its own at `head`.
    const commit = (head = HEAD) => {
      vi.mocked(h.workspace.taskWorkStatus).mockResolvedValue({ dirty: false, unlandedCommits: 1 });
      vi.mocked(h.workspace.branchHead).mockResolvedValue(head);
      return head;
    };
    const report = async () => {
      const onReport = h.specs.at(-1)?.onReport;
      if (!onReport) throw new Error("Missing production report callback");
      await onReport(REPORT, "Committed, ready for its Careful review", {});
      await endTurn(crewmate, taskId);
    };
    const review = () => h.supervisor.facts.crewStatus(taskId)[0]?.review;
    // The first report ends the turn the commission started; each later one needs its own.
    let inTurn = true;
    /**
     * One turn of the builder's, ending in a report of the given kind; it
     * returns the crew status read after its report call counted, before
     * its turn ended.
     */
    const reports = async (
      kind: Report,
      text: string,
      declared: { needsFirstmate?: string } = {},
    ) => {
      if (!inTurn) {
        const turns = crewmate.promptCalls.length;
        await h.supervisor.steer.steerCrewmate(taskId, "Say where the fix stands.");
        await vi.waitFor(() => expect(crewmate.promptCalls).toHaveLength(turns + 1));
      }
      inTurn = false;
      const onReport = h.specs.at(-1)?.onReport;
      if (!onReport) throw new Error("Missing production report callback");
      if (kind === "call") await onReport(text, undefined, declared);
      if (kind === "checkBack" || kind === "checkBackAsk")
        await onReport(text, undefined, {
          checkBack: { minutes: 20, waitingFor: "the meter suite" },
          ...(kind === "checkBackAsk" ? { needsFirstmate: text } : {}),
        });
      const midTurn = review();
      // Closing words are the turn's own text, with no report call.
      job.running = kind === "closing";
      await endTurn(crewmate, taskId, text);
      job.running = false;
      return midTurn;
    };
    const lastSort = () => h.sorts.filter((sort) => sort.taskId === taskId).at(-1);
    const wake = () => h.ops.filter((line) => line.includes(`reported on task ${taskId}`)).at(-1);
    // A review the first mate started whose start was refused, as the host's start leaves it.
    const refusedReview = () => {
      seedTask(h.tasks, {
        id: "review-of-meter",
        parentId: taskId,
        title: "Review: Fix the meter test",
        status: "queued",
        shape: { kind: "review", kind_source: "host:review" },
      });
      h.tasks.starts.returnStart("review-of-meter", { kind: "failed", reason: SPENT });
      return h.tasks.get("review-of-meter")?.key || "review-of-meter";
    };
    return { h, crewmate, taskId, commit, report, reports, lastSort, wake, review, refusedReview };
  }

  it("wakes the first mate with the committed version and names the wait in crew status", async () => {
    const b = await builder();
    const head = b.commit();
    await b.report();
    expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed", verdict: "captain" });
    expect(b.wake()).toContain(carefulUnreviewedText({ head }));
    expect(b.review()).toBe(waitingStatus(head));
  });

  // The app starts the review itself (INF-7's approved plan, part auto-start).
  describe("the app starts the review itself", () => {
    // A routing gate or stand-in left on the prototype would hold the next case at its boundary.
    afterEach(() => vi.restoreAllMocks());

    const reviewsOf = (b: Awaited<ReturnType<typeof builder>>) =>
      b.h.tasks.graph.children(b.taskId).filter((child) => child.shape?.kind === "review");

    it("starts exactly one review on a ready report, and a parallel first-mate ask is told one is open", async () => {
      const b = await builder({ hostStarts: true });
      const head = b.commit();
      await b.report();
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
      expect(b.review()).not.toBe(waitingStatus(head));
      await expect(
        b.h.supervisor.intake.commissionReview(
          { title: "Review: Fix the meter test", intent: intentOf("review it"), behind: true },
          b.taskId,
        ),
      ).rejects.toThrow(/already has a review open/);
      expect(reviewsOf(b)).toHaveLength(1);
    });

    it("briefs the review with the builder's original words", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      await b.report();
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
      expect(reviewsOf(b)[0]?.prompt).toContain("fix the meter test");
    });

    it("starts none while the report names a check-back, then one on the next plain report", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      await b.reports("checkBack", "The flush is awaited; the meter suite still runs.");
      await tick();
      expect(reviewsOf(b)).toHaveLength(0);
      b.commit(NEWER);
      await b.reports("call", REPORT);
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
    });

    // one note, and the first mate handed the start.
    it("notes a refused start once and hands the first mate the review", async () => {
      const b = await builder();
      vi.spyOn(b.h.supervisor.intake, "commissionReview").mockRejectedValue(
        new Error("A standing direction calls for GPT-6.2 Sol to review and says to wait for it."),
      );
      b.commit();
      const ops = b.h.ops.length;
      await b.report();
      await vi.waitFor(() =>
        expect(
          b.h.ops.slice(ops).some((line) => line.includes("could not start the Careful review")),
        ).toBe(true),
      );
      const noted = b.h.tasks
        .timeline(b.taskId)
        .filter((event) => event.text.includes("could not start the Careful review"));
      expect(noted).toHaveLength(1);
      expect(noted[0]?.text).toContain(`version ${HEAD.slice(0, 7)}`);
      expect(
        b.h.ops.filter((line) => line.includes("could not start the Careful review of task")),
      ).toHaveLength(1);
      expect(b.h.events.filter((event) => event.type === "firstmate_note")).toEqual([]);
    });

    it("starts no review for a task a stop sent back to the backlog", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      b.h.tasks.starts.setQueued(b.taskId, "unqueue-task", { actor: "captain" });
      const stopped = vi.spyOn(b.h.supervisor.intake, "commissionReview");
      await b.report();
      await tick();
      expect(stopped).not.toHaveBeenCalled();
      expect(reviewsOf(b)).toHaveLength(0);
    });

    it("starts the review for a ready report that is relayed for a separate ask", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      await b.reports("call", "The meter fix is committed. Please steer the flush owner.", {
        needsFirstmate: "Steer the flush owner.",
      });
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
    });

    /** An exact effect asked at HEAD, which no pass covers: the app starts no review for it. */
    const askEffect = (b: Awaited<ReturnType<typeof builder>>, at = HEAD) =>
      seedDelivery(b.h.tasks, b.taskId, {
        reviewVerdict: "pass",
        reviewSha: NEWER,
        reviewCarrySha: at,
        reviewedAt: Date.now() - HOUR,
        validationHead: at,
        liveValidation: internalUploadAsked(at, Date.now()),
      });
    const ASK = "The upload is asked. Please steer the flush owner.";
    const asks = (b: Awaited<ReturnType<typeof builder>>, from: number) =>
      b.h.ops.slice(from).filter((line) => line.includes("Please steer the flush owner"));
    const handoffs = (b: Awaited<ReturnType<typeof builder>>, from: number) =>
      b.h.ops
        .slice(from)
        .filter((line) => line.includes("[fm-op] task ") && line.includes("Careful work"));

    it("hands the first mate a relayed exact effect's review once, at the version read, and files no child", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      askEffect(b);
      const ops = b.h.ops.length;
      await b.reports("call", ASK, { needsFirstmate: "Steer the flush owner." });
      await tick();
      // One ask, which says nothing of a review; one handoff, which does not echo the ask.
      expect(asks(b, ops)).toHaveLength(1);
      expect(asks(b, ops)[0]).not.toContain("Careful work");
      const owed = handoffs(b, ops);
      expect(owed).toHaveLength(1);
      expect(owed[0]).toContain(START_NOW_EFFECT);
      expect(owed[0]).not.toContain("Please steer the flush owner");
      expect(reviewsOf(b)).toHaveLength(0);
    });

    it("names the version the report read, not an earlier cached one, in a relayed effect's handoff", async () => {
      const b = await builder();
      b.commit();
      await b.reports("call", REPORT);
      b.commit(NEWER);
      askEffect(b, NEWER);
      const ops = b.h.ops.length;
      await b.reports("call", ASK, { needsFirstmate: "Steer the flush owner." });
      const owed = handoffs(b, ops);
      expect(owed).toHaveLength(1);
      expect(owed[0]).toContain(`waits at ${NEWER.slice(0, 7)}`);
      expect(owed[0]).not.toContain(HEAD.slice(0, 7));
    });

    it("hands a relayed ask's refused review to the first mate to start, with no second child", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const key = b.refusedReview();
      vi.advanceTimersByTime(32 * HOUR);
      const ops = b.h.ops.length;
      await b.reports("call", ASK, { needsFirstmate: "Steer the flush owner." });
      await tick();
      const owed = handoffs(b, ops);
      expect(owed).toHaveLength(1);
      expect(owed[0]).toContain(`start ${key} when it can rather than filing another review`);
      expect(reviewsOf(b)).toHaveLength(1);
    });

    it("hands a relayed ask's refused review over once while unread proof coexists, and the ask names neither", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      seedDelivery(b.h.tasks, b.taskId, {
        validationHead: HEAD,
        liveValidation: { ...noSurfaceProof(HEAD), reviews: [] },
      });
      const key = b.refusedReview();
      vi.advanceTimersByTime(32 * HOUR);
      const ops = b.h.ops.length;
      await b.reports("call", ASK, { needsFirstmate: "Steer the flush owner." });
      await tick();
      expect(asks(b, ops)).toHaveLength(1);
      expect(asks(b, ops)[0]).not.toContain("independent reader");
      expect(asks(b, ops)[0]).not.toContain(key);
      expect(handoffs(b, ops)).toHaveLength(1);
      expect(handoffs(b, ops)[0]).toContain(
        `start ${key} when it can rather than filing another review`,
      );
      expect(reviewsOf(b)).toHaveLength(1);
    });

    it("starts nothing when an older sort resumes after a newer report call counted", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const filing = vi
        .spyOn(b.h.supervisor.intake, "commissionReview")
        .mockRejectedValue(new ReviewOfferSuperseded("not under test"));
      await b.report();
      await tick();
      filing.mockClear();
      const sorting = b.h.supervisor["turns"]["sorting"];
      const sortAs = (call: number) =>
        sorting.sortReport(
          { id: b.taskId, title: "Fix the meter test", crewmate: "crewmate 1" } as TaskRuntime,
          REPORT,
          { filed: [], withdrawn: [] },
          undefined,
          call,
        );
      const live = b.h.tasks.turns.reportCallsMade(b.taskId);
      const ops = b.h.ops.length;
      await sortAs(live - 1);
      await tick();
      expect(filing).not.toHaveBeenCalled();
      // The older sort still wakes for its report but directs no review.
      const older = b.h.ops
        .slice(ops)
        .filter((line) => line.includes(`reported on task ${b.taskId}`));
      expect(older).toHaveLength(1);
      expect(older[0]).not.toContain("Careful work");
      await sortAs(live);
      await vi.waitFor(() => expect(filing).toHaveBeenCalledTimes(1));
    });

    it("names one owner for a ready report with unread proof, whoever starts the review", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      seedDelivery(b.h.tasks, b.taskId, {
        validationHead: HEAD,
        liveValidation: { ...noSurfaceProof(HEAD), reviews: [] },
      });
      await b.reports("call", "The meter fix is committed.");
      const plain = b.wake() ?? "";
      expect(plain).toContain("the host is starting its review at that version now");
      expect(plain).not.toContain("independent reader");
      expect(plain.split("review_of")).toHaveLength(2);
    });

    it("names the refused child once for a ready report with unread proof", async () => {
      const b = await builder();
      b.commit();
      seedDelivery(b.h.tasks, b.taskId, {
        validationHead: HEAD,
        liveValidation: { ...noSurfaceProof(HEAD), reviews: [] },
      });
      const key = b.refusedReview();
      vi.advanceTimersByTime(32 * HOUR);
      await b.reports("call", "The meter fix is committed.");
      const wake = b.wake() ?? "";
      expect(wake).not.toContain("independent reader");
      expect(wake.split(`start ${key} when it can`)).toHaveLength(2);
    });

    it("hands the first mate no review and claims no start for a stopped report, then one once it is started", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      askEffect(b);
      b.h.tasks.starts.setQueued(b.taskId, "unqueue-task", { actor: "captain" });
      const ops = b.h.ops.length;
      await b.reports("call", ASK, { needsFirstmate: "Steer the flush owner." });
      await tick();
      expect(asks(b, ops)).toHaveLength(1);
      expect(handoffs(b, ops)).toEqual([]);
      expect(b.h.ops.slice(ops).join("\n")).not.toContain("Careful work");
      expect(reviewsOf(b)).toHaveLength(0);
      // A recorded Start lifts the stop: the next ready report hands the effect's review over once.
      b.h.tasks.starts.leaveBacklog(b.taskId, { actor: "captain" });
      const restarted = b.h.ops.length;
      await b.reports("call", "The upload is asked again. Please steer the flush owner.", {
        needsFirstmate: "Steer the flush owner.",
      });
      await tick();
      expect(handoffs(b, restarted)).toHaveLength(1);
      expect(handoffs(b, restarted)[0]).toContain(`waits at ${HEAD.slice(0, 7)}`);
      expect(reviewsOf(b)).toHaveLength(0);
    });

    // A later report call counts before its report is recorded at its turn's end.
    it("files nothing for the old offer once a later report call counts, then one for the later report", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const routing = holdRouting(1);
      await b.report();
      await vi.waitFor(() => expect(routing.reached()).toBe(1));
      const turns = b.crewmate.promptCalls.length;
      await b.h.supervisor.steer.steerCrewmate(b.taskId, "Say where the fix stands.");
      await vi.waitFor(() => expect(b.crewmate.promptCalls).toHaveLength(turns + 1));
      const onReport = b.h.specs.at(-1)?.onReport;
      if (!onReport) throw new Error("Missing production report callback");
      await onReport(REPORT, undefined, {});
      routing.release();
      await tick();
      expect(reviewsOf(b)).toHaveLength(0);
      expect(startNotes(b)).toEqual([]);
      await endTurn(b.crewmate, b.taskId);
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
    });

    it("names the first mate as the owner of a held exact effect's review, and the app's start of a plain one", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      askEffect(b);
      await b.reports("checkBackAsk", "The upload is asked; the suite still runs.");
      await tick();
      expect(b.wake()).toContain(
        "the app starts none for an exact effect, so you start its review with review_of at that version once its work no longer runs",
      );
      expect(reviewsOf(b)).toHaveLength(0);
    });

    it("leaves a review whose start was refused to the first mate and files no second child", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      b.refusedReview();
      vi.advanceTimersByTime(32 * HOUR);
      await b.report();
      await tick();
      expect(reviewsOf(b)).toHaveLength(1);
      expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed" });
      expect(b.wake()).toContain("could not start");
    });

    // A check-back counts the moment its call is made, and is recorded only when its turn ends.
    it("files no review when a counted check-back's turn is still open, then one on the next ready report", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const routing = holdRouting(1);
      await b.report();
      await vi.waitFor(() => expect(routing.reached()).toBe(1));
      const turns = b.crewmate.promptCalls.length;
      await b.h.supervisor.steer.steerCrewmate(b.taskId, "Say where the fix stands.");
      await vi.waitFor(() => expect(b.crewmate.promptCalls).toHaveLength(turns + 1));
      const onReport = b.h.specs.at(-1)?.onReport;
      if (!onReport) throw new Error("Missing production report callback");
      await onReport("Still running the meter suite.", undefined, {
        checkBack: { minutes: 20, waitingFor: "the meter suite" },
      });
      routing.release();
      await tick();
      expect(reviewsOf(b)).toHaveLength(0);
      await endTurn(b.crewmate, b.taskId);
      expect(reviewsOf(b)).toHaveLength(0);
      await b.reports("call", REPORT);
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
    });

    it("reviews only the version its report named, never a commit made after it", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const intake = b.h.supervisor.intake;
      const original = intake.commissionReview.bind(intake);
      // A newer commit lands between the report and the review's own read of the checkout.
      vi.spyOn(intake, "commissionReview").mockImplementation(async (input, ref) => {
        b.commit(NEWER);
        return original(input, ref);
      });
      const ops = b.h.ops.length;
      await b.report();
      await tick();
      expect(reviewsOf(b)).toHaveLength(0);
      expect(
        b.h.ops.slice(ops).some((line) => line.includes("could not start the Careful review")),
      ).toBe(false);
      // The next report names the newer version, and that one is reviewed.
      await b.reports("call", REPORT);
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
    });

    // both asks pass the open check, then meet at
    // the routing boundary, where only the guard after routing keeps the second out.
    it("files one review when the app's start and the first mate's ask overlap at routing", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const original = TaskPlacement.prototype.routeTask;
      let atBoundary = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(TaskPlacement.prototype, "routeTask").mockImplementation(async function (
        this: TaskPlacement,
        ...args: Parameters<TaskPlacement["routeTask"]>
      ) {
        atBoundary++;
        await gate;
        return original.apply(this, args);
      });
      await b.report();
      await vi.waitFor(() => expect(atBoundary).toBe(1));
      const ask = b.h.supervisor.intake
        .commissionReview(
          { title: "Review: Fix the meter test", intent: intentOf("review it"), behind: true },
          b.taskId,
        )
        .then(
          () => undefined,
          (caught: unknown) => caught,
        );
      await vi.waitFor(() => expect(atBoundary).toBe(2));
      release();
      const refused = await ask;
      await vi.waitFor(() => expect(reviewsOf(b)).toHaveLength(1));
      expect(refused).toBeInstanceOf(ReviewAlreadyOpen);
      expect(String((refused as Error).message)).toMatch(/already has a review open/);
      expect(reviewsOf(b)).toHaveLength(1);
    });

    /** Holds the first `count` routing calls until released, so a later event lands between them and the filing. */
    const holdRouting = (count: number) => {
      const original = TaskPlacement.prototype.routeTask;
      let held = 0;
      let release!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(TaskPlacement.prototype, "routeTask").mockImplementation(async function (
        this: TaskPlacement,
        ...args: Parameters<TaskPlacement["routeTask"]>
      ) {
        if (held++ < count) await gate;
        return original.apply(this, args);
      });
      return { release, reached: () => held };
    };
    const askReview = (b: Awaited<ReturnType<typeof builder>>) =>
      b.h.supervisor.intake.commissionReview(
        { title: "Review: Fix the meter test", intent: intentOf("review it"), behind: true },
        b.taskId,
      );
    const startNotes = (b: Awaited<ReturnType<typeof builder>>) =>
      b.h.tasks
        .timeline(b.taskId)
        .filter((event) => event.text.includes("could not start the Careful review"));

    // a later report at the same commit supersedes the offer.
    it("files no review when a check-back at the same commit arrives while the start is routing", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const routing = holdRouting(1);
      await b.report();
      await vi.waitFor(() => expect(routing.reached()).toBe(1));
      await b.reports("checkBack", "Still running the meter suite.");
      routing.release();
      await tick();
      expect(reviewsOf(b)).toHaveLength(0);
      expect(startNotes(b)).toEqual([]);
    });

    // The other winner of the overlap: the first mate's ask files first and the app's start says nothing.
    it("leaves the app's start silent when the first mate's ask files its review first", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      const routing = holdRouting(1);
      const ops = b.h.ops.length;
      await b.report();
      await vi.waitFor(() => expect(routing.reached()).toBe(1));
      await askReview(b);
      routing.release();
      await tick();
      expect(reviewsOf(b)).toHaveLength(1);
      expect(startNotes(b)).toEqual([]);
      expect(b.h.ops.slice(ops).some((line) => line.includes("could not start the Careful"))).toBe(
        false,
      );
    });

    // a refusal of an offer a stop replaced hands nobody the start.
    it("says nothing of a refusal that arrives after a stop took the offer away", async () => {
      const b = await builder({ hostStarts: true });
      b.commit();
      vi.spyOn(b.h.supervisor.intake, "commissionReview").mockImplementation(async () => {
        b.h.tasks.starts.setQueued(b.taskId, "unqueue-task", { actor: "captain" });
        throw new Error("A standing direction says to wait for the review model.");
      });
      const ops = b.h.ops.length;
      await b.report();
      await tick();
      expect(startNotes(b)).toEqual([]);
      expect(b.h.ops.slice(ops).some((line) => line.includes("could not start the Careful"))).toBe(
        false,
      );
    });

    // The ask's wake reads the version the previous report cached, so it claims no start for it.
    it("makes the relayed ask's wake promise no start for a version an earlier report read", async () => {
      const b = await builder();
      b.commit();
      await b.reports("call", REPORT);
      b.commit(NEWER);
      const ops = b.h.ops.length;
      await b.reports("call", "The meter fix is committed. Please steer the flush owner.", {
        needsFirstmate: "Steer the flush owner.",
      });
      const asked = b.h.ops
        .slice(ops)
        .filter((line) => line.includes("Please steer the flush owner"));
      expect(asked).toHaveLength(1);
      expect(asked[0]).not.toContain(START_NOW);
    });
  });

  it("says nothing of it before the branch holds a commit of its own", async () => {
    const b = await builder();
    // A branch with no commits of its own still names a version: the base it started on.
    vi.mocked(b.h.workspace.branchHead).mockResolvedValue(HEAD);
    await b.report();
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).toBeUndefined();
  });

  it("says nothing of it while a review of the task is open", async () => {
    const b = await builder();
    b.commit();
    seedTask(b.h.tasks, {
      id: "review-of-meter",
      parentId: b.taskId,
      title: "Review: Fix the meter test",
      status: "running",
      shape: { kind: "review", kind_source: "host:review" },
    });
    await b.report();
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).not.toContain("waiting for its Careful review");
  });

  // INF-11397 part 2: INF-10752's review INF-10760 could not start for a
  // spent allowance and counted as open, so nothing woke anyone for 32 hours.
  it("wakes the first mate naming a review whose start was refused, its reason and its wait", async () => {
    const b = await builder();
    b.commit();
    const key = b.refusedReview();
    vi.advanceTimersByTime(32 * HOUR);
    await b.report();
    expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed", verdict: "captain" });
    const wake = b.wake() ?? "";
    expect(wake).toContain(`its review ${key} could not start (${SPENT})`);
    expect(wake).toContain("has waited 1d 8h since its start was first refused");
    expect(wake).toContain(`start ${key} when it can rather than filing another review`);
    expect(wake).not.toContain("start its review with review_of");
    expect(b.review()).toContain(`its review ${key} could not start (${SPENT})`);
  });

  it("wakes the first mate once its builder idles after its review's start was refused", async () => {
    const b = await builder();
    b.commit();
    await b.report();
    const key = b.refusedReview();
    const idleWakes = () => b.h.ops.filter((line) => line.includes('"held": "idle-stall"'));
    const start = Date.now();
    b.h.supervisor.watch.reconcileIdle(start);
    b.h.supervisor.watch.reconcileIdle(start + IDLE_WAKE_MS);
    b.h.supervisor.watch.reconcileIdle(start + IDLE_WAKE_MS + IDLE_WAKE_MS);
    await tick();
    expect(idleWakes()).toHaveLength(1);
    expect(idleWakes()[0]).toContain(`It waits on its review: its review ${key} could not start`);
    expect(idleWakes()[0]).toContain("so the host did not nudge it");
  });

  it("says nothing of it while a review queued normally waits to start", async () => {
    const b = await builder();
    b.commit();
    seedTask(b.h.tasks, {
      id: "review-of-meter",
      parentId: b.taskId,
      title: "Review: Fix the meter test",
      status: "queued",
      startPolicy: "when-ready",
      shape: { kind: "review", kind_source: "host:review" },
    });
    await b.report();
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).not.toContain("waiting for its Careful review");
  });

  it("says nothing of it once a passed review covers the committed version", async () => {
    const b = await builder();
    const head = b.commit();
    seedDelivery(b.h.tasks, b.taskId, { reviewVerdict: "pass", reviewSha: head });
    await b.report();
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).toBe(`review passed at ${head.slice(0, 7)}`);
  });

  it("says nothing of the version its last report read once a later version's review passed", async () => {
    const b = await builder();
    b.commit();
    await b.report();
    // Fix rounds that end in closing text read no version; the review passed at their last one.
    seedDelivery(b.h.tasks, b.taskId, {
      reviewVerdict: "pass",
      reviewSha: "5d1f0e2c3b4a69788796a5b4c3d2e1f0a9b8c7d6",
      reviewedAt: Date.now(),
    });
    expect(b.review()).toBe("review passed at 5d1f0e2");
  });

  it("says nothing of the version its last report read once a review of the task started since", async () => {
    const b = await builder();
    b.commit();
    await b.report();
    seedTask(b.h.tasks, {
      id: "review-of-meter",
      parentId: b.taskId,
      title: "Review: Fix the meter test",
      status: "cancelled",
      shape: { kind: "review", kind_source: "host:review" },
    });
    expect(b.review()).toBeUndefined();
  });

  it("says nothing of it once the captain lowers the task to Default care", async () => {
    const b = await builder();
    b.commit();
    await b.report();
    b.h.tasks.updateFields(b.taskId, { policies: { rigor: "standard" } }, "captain");
    expect(b.review()).toBeUndefined();
  });

  // INF-15068: INF-13705's release branch held no commits of its own, the pass
  // carried from an earlier version covered it, and the internal upload asked
  // there waited for a review that nothing asked the first mate to start.
  const effectStatus = (head: string) =>
    `waiting for its Careful review: exact effect play-internal-020 waiting at ${head.slice(0, 7)}, which only a review at that version clears, and no review open`;
  it.each([
    ["with commits of its own the pass carried to", true],
    ["with no commits of its own, at the version its validation names", false],
  ])("wakes the first mate for an exact effect asked at its version %s", async (_, own) => {
    const b = await builder();
    if (own) b.commit();
    else vi.mocked(b.h.workspace.branchHead).mockResolvedValue(HEAD);
    seedDelivery(b.h.tasks, b.taskId, {
      reviewVerdict: "pass",
      reviewSha: NEWER,
      reviewCarrySha: HEAD,
      reviewedAt: Date.now() - HOUR,
      validationHead: HEAD,
      liveValidation: internalUploadAsked(HEAD, Date.now()),
    });
    await b.report();
    expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed", verdict: "captain" });
    expect(b.wake()).toContain(
      `whose exact effect play-internal-020 waits at ${HEAD.slice(0, 7)} for a review at that version to clear it`,
    );
    expect(b.wake()).toContain(START_NOW_EFFECT);
    expect(b.review()).toBe(effectStatus(HEAD));
  });

  it("says nothing of an exact effect once a review of the task started after it was asked", async () => {
    const b = await builder();
    vi.mocked(b.h.workspace.branchHead).mockResolvedValue(HEAD);
    seedDelivery(b.h.tasks, b.taskId, {
      validationHead: HEAD,
      liveValidation: internalUploadAsked(HEAD, Date.now()),
    });
    vi.advanceTimersByTime(60_000);
    // A review started since, which read the effect and has closed without clearing it.
    seedTask(b.h.tasks, {
      id: "review-of-meter",
      parentId: b.taskId,
      title: "Review: Fix the meter test",
      status: "cancelled",
      shape: { kind: "review", kind_source: "host:review" },
    });
    await b.report();
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).toBeUndefined();
  });

  // INF-16179: an approved write's yes carries to later versions, and it starts at one only once a
  // review of that version clears the code. The pass carried to the new commit records no review
  // there, and the review that cleared the write read only the version before it.
  it("wakes the first mate for a write approved at an earlier version once a commit the pass carried to holds it", async () => {
    const b = await builder();
    b.commit();
    seedDelivery(b.h.tasks, b.taskId, {
      reviewVerdict: "pass",
      reviewSha: NEWER,
      reviewCarrySha: HEAD,
      reviewedAt: Date.now() - HOUR,
      validationHead: HEAD,
      liveValidation: environmentWriteApproved(NEWER, Date.now() - 2 * HOUR),
    });
    await b.report();
    expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed", verdict: "captain" });
    expect(b.wake()).toContain(
      `whose exact effect effect-env-create-1 waits at ${HEAD.slice(0, 7)} for a review at that version to clear it`,
    );
    expect(b.wake()).toContain(START_NOW_EFFECT);
    expect(b.review()).toBe(
      `waiting for its Careful review: exact effect effect-env-create-1 waiting at ${HEAD.slice(0, 7)}, which only a review at that version clears, and no review open`,
    );
  });

  // INF-16179, the review's finding carried-write-review-loop: a review recorded at the version an
  // approved write waits at has read it there, even when it left the write out, so later reports
  // owe no new review until the builder asks again, as an effect asked at that version owes none.
  it("says nothing of a write approved at an earlier version once a review at the version it waits at is recorded", async () => {
    const b = await builder();
    b.commit();
    const approved = environmentWriteApproved(NEWER, Date.now() - 2 * HOUR);
    seedDelivery(b.h.tasks, b.taskId, {
      reviewVerdict: "pass",
      reviewSha: HEAD,
      reviewedAt: Date.now() - HOUR,
      validationHead: HEAD,
      liveValidation: codeClearedAt(approved, HEAD, Date.now() - HOUR, []),
    });
    for (const _ of [1, 2]) {
      await b.reports("call", REPORT);
      expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
      expect(b.review()).toBe(`review passed at ${HEAD.slice(0, 7)}`);
      vi.advanceTimersByTime(60_000);
    }
  });

  // INF-11936: a builder that committed early and reported "tests still
  // running, check back in 20 minutes" woke the first mate to start the
  // review of a version it was not done with. Rule: with no review open,
  // a report wakes the first mate to start the review of the builder's
  // newest committed version exactly when it is a report call naming no
  // check-back, never on one naming a check-back, with or without
  // needs_firstmate, or on a turn's closing words while a job runs; a
  // check-back report that still wakes it says to start no review now.
  // INF-11989: the builder's crew status asks for that review on the same
  // reports, from the moment each report call counts, and otherwise says to
  // start none yet, until the next report.
  // Bounded: every order of up to four steps over a new commit, a
  // check-back report, one that also asks the first mate to act, closing
  // words while a job runs and a plain report, so a new commit can fall
  // between a held report and the next plain one.
  type Step = "commit" | Report;
  const STEPS: Step[] = ["commit", "checkBack", "checkBackAsk", "closing", "call"];
  const orders = (length: number): Step[][] =>
    length === 0
      ? [[]]
      : orders(length - 1).flatMap((rest) => STEPS.map((step) => [...rest, step]));
  const runs = [1, 2, 3, 4].flatMap((length) => orders(length));
  const heads = [HEAD, NEWER, NEWEST, LATEST];

  it(`wakes the first mate to start the review only on a report without a check-back, as its crew status says (${runs.length} orders)`, async () => {
    for (const sequence of runs) {
      const b = await builder();
      let head: string | undefined;
      let commits = 0;
      // The version the newest report call read, and whether the newest report said its work still runs.
      let read: string | undefined;
      let still = false;
      const status = () => (read ? (still ? heldStatus(read) : waitingStatus(read)) : undefined);
      for (const [index, step] of sequence.entries()) {
        const label = `${sequence.join(",")} @${index}`;
        if (step === "commit") {
          head = b.commit(heads[commits++]);
          expect(b.review(), label).toBe(status());
          continue;
        }
        const sorts = b.h.sorts.length;
        const ops = b.h.ops.length;
        const text = `${step} ${index}: the meter fix, as it stands.`;
        if (step !== "closing") read = head;
        still = step !== "call";
        const midTurn = await b.reports(step, text);
        if (step !== "closing") expect(midTurn, `${label} mid-turn`).toBe(status());
        expect(b.review(), label).toBe(status());
        const woke = b.h.ops.slice(ops).filter((line) => line.includes(text));
        const careful = b.h.sorts
          .slice(sorts)
          .filter((sort) => sort.taskId === b.taskId && sort.rule === "careful-unreviewed");
        if (step === "call" && head) {
          expect(careful, label).toHaveLength(1);
          expect(woke, label).toHaveLength(1);
          expect(woke[0], label).toContain(`committed at ${head.slice(0, 7)}`);
          expect(woke[0], label).toContain(START_NOW);
        } else {
          expect(careful, label).toEqual([]);
          for (const line of woke) expect(line, label).not.toContain(START_NOW);
        }
        // Its ask still wakes the first mate, at the turn's end with the held words.
        if (step === "checkBackAsk") {
          expect(woke.length, label).toBeGreaterThan(0);
          if (head) {
            expect(woke.at(-1), label).toContain(`committed at ${head.slice(0, 7)}`);
            expect(woke.at(-1), label).toContain(HELD);
          }
        }
      }
    }
  }, 240_000);

  // A report another row still wakes on, such as needs_firstmate beside its
  // check-back, must not ask the first mate to start the review either.
  it("tells the first mate a check-back report that asks it to act is not ready for its review", async () => {
    const b = await builder();
    b.commit();
    await b.reports("call", REPORT);
    const newer = b.commit(NEWER);
    const ops = b.h.ops.length;
    const text = "The meter fix is committed; please steer the flush owner while my tests run.";
    await b.reports("checkBackAsk", text);
    const woke = b.h.ops.slice(ops).filter((line) => line.includes(text));
    // The mid-turn relay says nothing of the review, since the app's start and the sort wait for
    // the turn's end; that wake says the app starts none while the work runs.
    expect(woke).toHaveLength(2);
    expect(woke[0]).not.toContain("Careful work");
    expect(woke[1]).toContain(`committed at ${newer.slice(0, 7)}`);
    for (const line of woke) expect(line).not.toContain(START_NOW);
    expect(woke[1]).toContain(HELD);
    await b.reports("call", REPORT);
    expect(b.lastSort()).toMatchObject({ rule: "careful-unreviewed", verdict: "captain" });
    expect(b.wake()).toContain(`committed at ${newer.slice(0, 7)}`);
    expect(b.wake()).toContain(START_NOW);
  });

  // INF-11983's F2: row 0d wakes on a check-back report too and asks for the
  // review that reads unread proof, so the same wake must not also say to
  // start no review.
  it("keeps asking for the review that reads unread proof on a check-back report", async () => {
    const b = await builder({ hostStarts: true });
    b.commit();
    seedDelivery(b.h.tasks, b.taskId, {
      validationHead: HEAD,
      liveValidation: { ...noSurfaceProof(HEAD), reviews: [] },
    });
    const text = "Recorded the live validation run; the meter suite still runs.";
    await b.reports("checkBack", text);
    expect(b.lastSort()).toMatchObject({ rule: "proof-unread", verdict: "captain" });
    expect(b.wake()).toContain("waits for an independent reader");
    // The app starts no code review for work that still runs; row 0d's reader is the first mate's.
    expect(b.wake()).not.toContain(START_NOW);
    expect(b.wake()).not.toContain(HELD);
    await tick();
    expect(b.h.tasks.graph.children(b.taskId).filter((c) => c.shape?.kind === "review")).toEqual(
      [],
    );
  });

  // INF-11989: the refused review is named on the held line too, to start
  // once the builder's next report without a check-back wakes the first mate.
  it("names a review whose start was refused on the crew status while a check-back runs", async () => {
    const b = await builder();
    b.commit();
    const key = b.refusedReview();
    await b.reports("checkBack", "The meter suite still runs; I look again in 20 minutes.");
    expect(b.lastSort()?.rule).not.toBe("careful-unreviewed");
    expect(b.review()).toBe(
      `not ready for its Careful review yet: committed at ${HEAD.slice(0, 7)}, no pass covering it, and its review ${key} could not start (${SPENT}), but its newest report named a check-back or closed a turn while its work still ran, so its builder is not done with that version; the app starts no review now: once its work no longer runs, you start ${key}, whose start was refused, rather than filing another review`,
    );
  });
});
