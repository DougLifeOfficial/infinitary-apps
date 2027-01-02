import { execFileSync } from "node:child_process";
import { expect, test } from "@playwright/test";
import { carefulReviewStatus } from "../../src/core/orchestrator/carefulReview";
import { carefulUnreviewedText } from "../../src/core/orchestrator/reportWakes";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import { TaskService } from "../../src/core/tasks/taskService";
import type { TaskView } from "../../src/shared/tasks";
import { internalUpload, internalUploadAsked } from "../helpers/liveValidation";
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
import { expandDock, nowFrame, nowRowGroup, openGroup, restOnRow, startedLine } from "./rails";
import {
  carefulReviewStart,
  FIRST_READY,
  HELD_READY,
  SECOND_READY,
  START_ASK,
  START_TITLE,
} from "./scenarios/carefulReviewStart";
import { focusOn } from "./windowKeys";

/**
 * A Careful builder's committed version owes a review for an exact effect it
 * asked (seeded, as the retry journey seeds its refused review). The builder
 * declares its own stop in its ready report, which hands the first mate no
 * review. After the captain's Start, the next
 * ready report hands the first mate that review once, at the committed
 * version, and the app files no review of its own for an exact effect.
 *
 * Stand-ins: the models (the mock provider) and GitHub. The Start is the
 * Tasks panel's own button.
 */

const USUAL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

test("a stopped ready report hands the first mate no review, and after the captain's Start the next one hands over the effect's review once", async () => {
  test.setTimeout(300_000);
  const userDataDir = scratchDir("infinitary-careful-review-start-");
  const { repoDir } = seedRepo(userDataDir);
  const github = await startGitHubStub();
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repoDir,
    name: "meterlab",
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
    launchApp({ withMockProvider: true, scenarios: [carefulReviewStart], userDataDir, env });

  // 1. The builder starts and commits; the app is closed with it so.
  let launched = await open();
  let builder: TaskView | undefined;
  let head = "";
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 900 });
    const input = promptInput(page);
    await input.click();
    await input.fill(`${SPAWN_PROMPT_MARKER} ${START_TITLE}`);
    await input.press("Enter");
    await expect
      .poll(
        async () =>
          (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
            (task) => task.title === START_TITLE,
          ),
        { timeout: 30_000 },
      )
      .toBeDefined();
    builder = (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(
      (task) => task.title === START_TITLE,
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
    // 2. The effect's ask: a review passed at an earlier version, the exact effect asked at this one.
    await launched.close();
    const seedDb = openDatabase(userDataDir);
    seedDelivery(new TaskService({ db: seedDb, strict: true }), builder.id, {
      reviewVerdict: "pass",
      reviewSha: tip,
      reviewCarrySha: head,
      reviewedAt: Date.now() - 3_600_000,
      validationHead: head,
      liveValidation: internalUploadAsked(head, Date.now()),
    });
    seedDb.close();
  } catch (error) {
    await launched.close();
    await github.close();
    throw error;
  }
  if (!builder) throw new Error("The builder never started.");
  const builderId = builder.id;
  const builderKey = builder.key;

  // The handoff the first mate is given, composed from the same words the host serves.
  const owed = carefulUnreviewedText({ head, effects: [internalUpload(head).id] });
  const handoffs = (): number =>
    (launched.mockProvider?.requestBodies() ?? [])
      .filter((body) => body.includes(FIRSTMATE_PERSONA))
      .map((body) => latestServedTurn(body))
      .filter((turn) => turn && turn.toolResults.length === 0)
      .flatMap((turn) => turn?.segments ?? [])
      .filter((segment) => segment.body.includes(owed)).length;
  const reviews = async (): Promise<TaskView[]> =>
    (await launched.page.evaluate(() => window.infinitary.tasks.board())).tasks.filter(
      (task) => task.reviewOf === builderId,
    );
  const say = async (text: string): Promise<void> => {
    const input = promptInput(launched.page);
    await input.click();
    await input.fill(text);
    await input.press("Enter");
  };

  launched = await open();
  try {
    const { page } = launched;
    await resizeWindow(launched.app, page, { width: 1280, height: 900 });

    // 3. The first ready report declares the builder's stop and carries an ask for the first mate.
    await say(`${STEER_PROMPT_MARKER}${START_TITLE}: ${FIRST_READY.steer}`);
    await expect
      .poll(
        () =>
          (launched.mockProvider?.requestBodies() ?? []).some((body) =>
            body.includes(FIRST_READY.report),
          ),
        { timeout: 60_000 },
      )
      .toBe(true);
    await expandDock(page, "now");
    await openGroup(page, "backlog");
    await expect.poll(() => nowRowGroup(page, builderKey), { timeout: 30_000 }).toBe("backlog");
    // The ask reached the first mate, and it was handed no review while the builder stands stopped.
    await expect
      .poll(
        () =>
          (launched.mockProvider?.requestBodies() ?? []).filter(
            (body) => body.includes(FIRSTMATE_PERSONA) && body.includes("Steer the flush owner"),
          ).length,
        { timeout: 60_000 },
      )
      .toBeGreaterThan(0);
    await page.waitForTimeout(3_000);
    expect(handoffs()).toBe(0);
    expect(await reviews()).toHaveLength(0);

    // 4. The captain starts it, and its next ready report hands the review over once.
    await restOnRow(page, builderKey);
    const start = nowFrame(page).locator(`[data-now-start="${builderId}"]`);
    await focusOn(start);
    await start.evaluate((button) => (button as HTMLElement).click());
    await expect.poll(() => nowRowGroup(page, builderKey), { timeout: 60_000 }).toBe("working");
    await say(`${STEER_PROMPT_MARKER}${START_TITLE}: ${SECOND_READY.steer}`);
    await expect.poll(handoffs, { timeout: 90_000 }).toBe(1);
    await page.waitForTimeout(3_000);
    expect(handoffs()).toBe(1);
    expect(await reviews()).toHaveLength(0);

    // A check-back report while the effect's review is owed: the first mate's crew status says the app starts
    // none for an exact effect, and still no review is filed.
    await say(`${STEER_PROMPT_MARKER}${START_TITLE}: ${HELD_READY.steer}`);
    // The check-back report sends no wake, so the held wording rides the crew status the first mate reads.
    const heldWords = JSON.stringify(
      carefulReviewStatus({ head, effects: [internalUpload(head).id] }, undefined, true),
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
    expect(await reviews()).toHaveLength(0);

    // The relayed ask's own wakes carry the builder's ask and none of the review the handoff owns.
    const askWakes = (launched.mockProvider?.requestBodies() ?? [])
      .filter((body) => body.includes(FIRSTMATE_PERSONA))
      .map((body) => latestServedTurn(body))
      .filter((turn) => turn && turn.toolResults.length === 0)
      .flatMap((turn) => turn?.segments ?? [])
      .map((segment) => segment.body)
      .filter((wake) => wake.includes(START_ASK));
    expect(askWakes.length).toBeGreaterThan(0);
    for (const wake of askWakes) expect(wake).not.toContain(owed);
  } finally {
    await launched.close();
    await github.close();
  }
});
