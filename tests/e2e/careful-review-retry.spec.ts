import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { carefulReviewStatus } from "../../src/core/orchestrator/carefulReview";
import { proofUnreadText } from "../../src/core/orchestrator/reportWakes";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { seedTask } from "../../src/core/tasks/seedTask";
import { TaskService } from "../../src/core/tasks/taskService";
import type { TaskView } from "../../src/shared/tasks";
import { noSurfaceProof } from "../helpers/liveValidation";
import { scratchDir } from "../helpers/scratchDirs";
import { seedDelivery } from "../helpers/taskDelivery";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID } from "./mockModels";
import { SPAWN_PROMPT_MARKER, STEER_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { latestServedTurn } from "./providerRequest";
import { startedLine } from "./rails";
import {
  carefulReviewRetry,
  RETRY_ASK,
  RETRY_HELD,
  RETRY_READY,
  RETRY_TITLE,
} from "./scenarios/carefulReviewRetry";

/**
 * A Careful builder's ready report, while a review of its work already
 * stands filed with its start refused, files no second review: the first
 * mate is handed the refused review, starts it, and the same review starts.
 *
 * The refusal itself is seeded: the journey closes the app after the builder
 * has committed, writes the review's record the way the app leaves a refused
 * start (queued, on request, a could-not-start reason), and opens the app
 * again. What the app does about it, from the ready report to the review
 * starting, is the real route, through real git and the stand-in models. The
 * seeded record carries no review brief, so this journey shows which review
 * starts and that no other is filed, not what the review is told: the other
 * journeys of this change show that.
 */

const REPO_NAME = "meterlab";
const USUAL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;
const REFUSED_REASON = "its working copy could not be made";
const SEEDED_REVIEW = "review-seeded-refused";

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

/**
 * `withProof` seeds the builder's live proof unread beside the refused review; the check-back step
 * belongs to the journey without it, since unread proof is the proof reader's row and never held.
 */
async function retryJourney(withProof: boolean): Promise<void> {
  test.setTimeout(240_000);
  const userDataDir = scratchDir("infinitary-careful-review-retry-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repoDir,
    name: REPO_NAME,
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "queue-pr",
  });
  seedHostedOrigins(db, userDataDir);
  new SettingsStore(db).setModelSlots({
    version: 1,
    assignments: { [USUAL]: ["low", "medium", "high", "premium"] },
    seen: [USUAL],
  });
  db.close();
  const env = { ...github.env, ...SHORT_TICK };
  const open = () =>
    launchApp({ withMockProvider: true, scenarios: [carefulReviewRetry], userDataDir, env });

  // 1. The builder starts and commits; the app is closed with it so.
  let launched = await open();
  let builder: TaskView | undefined;
  let head = "";
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 900 });
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${RETRY_TITLE}`);
    await input.press("Enter");
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
            (task) => task.title === RETRY_TITLE,
          ),
        { timeout: 30_000 },
      )
      .toBeDefined();
    builder = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
      (task) => task.title === RETRY_TITLE,
    );
    if (!builder) throw new Error("The builder is not on the board.");
    await expect(startedLine(page, builder.key)).toBeVisible({ timeout: 30_000 });
    const branch = (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id))
      .repo?.branch;
    if (!branch) throw new Error("The started builder has no branch.");
    const tip = git(repoDir, "rev-parse", `refs/heads/${branch}`);
    head = git(
      repoDir,
      "commit-tree",
      `${tip}^{tree}`,
      "-p",
      tip,
      "-m",
      "fix: await the flush before the read",
    );
    git(repoDir, "update-ref", `refs/heads/${branch}`, head, tip);
  } finally {
    await launched.close();
  }
  if (!builder) throw new Error("The builder never started.");

  // 2. The seeded state: a review of that builder whose start was refused.
  const seedDb = openDatabase(userDataDir);
  const tasks = new TaskService({ db: seedDb, strict: true });
  seedTask(tasks, {
    id: SEEDED_REVIEW,
    parentId: builder.id,
    repoId: tasks.get(builder.id)?.repoId ?? null,
    title: "Review: meterlab ship with a refused review",
    status: "queued",
    shape: { kind: "review", kind_source: "host:review" },
  });
  // The builder's recorded live proof at this version waits for a reader beside the refused review.
  if (withProof)
    seedDelivery(tasks, builder.id, {
      validationHead: head,
      liveValidation: { ...noSurfaceProof(head), reviews: [] },
    });
  tasks.starts.returnStart(SEEDED_REVIEW, { kind: "failed", reason: REFUSED_REASON });
  seedDb.close();

  // 3. The app opens again; the builder's ready report meets the refused review.
  launched = await open();
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 900 });
    const input = promptInput(page);
    // A check-back report first: the first mate's crew status says to start the refused review
    // once the builder's work stops, and nothing starts it yet.
    const seededKey = (
      await page.evaluate((id) => window.infinitary.tasks.detail(id), SEEDED_REVIEW)
    ).key;
    if (!withProof) {
      await input.click();
      await input.fill(`${STEER_PROMPT_MARKER}${RETRY_TITLE}: ${RETRY_HELD.steer}`);
      await input.press("Enter");
      const heldWords = JSON.stringify(
        carefulReviewStatus(
          { head },
          { key: seededKey, reason: REFUSED_REASON, waitedMs: 0 },
          true,
        ),
      ).slice(1, -1);
      await expect
        .poll(
          () =>
            (launched.mockProvider?.requestBodies() ?? [])
              .filter((body) => body.includes(FIRSTMATE_PERSONA))
              .some((body) => body.includes(heldWords)),
          { timeout: 90_000 },
        )
        .toBe(true);
      // The check-back report sends no wake naming the review to start, so over a window longer than a
      // first-mate turn the seeded review stays unstarted until the ready report.
      for (let read = 0; read < 20; read += 1) {
        expect(
          (await page.evaluate((id) => window.infinitary.tasks.detail(id), SEEDED_REVIEW))
            .startedAt,
        ).toBeFalsy();
        await page.waitForTimeout(150);
      }
    }

    await input.click();
    await input.fill(`${STEER_PROMPT_MARKER}${RETRY_TITLE}: ${RETRY_READY.steer}`);
    await input.press("Enter");

    // The first mate starts the review the wake names: the seeded review itself is started.
    await expect
      .poll(
        async () =>
          (await page.evaluate((id) => window.infinitary.tasks.detail(id), SEEDED_REVIEW))
            .startedAt,
        { timeout: 90_000 },
      )
      .toBeTruthy();
    // It is the one review there is: no second was filed beside it.
    const reviews = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.filter(
      (task) => task.reviewOf === builder?.id,
    );
    expect(reviews.map((task) => task.id)).toEqual([SEEDED_REVIEW]);

    if (withProof) {
      // The builder's ask reaches the first mate in its own wake, which names neither the unread proof
      // nor the refused review: the one handoff after the version read owns both.
      const proofRun = noSurfaceProof(head).runs[0]?.revision ?? 0;
      const proofLead = proofUnreadText({ run: proofRun, head });
      const askWakes = (launched.mockProvider?.requestBodies() ?? [])
        .filter((body) => body.includes(FIRSTMATE_PERSONA))
        .map((body) => latestServedTurn(body))
        .filter((turn) => turn && turn.toolResults.length === 0)
        .flatMap((turn) => turn?.segments ?? [])
        .map((segment) => segment.body)
        .filter((wake) => wake.includes(RETRY_ASK));
      expect(askWakes.length).toBeGreaterThan(0);
      for (const wake of askWakes) {
        expect(wake).not.toContain(proofLead.slice(0, proofLead.indexOf(",")));
        expect(wake).not.toContain(seededKey);
      }
    }
  } finally {
    await launched.close();
    await github.close();
  }
}

test("a ready report beside a refused review files no second one, and the first mate's start runs that same review", () =>
  retryJourney(false));

test("a ready report with an ask, beside a refused review and unread proof, hands the first mate one handoff and the ask names neither", () =>
  retryJourney(true));
