import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { USER_WORDS_PRECEDENCE } from "../../src/core/orchestrator/briefLines";
import { REVIEW_BRIEF_OPENING } from "../../src/core/orchestrator/intentBrief";
import { REVIEW_GOAL_LEAD } from "../../src/core/orchestrator/reviewBrief";
import { FIRSTMATE_PERSONA } from "../../src/core/pi/piResources";
import { openDatabase } from "../../src/core/storage/db";
import { KnowledgeStore } from "../../src/core/storage/knowledgeStore";
import { SettingsStore } from "../../src/core/storage/settingsStore";
import * as m from "../../src/shared/i18n/messages.generated";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { type GitHubStub, seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { approveJev, type HeldJev, startHeldJev } from "./heldJev";
import { type LaunchedApp, launchApp, SHORT_TICK } from "./launch";
import { resizeWindow } from "./layout";
import { MOCK_MODEL_ID, MOCK_PROVIDER_ID, mockModelsJson } from "./mockModels";
import { SPAWN_PROMPT_MARKER, STEER_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { latestServedTurn } from "./providerRequest";
import { startedLine } from "./rails";
import {
  CHOICE_TITLE,
  carefulReviewChoice,
  FIRST_READY,
  REFUSAL_WAKE,
  recoveryWords,
  SECOND_READY,
} from "./scenarios/carefulReviewChoice";

/**
 * A Careful builder's ready report starts its review on the model a
 * standing direction names, and the direction says to wait for it, through
 * the real app: the builder's own task branch in a real git repository,
 * the reviewer question the app puts to the decision model and the note and
 * wake a refused start leaves.
 *
 * The builder commits once and reports twice at that commit, while the
 * decision model's answer to the first report's question is still out. That
 * first answer names one directed model and the second report's names
 * another, so a note or wake says which report's start was refused. The
 * first report's start is superseded by the second, so it leaves no note and
 * no wake; the second one's wait is refused: one note on the task naming its
 * model and one wake to the first mate, and no review until the first mate
 * asks for one on the usual model, which gives exactly one.
 *
 * Stand-ins: the models (the mock provider), GitHub and the decision model
 * (Jev's stand-in holds each reviewer answer until the journey releases
 * it, and answers `wait` to what to do when the directed model cannot
 * review now). The journey fixes the order the two answers are released in,
 * not the order the app handles them.
 */

const REPO_NAME = "meterlab";
// The stand-in's own provider is not one the app offers, so routing passes over its model: the
// directed reviewer reads "cannot review now: its provider is not offered", which a direction to
// wait turns into a refused start.
const REVIEWER_PROVIDER = MOCK_PROVIDER_ID;
// The first report's question is answered with the stale reviewer, the second's with the current one.
const STALE_REVIEWER = { id: "mock-reviewer-stale", label: "Mock reviewer stale" };
const CURRENT_REVIEWER = { id: "mock-reviewer", label: "Mock reviewer" };
const REVIEWERS = [STALE_REVIEWER, CURRENT_REVIEWER];
const keyOf = (reviewer: { id: string }) => `${REVIEWER_PROVIDER}/${reviewer.id}`;
const DIRECTION = `Every review of ${REPO_NAME} runs on ${CURRENT_REVIEWER.label}; never review it on another model, wait for ${CURRENT_REVIEWER.label} instead.`;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

/** The mock provider's models.json, with the directed reviewers beside the usual model. */
function twoModelsJson(port: number): string {
  const config = JSON.parse(mockModelsJson(port));
  for (const reviewer of REVIEWERS)
    config.providers[MOCK_PROVIDER_ID].models.push({
      id: reviewer.id,
      name: reviewer.label,
      input: ["text", "image"],
    });
  return `${JSON.stringify(config, null, 2)}\n`;
}

let launched: LaunchedApp;
let github: GitHubStub;
let jev: HeldJev;
let repoDir: string;
let userDataDir: string;

test.beforeAll(async () => {
  userDataDir = scratchDir("infinitary-careful-review-refusal-");
  const repo = seedRepo(userDataDir);
  repoDir = repo.repoDir;
  github = await startGitHubStub();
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
  // The usual model at every level a task or a review routes to; the
  // directed ones at premium only, with no sign-in that serves them.
  new SettingsStore(db).setModelSlots({
    version: 1,
    assignments: {
      [`${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`]: ["low", "medium", "high"],
      ...Object.fromEntries(REVIEWERS.map((reviewer) => [keyOf(reviewer), ["premium"]])),
    },
    seen: [`${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`, ...REVIEWERS.map(keyOf)],
  });
  db.close();
  const now = Date.now();
  const knowledge = KnowledgeStore.open(join(userDataDir, "knowledge"));
  knowledge.saveDirection(
    {
      id: "d:review-waits",
      scope: "repo-meterlab",
      text: DIRECTION,
      origin: "captain-turn",
      revision: 1,
      retired: false,
      createdAt: now,
      updatedAt: now,
    },
    "publish",
    "The captain's words.",
  );
  knowledge.close();
  jev = await startHeldJev({
    reviewer: (question) => keyOf(REVIEWERS[question] ?? CURRENT_REVIEWER),
    ifNotNow: "wait",
  });
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [carefulReviewChoice],
    userDataDir,
    modelsJson: twoModelsJson,
    env: { ...github.env, ...SHORT_TICK, INFINITARY_JEV_URL: jev.url },
  });
  await approveJev(launched);
});

test.afterAll(async () => {
  await launched.close();
  await github.close();
  await jev.close();
});

/** One more save point on the builder's branch, as its own commit would be. */
function commitOnBranch(branch: string, subject: string): string {
  const tip = git(repoDir, "rev-parse", `refs/heads/${branch}`);
  const next = git(repoDir, "commit-tree", `${tip}^{tree}`, "-p", tip, "-m", subject);
  git(repoDir, "update-ref", `refs/heads/${branch}`, next, tip);
  return next;
}

async function steer(message: string): Promise<void> {
  const input = promptInput(launched.page);
  await input.click();
  await input.fill(`${STEER_PROMPT_MARKER}${CHOICE_TITLE}: ${message}`);
  await input.press("Enter");
}

async function boardRow(match: (task: TaskView) => boolean): Promise<TaskView> {
  const find = async () =>
    (await launched.page.evaluate(() => window.infinitary.tasks.board())).tasks.find(match) ?? null;
  await expect.poll(find, { timeout: 30_000 }).not.toBeNull();
  return (await find()) as TaskView;
}

async function notesOf(taskId: string): Promise<string[]> {
  const detail = await launched.page.evaluate((id) => window.infinitary.tasks.detail(id), taskId);
  return detail.events.filter((event) => event.kind === "note").map((event) => event.text);
}

async function reviewsOf(): Promise<TaskView[]> {
  const { tasks } = await launched.page.evaluate(() => window.infinitary.tasks.board());
  return tasks.filter((task) => task.reviewOf !== undefined && task.reviewOf !== null);
}

/**
 * The wakes that tell the first mate the app could not start a review, one
 * per turn it opened: a turn's later requests, after its tool calls, carry
 * the same wake again and count no more.
 */
function refusalWakes(): string[] {
  return (launched.mockProvider?.requestBodies() ?? [])
    .filter((body) => body.includes(FIRSTMATE_PERSONA))
    .map((body) => latestServedTurn(body))
    .filter((turn) => turn && turn.toolResults.length === 0)
    .flatMap((turn) => turn?.segments ?? [])
    .map((segment) => segment.body)
    .filter((segment) => segment.includes(REFUSAL_WAKE));
}

test("a ready report's review that waits on a directed model refuses once, for the current report only, and the first mate's retry starts it", async () => {
  const { page } = launched;
  await resizeWindow(launched.app, page, { width: 1280, height: 900 });
  const input = promptInput(page);
  await input.click();
  await input.fill(`${SPAWN_PROMPT_MARKER} ${CHOICE_TITLE}`);
  await input.press("Enter");
  const builder = await boardRow((task) => task.title === CHOICE_TITLE);
  await expect(startedLine(page, builder.key)).toBeVisible({ timeout: 30_000 });
  const branch = (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id)).repo
    ?.branch;
  if (!branch) throw new Error("The started builder has no branch.");

  // 1. A first ready report: the app asks which model reviews, and the
  //    answer, which would name the stale reviewer, is still out.
  const head = commitOnBranch(branch, "fix: await the flush before the read");
  await steer(FIRST_READY.steer);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);
  const question = jev.asked[0];
  expect(question?.state.standing_directions).toContain(DIRECTION);
  expect(question?.state.model_2 ?? question?.state.model_1).toContain("cannot review now");

  // 2. A second ready report at the same commit: only the report, not the
  //    version, tells the two offers apart.
  await steer(SECOND_READY.steer);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);
  const waitingOn = (reviewer: { id: string }) =>
    m.recordNoteCarefulReviewWaiting({ at: head.slice(0, 7), model: reviewer.id });

  // 3. The first report's answer is released first, then the second's: the
  //    second report's wait is the one refused, with one note naming its
  //    model, and one wake naming the commit.
  expect(await reviewsOf()).toHaveLength(0);
  jev.asked[0]?.release();
  jev.asked[1]?.release();
  await expect
    .poll(() => notesOf(builder.id), { timeout: 30_000 })
    .toContainEqual(waitingOn(CURRENT_REVIEWER));
  await expect.poll(() => refusalWakes().length, { timeout: 60_000 }).toBe(1);
  expect(refusalWakes()[0]).toContain(head.slice(0, 7));
  expect(await notesOf(builder.id)).not.toContainEqual(waitingOn(STALE_REVIEWER));

  // The sole wake carries the current offer's model, so a stale wake cannot pair with the current note.
  expect(refusalWakes()[0]).toContain(CURRENT_REVIEWER.id);
  expect(refusalWakes()[0]).not.toContain(STALE_REVIEWER.id);

  // 4. The wait left no review. The scripted first mate's answer to the wake
  //    is held until now; it names the usual model itself, a decision of this
  //    fixture (the wake asks the first mate to let the captain choose). Its
  //    review starts at the reported commit and carries the first mate's own
  //    words as its verbatim words, the builder's only in the basis section.
  await expect.poll(() => launched.mockProvider?.heldThreadAnswers(), { timeout: 60_000 }).toBe(1);
  expect(await reviewsOf()).toHaveLength(0);
  launched.mockProvider?.releaseThreadAnswer();
  const review = await boardRow((task) => task.reviewOf === builder.id);
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  const ownWords = JSON.stringify(
    `${USER_WORDS_PRECEDENCE}\n${recoveryWords(builder.key)}\n\n${REVIEW_GOAL_LEAD}`,
  ).slice(1, -1);
  await expect
    .poll(() =>
      (launched.mockProvider?.requestBodies() ?? []).some(
        (body) =>
          body.includes(REVIEW_BRIEF_OPENING) &&
          body.includes(`head ${head}`) &&
          body.includes(ownWords),
      ),
    )
    .toBe(true);
  expect(await reviewsOf()).toHaveLength(1);
  const notes = await notesOf(builder.id);
  expect(notes.filter((note) => note === waitingOn(CURRENT_REVIEWER))).toHaveLength(1);
  expect(notes).not.toContainEqual(waitingOn(STALE_REVIEWER));
  expect(refusalWakes()).toHaveLength(1);
  await page.screenshot({ path: test.info().outputPath("evidence/careful-review-refusal.png") });
});
