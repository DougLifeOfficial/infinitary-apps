import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { REVIEW_BRIEF_OPENING } from "../../src/core/orchestrator/intentBrief";
import { carefulUnreviewedText } from "../../src/core/orchestrator/reportWakes";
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
import { MOCK_MODEL_ID, MOCK_MODEL_LABEL, MOCK_PROVIDER_ID } from "./mockModels";
import { SPAWN_PROMPT_MARKER, STEER_PROMPT_MARKER } from "./mockProvider";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { latestServedTurn, providerMessages } from "./providerRequest";
import { startedLine } from "./rails";
import { REFUSAL_WAKE } from "./scenarios/carefulReviewChoice";
import {
  ASK_NOW,
  ASKED_READY,
  COMMIT_BETWEEN,
  carefulReviewOverlap,
  LATER_READY,
  NEWER_READY,
  OVERLAP_READY,
  OVERLAP_TITLE,
  WHILE_WAITING,
} from "./scenarios/carefulReviewOverlap";
import { boardEntry, boardMenu, boardTile, pressInBoard } from "./taskBoard";
import { focusOn, pressKey, pressWindowKey } from "./windowKeys";

/**
 * The app's start of a Careful review and the first mate's own ask for the
 * same review meet, in each order, through the real app: the builder's own
 * task branch in a real git repository, the reviewer question the app puts
 * to the decision model (held by Jev's stand-in so the journey chooses what
 * is in flight) and the first mate's `spawn_crewmate` with `review_of`.
 *
 * Either way one review stands, with the same ID throughout. When the app's
 * start wins, the ask that comes second is told "already has a review open".
 * When the ask wins, the app's start is silent: it leaves no note on the
 * builder and no wake for the first mate.
 *
 * Stand-ins: the models (the mock provider), GitHub and the decision model.
 */

const REPO_NAME = "meterlab";
const USUAL = `${MOCK_PROVIDER_ID}/${MOCK_MODEL_ID}`;

function git(dir: string, ...args: string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8" }).trim();
}

let launched: LaunchedApp;
let github: GitHubStub;
let jev: HeldJev;
let repoDir: string;

test.beforeEach(async () => {
  const userDataDir = scratchDir("infinitary-careful-review-overlap-");
  repoDir = seedRepo(userDataDir).repoDir;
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
  new SettingsStore(db).setModelSlots({
    version: 1,
    assignments: { [USUAL]: ["low", "medium", "high", "premium"] },
    seen: [USUAL],
  });
  db.close();
  // A standing direction about reviews is what makes the app put the choice to the decision model.
  const now = Date.now();
  const knowledge = KnowledgeStore.open(join(userDataDir, "knowledge"));
  knowledge.saveDirection(
    {
      id: "d:review-model",
      scope: "repo-meterlab",
      text: `Every review of ${REPO_NAME} runs on ${MOCK_MODEL_LABEL}.`,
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
  jev = await startHeldJev({ reviewer: () => USUAL });
  launched = await launchApp({
    withMockProvider: true,
    scenarios: [carefulReviewOverlap],
    userDataDir,
    env: { ...github.env, ...SHORT_TICK, INFINITARY_JEV_URL: jev.url },
  });
  await approveJev(launched);
});

test.afterEach(async () => {
  await launched.close();
  await github.close();
  await jev.close();
});

function commitOnBranch(branch: string, subject: string): string {
  const tip = git(repoDir, "rev-parse", `refs/heads/${branch}`);
  const next = git(repoDir, "commit-tree", `${tip}^{tree}`, "-p", tip, "-m", subject);
  git(repoDir, "update-ref", `refs/heads/${branch}`, next, tip);
  return next;
}

async function say(text: string): Promise<void> {
  const input = promptInput(launched.page);
  await input.click();
  await input.fill(text);
  await input.press("Enter");
}

async function boardRows(match: (task: TaskView) => boolean): Promise<TaskView[]> {
  return (await launched.page.evaluate(() => window.infinitary.tasks.board())).tasks.filter(match);
}

async function boardRow(match: (task: TaskView) => boolean): Promise<TaskView> {
  await expect.poll(async () => (await boardRows(match)).length, { timeout: 30_000 }).toBe(1);
  return (await boardRows(match))[0] as TaskView;
}

/** What the first mate was handed back by the tools it called, across every request it made. */
function firstmateToolResults(): string[] {
  return (launched.mockProvider?.requestBodies() ?? [])
    .filter((body) => body.includes(FIRSTMATE_PERSONA))
    .flatMap((body) =>
      providerMessages(body)
        .filter((message) => message.role === "tool")
        .map((message) => message.text),
    );
}

/** A builder that has committed once and reported its first, empty-handed, brief. */
async function builderWithCommit(): Promise<{ builder: TaskView; head: string }> {
  const { page } = launched;
  await resizeWindow(launched.app, page, { width: 1280, height: 900 });
  await say(`${SPAWN_PROMPT_MARKER} ${OVERLAP_TITLE}`);
  const builder = await boardRow((task) => task.title === OVERLAP_TITLE);
  await expect(startedLine(page, builder.key)).toBeVisible({ timeout: 30_000 });
  const branch = (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id)).repo
    ?.branch;
  if (!branch) throw new Error("The started builder has no branch.");
  return { builder, head: commitOnBranch(branch, "fix: await the flush before the read") };
}

/**
 * Reads the builder's reviews again and again over a window far longer than
 * the app takes to file one, and fails the moment there is not exactly one:
 * the absence of a second review has no event to wait for.
 */
async function exactlyOneReviewHolds(builder: TaskView): Promise<void> {
  for (let read = 0; read < 20; read += 1) {
    expect(await boardRows(reviewOfBuilder(builder))).toHaveLength(1);
    await launched.page.waitForTimeout(150);
  }
}

const reviewOfBuilder = (builder: TaskView) => (task: TaskView) => task.reviewOf === builder.id;

test("the first mate's ask files the review while the app's start still waits on the model choice, and the app's start then files nothing", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();

  // The ready report starts the app's review; its model choice is still out.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);
  expect(await boardRows(reviewOfBuilder(builder))).toHaveLength(0);

  // The first mate's ask arrives and puts its own model choice to the decision model, which is held too.
  await say(`${ASK_NOW} ${builder.key}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);
  expect(await boardRows(reviewOfBuilder(builder))).toHaveLength(0);

  // The ask's answer comes first and files the review.
  jev.asked[1]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });

  // The app's start gets its answer after that; it finds the review open and files no second one,
  // and neither ask is refused: the first mate's ask won.
  jev.asked[0]?.release();
  await expect
    .poll(() =>
      (launched.mockProvider?.requestBodies() ?? []).some(
        (body) => body.includes(REVIEW_BRIEF_OPENING) && body.includes(`head ${head}`),
      ),
    )
    .toBe(true);
  await exactlyOneReviewHolds(builder);
  expect(
    firstmateToolResults().filter((result) => result.includes("already has a review")),
  ).toEqual([]);

  // The app's losing start is silent: no note on the builder and no recovery wake.
  const at = head.slice(0, 7);
  const notes = await launched.page.evaluate(
    (id) => window.infinitary.tasks.detail(id).then((detail) => detail.events),
    builder.id,
  );
  const said = notes.filter((event) => event.kind === "note").map((event) => event.text);
  expect(said).not.toContainEqual(m.recordNoteCarefulReviewNotStarted({ at }));
  expect(
    said.filter((text) => text.includes(m.recordNoteCarefulReviewWaiting({ at, model: USUAL }))),
  ).toEqual([]);
  expect(
    (launched.mockProvider?.requestBodies() ?? []).filter((body) => body.includes(REFUSAL_WAKE)),
  ).toEqual([]);
  expect((await boardRows(reviewOfBuilder(builder)))[0]?.id).toBe(review.id);
});

test("the app's start files the review first while the first mate's ask still waits on the model choice, and the ask is told the review is already open", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();

  // The ready report starts the app's review; its model choice is out.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);

  // The first mate's ask reaches its own model choice, held too: both asks are in flight.
  await say(`${ASK_NOW} ${builder.key}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);
  expect(await boardRows(reviewOfBuilder(builder))).toHaveLength(0);

  // The app's answer comes first and files the review.
  jev.asked[0]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(() =>
      (launched.mockProvider?.requestBodies() ?? []).some(
        (body) => body.includes(REVIEW_BRIEF_OPENING) && body.includes(`head ${head}`),
      ),
    )
    .toBe(true);

  // The ask's answer comes after that; it finds the review open, files no second one and is told so.
  jev.asked[1]?.release();
  await expect
    .poll(
      () => firstmateToolResults().find((result) => result.includes("already has a review open")),
      { timeout: 30_000 },
    )
    .toContain(review.key);
  await exactlyOneReviewHolds(builder);
  expect((await boardRows(reviewOfBuilder(builder)))[0]?.id).toBe(review.id);
});

/** Reads the builder's reviews over a window far longer than the app takes to file one, and fails at the first. */
async function noReviewHolds(builder: TaskView): Promise<void> {
  for (let read = 0; read < 20; read += 1) {
    expect(await boardRows(reviewOfBuilder(builder))).toHaveLength(0);
    await launched.page.waitForTimeout(150);
  }
}

function reviewBriefAt(head: string): boolean {
  return (launched.mockProvider?.requestBodies() ?? []).some(
    (body) => body.includes(REVIEW_BRIEF_OPENING) && body.includes(`head ${head}`),
  );
}

test("a later ready report ends the start still waiting on the model choice: the old answer files nothing and the later one files the one review, at the same commit", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();

  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);

  // The same version is reported again while the first start's model choice is still out.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${LATER_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);

  // The older start's answer comes first and files nothing, for it was ended by the later report.
  jev.asked[0]?.release();
  await noReviewHolds(builder);

  // The later start's answer files the one review, at the same commit.
  jev.asked[1]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reviewBriefAt(head), { timeout: 30_000 }).toBe(true);
  await exactlyOneReviewHolds(builder);
});

test("a check-back reported while the start still waits on the model choice ends it: no review files, and the next ready report files one", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();

  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);

  // The builder reports a check-back at the same version: its work still runs, so the waiting start is ended.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${WHILE_WAITING.steer}`);
  await expect
    .poll(
      async () => {
        const events = (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id))
          .events;
        return events.some((event) => event.text?.includes(WHILE_WAITING.report));
      },
      { timeout: 30_000 },
    )
    .toBe(true);

  jev.asked[0]?.release();
  await noReviewHolds(builder);
  expect(reviewBriefAt(head)).toBe(false);

  // The next plain ready report files exactly one review.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${LATER_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);
  jev.asked[1]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reviewBriefAt(head), { timeout: 30_000 }).toBe(true);
  await exactlyOneReviewHolds(builder);
});

/** What the first mate was served across its wakes, one entry per wake segment. */
function firstmateWakes(): string[] {
  return (launched.mockProvider?.requestBodies() ?? [])
    .filter((body) => body.includes(FIRSTMATE_PERSONA))
    .map((body) => latestServedTurn(body))
    .filter((turn) => turn && turn.toolResults.length === 0)
    .flatMap((turn) => turn?.segments ?? [])
    .map((segment) => segment.body);
}

test("a ready report at a newer commit that also asks the first mate: the ask's wake claims no start, and the app files the one review at the newer commit", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);

  // A newer commit is reported with an ask while the first start still waits on its model choice.
  const branch =
    (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id)).repo?.branch ??
    "";
  const newer = commitOnBranch(branch, "fix: keep the empty state");
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${ASKED_READY.steer}`);
  await expect
    .poll(() => firstmateWakes().some((wake) => wake.includes(ASKED_READY.ask)), {
      timeout: 60_000,
    })
    .toBe(true);

  // The ask's wake says nothing of the app starting a review; the older start's answer files nothing.
  const claim = (at: string) => carefulUnreviewedText({ head: at });
  for (const wake of firstmateWakes().filter((wake) => wake.includes(ASKED_READY.ask))) {
    expect(wake).not.toContain(claim(head));
    expect(wake).not.toContain(claim(newer));
  }
  jev.asked[0]?.release();
  expect(reviewBriefAt(head)).toBe(false);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(2);
  jev.asked[1]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reviewBriefAt(newer), { timeout: 30_000 }).toBe(true);
  expect(reviewBriefAt(head)).toBe(false);
  await exactlyOneReviewHolds(builder);
});

test("a commit landing after the report read its version and before the turn ends: no review is filed for the older version, and the newer commit's own report files the one review", async () => {
  const { page } = launched;
  const { builder, head } = await builderWithCommit();
  const branch =
    (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id)).repo?.branch ??
    "";

  // The report call has read the version; the builder's closing line is still being written.
  const closing = () =>
    (launched.mockProvider?.requestBodies() ?? []).filter(
      (body) => !body.includes(FIRSTMATE_PERSONA) && body.includes(COMMIT_BETWEEN.steer),
    ).length;
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${COMMIT_BETWEEN.steer}`);
  await expect.poll(closing, { timeout: 30_000 }).toBe(2);
  const newer = commitOnBranch(branch, "fix: keep the empty state");

  // The turn ends on the older report: the first mate is told of it, and the start has run by then.
  await expect
    .poll(() => firstmateWakes().some((wake) => wake.includes(COMMIT_BETWEEN.report)), {
      timeout: 60_000,
    })
    .toBe(true);
  // The start read the branch at the turn's end, found it past the reported version and asked nothing.
  await noReviewHolds(builder);
  expect(jev.asked).toHaveLength(0);

  // The newer commit's own report files exactly one review, at that commit.
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${NEWER_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);
  jev.asked[0]?.release();
  const review = await boardRow(reviewOfBuilder(builder));
  await expect(startedLine(page, review.key)).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => reviewBriefAt(newer), { timeout: 30_000 }).toBe(true);
  expect(reviewBriefAt(head)).toBe(false);
  await exactlyOneReviewHolds(builder);
});

test("the captain stops the builder while the start waits on the model choice: the answer comes and files no review", async () => {
  const { page } = launched;
  const { builder } = await builderWithCommit();
  await say(`${STEER_PROMPT_MARKER}${OVERLAP_TITLE}: ${OVERLAP_READY.steer}`);
  await expect.poll(() => jev.asked.length, { timeout: 30_000 }).toBe(1);

  // The captain sends the builder back to the backlog from the board while the choice is out.
  await pressWindowKey(launched.app, "b", ["meta"]);
  await expect(boardEntry(page)).toBeVisible();
  await focusOn(boardTile(page, builder.key));
  await pressKey(boardTile(page, builder.key), "Space");
  await pressInBoard(boardMenu(page, builder.key).entry("unqueue"));
  await expect
    .poll(
      async () =>
        (await page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id)).backlogSince,
      { timeout: 30_000 },
    )
    .toBeDefined();

  // The model's answer comes after the stop and files nothing.
  jev.asked[0]?.release();
  await noReviewHolds(builder);
});
