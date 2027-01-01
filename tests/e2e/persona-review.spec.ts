import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { openDatabase } from "../../src/core/storage/db";
import { InboxStore } from "../../src/core/storage/inboxStore";
import { TaskStore } from "../../src/core/storage/taskRecords";
import type { TaskView } from "../../src/shared/tasks";
import { scratchDir } from "../helpers/scratchDirs";
import { seedGitHubSignIn, seedRepo, startGitHubStub } from "./githubStub";
import { launchApp, SHORT_TICK } from "./launch";
import { REVIEWED_TIER_PROMPT_MARKER, SPAWN_PROMPT_MARKER } from "./mockProvider";
import { regionShot } from "./pictures";
import { seedHostedOrigins, seedProject } from "./projectSeed";
import { promptInput } from "./prompt";
import { providerMessages } from "./providerRequest";
import {
  expandDock,
  expectRecordBody,
  hideRecord,
  openGroup,
  pressRow,
  recordFrame,
} from "./rails";
import { readSavedData } from "./savedData";
import { captainWords } from "./scenarios/agentsReach";
import {
  PERSONA_CARD_TITLE,
  type PersonaReviewFixture,
  personaReview,
} from "./scenarios/personaReview";
import {
  MOCK_REVIEWED_CHANGE,
  MOCK_REVIEWED_READ_STEER,
  MOCK_REVIEWED_READ_WORDS,
} from "./scenarios/reviewedTier";
import { shownCard } from "./stack";
import { pressKey } from "./windowKeys";

// INAF-7 criteria 2, 3, 4, 5, 8 and 9: the actual review and card flows use pinned personas.
test("reviews pinned personas across fixes, rewritten history and removal", async () => {
  test.setTimeout(120_000);
  const userDataDir = scratchDir("persona-review-journey-");
  const repo = seedRepo(userDataDir);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo.repoDir, ...args], { encoding: "utf8" }).trim();
  const github = await startGitHubStub();
  github.servePull({ number: 55, ...MOCK_REVIEWED_CHANGE });
  github.headOf((branch) => git("rev-parse", `refs/heads/${branch}`));
  seedGitHubSignIn(userDataDir);
  const db = openDatabase(userDataDir);
  seedProject(db, {
    id: "repo-meterlab",
    path: repo.repoDir,
    name: "meterlab",
    setupKind: "clone",
    origin: "https://github.com/o/meterlab.git",
    runsOn: null,
    delivery: "direct-pr",
  });
  seedHostedOrigins(db, userDataDir);
  db.close();
  const fixture: PersonaReviewFixture = {
    paymentsId: "",
    guidesId: "",
    unavailableId: "",
    phase: "initial",
    turns: [],
    cardHandoffs: [],
    duplicateRefusals: [],
    duplicateChecked: false,
    accepted: [],
  };
  const launched = await launchApp({
    withMockProvider: true,
    scenarios: [personaReview(fixture)],
    userDataDir,
    env: { ...github.env, ...SHORT_TICK },
  });
  try {
    const { page, mockProvider } = launched;
    if (!mockProvider) throw new Error("The scripted reviewer is unavailable.");
    const saved = await page.evaluate(async () => {
      await window.infinitary.settings.saveReviewPersona("repo-meterlab", {
        name: "Payments",
        when: ["src/**"],
        text: "Check every total once.",
      });
      await window.infinitary.settings.saveReviewPersona("repo-meterlab", {
        name: "Guides",
        when: ["docs/**"],
        text: "Check every example and link.",
      });
      await window.infinitary.settings.saveReviewPersona("repo-meterlab", {
        name: "Tests",
        when: ["test/**"],
        text: "Check the test cases.",
      });
      return window.infinitary.settings.reviewPersonas("repo-meterlab");
    });
    const book = saved[0];
    const payments = book?.personas.find((item) => item.name === "Payments");
    const guides = book?.personas.find((item) => item.name === "Guides");
    const tests = book?.personas.find((item) => item.name === "Tests");
    if (!book || !payments || !guides || !tests)
      throw new Error("The editor did not save the personas.");
    fixture.paymentsId = `${book.runbookId}/Payments`;
    fixture.guidesId = `${book.runbookId}/Guides`;
    fixture.unavailableId = `${book.runbookId}/Tests`;
    const input = promptInput(page);
    const title = `meterlab ${REVIEWED_TIER_PROMPT_MARKER}`;
    await input.fill(`${SPAWN_PROMPT_MARKER} ${title}`);
    await input.press("Enter");
    const board = async (match: (row: TaskView) => boolean) => {
      const find = async () =>
        (await page.evaluate(() => window.infinitary.tasks.board())).tasks.find(match) ?? null;
      await expect.poll(find, { timeout: 30_000 }).not.toBeNull();
      return (await find()) as TaskView;
    };
    const builder = await board((row) => row.title === title);
    const review = await board((row) => row.reviewOf === builder.id);
    await expect.poll(() => fixture.initialResult, { timeout: 30_000 }).toBeDefined();
    expect(fixture.initialResult?.join("\n")).toContain(fixture.paymentsId);
    expect(fixture.initialResult?.join("\n")).toMatch(/needs .*coverage/);
    await expect.poll(() => mockProvider.heldThreadAnswers(), { timeout: 30_000 }).toBe(1);
    await page.evaluate(
      async ({ id }) => {
        await window.infinitary.settings.saveReviewPersona("repo-meterlab", {
          id,
          name: "Tests",
          when: ["test/**"],
          text: "Check changed test cases.",
        });
      },
      { id: tests.id },
    );
    mockProvider.releaseThreadAnswer();
    await expect.poll(() => fixture.unavailableResult, { timeout: 30_000 }).toBeDefined();
    expect(fixture.unavailableResult).toContain(
      `Persona ${fixture.unavailableId} at its assigned revision is unavailable`,
    );
    expect(fixture.unavailableResult).not.toContain("Check changed test cases.");
    const builderDetail = () =>
      page.evaluate((id) => window.infinitary.tasks.detail(id), builder.id);
    const detail = await builderDetail();
    const branch = detail.repo?.branch;
    if (!branch) throw new Error("The builder has no checkout branch.");
    const first = git("rev-parse", `refs/heads/${branch}`);
    const record = () =>
      readSavedData(userDataDir, (database) => new TaskStore(database).get(builder.id));
    await expect
      .poll(() => record()?.delivery?.liveValidation?.reviews.length, { timeout: 30_000 })
      .toBe(1);
    const initial = record()?.delivery?.liveValidation?.reviews[0];
    expect(initial?.personaCoverage?.map((entry) => entry.id)).toEqual([
      fixture.paymentsId,
      fixture.guidesId,
    ]);
    expect(initial?.findings?.find((finding) => finding.id === "F1")).toMatchObject({
      severity: "error",
      personas: ["Payments", "Guides"],
    });
    await expect.poll(() => fixture.duplicateChecked, { timeout: 30_000 }).toBe(true);
    expect(fixture.duplicateRefusals.join("\n")).toContain(
      "Finding F1 already went to the builder as auto-fix",
    );
    await expect(shownCard(page, PERSONA_CARD_TITLE)).toBeVisible({ timeout: 30_000 });
    expect(
      (await page.evaluate(() => window.infinitary.cards.list())).filter(
        (card) => card.reviewTaskId === review.id,
      ),
    ).toHaveLength(1);
    const evidenceDir = process.env.INFINITARY_TASK_EVIDENCE_DIR;
    if (evidenceDir)
      await regionShot(
        shownCard(page, PERSONA_CARD_TITLE),
        join(evidenceDir, "persona-finding-card.png"),
      );
    expect(fixture.turns.join("\n")).toContain("Check every example and link.");
    expect(fixture.turns.join("\n")).toContain(`${fixture.paymentsId}: served; revision`);
    expect(fixture.turns.join("\n")).toContain('matched files ["src/meter.ts"]');
    expect(fixture.turns.join("\n")).toContain(
      `${fixture.guidesId}: not served; patterns ["docs/**"]`,
    );
    expect(fixture.cardHandoffs.join("\n")).toContain(
      "F2 warning src/meter.ts:2 [Payments, Guides] The empty meter label is unclear. - ask-user",
    );
    const directFixes = () => [
      ...new Set(
        mockProvider.requestBodies().flatMap((body) =>
          providerMessages(body)
            .filter(
              (message) =>
                message.role === "user" &&
                message.text.includes("Auto-fix findings:") &&
                message.text.includes("The total needs checking."),
            )
            .map((message) => message.text),
        ),
      ),
    ];
    await expect.poll(() => directFixes().length, { timeout: 30_000 }).toBe(1);
    expect(directFixes()[0]?.match(/F1 error/g)).toHaveLength(1);
    const fixWakes = () =>
      readSavedData(userDataDir, (database) =>
        new InboxStore(database).wokenNames(builder.id, `review-fix:${review.id}:${first}:`),
      );
    expect(fixWakes()).toHaveLength(1);
    await shownCard(page, PERSONA_CARD_TITLE)
      .getByRole("button", { name: "Keep the label" })
      .click();
    await expect(shownCard(page, PERSONA_CARD_TITLE)).toBeHidden();

    let reads = 0;
    const reread = async (head: string) => {
      reads += 1;
      const words = `${MOCK_REVIEWED_READ_WORDS} (persona reading ${reads})`;
      const answer = mockProvider.scriptFirstmateTurn(captainWords(words), [
        {
          name: "steer_crewmate",
          args: { task_id: builder.id, message: MOCK_REVIEWED_READ_STEER },
        },
      ]);
      await input.fill(words);
      await input.press("Enter");
      await expect
        .poll(answer.outcome, { timeout: 30_000 })
        .toEqual(expect.objectContaining({ state: "closed" }));
      await expect.poll(() => record()?.delivery?.headSha, { timeout: 30_000 }).toBe(head);
    };
    const reviewAssignment = () =>
      readSavedData(
        userDataDir,
        (database) => new TaskStore(database).get(review.id)?.delivery?.validationAssignment,
      );
    let fixedAssignment: ReturnType<typeof reviewAssignment>;
    fixture.phase = "fixed";
    const worktree = record()?.worktreeDir;
    if (!worktree) throw new Error("The builder has no worktree.");
    writeFileSync(join(worktree, "src", "meter.ts"), "export const total = 2;\n");
    execFileSync("git", ["-C", worktree, "add", "src/meter.ts"]);
    execFileSync("git", ["-C", worktree, "commit", "-m", "fix: correct the meter total"]);
    const fixed = git("rev-parse", `refs/heads/${branch}`);
    expect(fixed).not.toBe(first);
    fixture.onFixedTurn = (head) => {
      if (head === fixed && !fixedAssignment) fixedAssignment = reviewAssignment();
    };
    await reread(fixed);
    await expect
      .poll(
        () => record()?.delivery?.liveValidation?.reviews.some((entry) => entry.head === fixed),
        { timeout: 30_000 },
      )
      .toBe(true);
    const fixedReview = record()?.delivery?.liveValidation?.reviews.find(
      (entry) => entry.head === fixed,
    );
    expect(fixedReview?.personaCoverage?.map((entry) => entry.id)).toEqual([
      fixture.paymentsId,
      fixture.guidesId,
    ]);
    await expect.poll(() => fixture.accepted.includes("fixed"), { timeout: 30_000 }).toBe(true);
    expect(fixedAssignment).toMatchObject({
      head: fixed,
      personas: { read: [{ id: fixture.paymentsId }, { id: fixture.guidesId }], carry: [] },
    });

    await page.evaluate(
      async ({ id }) => {
        await window.infinitary.settings.saveReviewPersona("repo-meterlab", {
          id,
          name: "Guides",
          when: ["docs/**"],
          text: "Check every revised example and link.",
        });
      },
      { id: guides.id },
    );
    fixture.phase = "rewritten";
    const tree = git("rev-parse", `${fixed}^{tree}`);
    const main = git("rev-parse", "refs/heads/main");
    const rewritten = git("commit-tree", tree, "-p", main, "-m", "fix: rewrite meter history");
    git("update-ref", `refs/heads/${branch}`, rewritten, fixed);
    expect(() => git("merge-base", "--is-ancestor", fixed, rewritten)).toThrow();
    await reread(rewritten);
    await expect
      .poll(
        () => record()?.delivery?.liveValidation?.reviews.some((entry) => entry.head === rewritten),
        { timeout: 30_000 },
      )
      .toBe(true);
    const rereview = record()?.delivery?.liveValidation?.reviews.find(
      (entry) => entry.head === rewritten,
    );
    expect(rereview?.personaCoverage?.every((entry) => entry.head === rewritten)).toBe(true);
    expect(rereview?.personaCoverage?.map((entry) => entry.id)).toEqual([
      fixture.paymentsId,
      fixture.guidesId,
    ]);
    expect(
      rereview?.personaCoverage?.find((entry) => entry.id === fixture.guidesId)?.textRevision,
    ).not.toBe(
      initial?.personaCoverage?.find((entry) => entry.id === fixture.guidesId)?.textRevision,
    );
    expect(fixture.turns.join("\n")).toContain("Check every revised example and link.");
    await expect.poll(() => fixture.accepted.includes("rewritten"), { timeout: 30_000 }).toBe(true);

    expect(await builderDetail()).toMatchObject({
      delivery: { reviewSha: rewritten, reviewVerdict: "findings" },
      liveValidation: {
        personas: [
          { id: fixture.paymentsId, name: "Payments", head: rewritten },
          { id: fixture.guidesId, name: "Guides", head: rewritten },
        ],
      },
    });
    await expandDock(page, "now");
    await openGroup(page, "working");
    await pressRow(page, builder.key);
    await expectRecordBody(page);
    const details = recordFrame(page);
    await expect(details.locator('[data-record-section="details"] > summary')).toHaveCount(1);
    await pressKey(details.locator('[data-record-section="details"] > summary'), "Enter");
    const personaDetail = details.locator("[data-review-persona]");
    await expect(personaDetail).toHaveCount(2);
    for (const entry of rereview?.personaCoverage ?? []) {
      const item = details.locator(`[data-review-persona="${entry.id}"]`);
      await expect(item).toContainText(entry.id.split("/").at(-1) ?? "");
      await expect(item).toContainText(rewritten.slice(0, 7));
      await expect(item).toContainText(entry.textRevision.slice(0, 7));
    }
    if (evidenceDir)
      await regionShot(
        details.locator('[data-record-section="validation"]'),
        join(evidenceDir, "persona-live-details.png"),
      );
    await hideRecord(page).click();

    await page.evaluate(
      async ({ repoId, paymentsId, guidesId, testsId }) => {
        await window.infinitary.settings.deleteReviewPersona(repoId, paymentsId);
        await window.infinitary.settings.deleteReviewPersona(repoId, guidesId);
        await window.infinitary.settings.deleteReviewPersona(repoId, testsId);
      },
      { repoId: "repo-meterlab", paymentsId: payments.id, guidesId: guides.id, testsId: tests.id },
    );
    fixture.phase = "removed";
    const finalHead = git("commit-tree", tree, "-p", rewritten, "-m", "fix: finish meter review");
    git("update-ref", `refs/heads/${branch}`, finalHead, rewritten);
    let finalHandoffs: { id: number; deliveredAt: number | null }[] | undefined;
    fixture.onRemovedTurn = (head) => {
      if (head !== finalHead || finalHandoffs) return;
      finalHandoffs = readSavedData(userDataDir, (database) => {
        const inbox = new InboxStore(database);
        const ids = database
          .prepare("SELECT id FROM inbox WHERE recipient = ? ORDER BY id")
          .all(review.id) as { id: number }[];
        return ids.flatMap(({ id }) => {
          const row = inbox.get(id);
          return row?.facts?.kind === "review-handoff" && row.facts.head === finalHead
            ? [{ id, deliveredAt: row.deliveredAt }]
            : [];
        });
      });
    };
    await reread(finalHead);
    await expect
      .poll(
        () => record()?.delivery?.liveValidation?.reviews.some((entry) => entry.head === finalHead),
        { timeout: 30_000 },
      )
      .toBe(true);
    const final = record()?.delivery?.liveValidation?.reviews.find(
      (entry) => entry.head === finalHead,
    );
    expect(final?.code).toBe("clear");
    expect(final?.personaCoverage ?? []).toEqual([]);
    expect(finalHandoffs).toHaveLength(1);
    expect(finalHandoffs?.[0]?.deliveredAt).not.toBeNull();
    const handoffId = finalHandoffs?.[0]?.id;
    if (handoffId === undefined) throw new Error("The final review handoff was not delivered.");
    await expect
      .poll(() => readSavedData(userDataDir, (database) => new InboxStore(database).get(handoffId)))
      .toBeUndefined();
    const finalAssignment = readSavedData(userDataDir, (database) => {
      const delivery = new TaskStore(database).get(review.id)?.delivery;
      return { served: delivery?.servedPersonas, assignment: delivery?.validationAssignment };
    });
    expect(finalAssignment.served ?? []).toEqual([]);
    expect(finalAssignment.assignment).toMatchObject({
      head: finalHead,
      personas: { read: [], carry: [] },
    });
    expect(
      await page.evaluate((id) => window.infinitary.tasks.detail(id), review.id),
    ).toMatchObject({ status: "done" });
    expect(github.merges()).toEqual([]);
  } finally {
    await launched.close();
    await github.close();
  }
});
