import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { ReviewPersonas } from "../../src/core/runbooks/reviewPersonas";
import { ACTIONS } from "../../src/shared/actions";
import * as m from "../../src/shared/i18n/messages.generated";
import { leaveSettings } from "./handoverCards";
import { askFirstmate } from "./lastTurn";
import { launchApp } from "./launch";
import { APP_CATALOG_PROMPT_MARKER } from "./mockProvider";
import { heroShot } from "./pictures";
import { seedRunbookCopy } from "./personalFixtures";
import { openProject } from "./projects";
import { feedLine } from "./rails";
import { settingRow } from "./settings";
import { focusOn, pressKey, pressWindowKey, typeInto, untilFocused } from "./windowKeys";

/**
 * The captain's ask (INAF-7, part persona-editor): create, edit and delete a
 * project's review personas in Settings -> Projects, and every control works
 * from the keyboard. One disposable repository in the launcher's private home;
 * completion is what the page lists, what the app keeps, and where focus lands.
 */
const NAME = "Payments";
const ADDED = " and refunds";
const TEXT = "Every charge must be idempotent.";
const ELSEWHERE = "Elsewhere";
const ELSEWHERE_TEXT = "Saved from another surface.";
const NOTES = "The person's own notes.";

test("a project's review personas are created, edited and deleted by keys alone", async () => {
  const launched = await launchApp({ withMockProvider: true });
  try {
    const { app, page } = launched;
    const { repo } = await page.evaluate(() =>
      window.infinitary.repos.setup({ kind: "init", name: "shop", key: "SHP" }),
    );
    await pressWindowKey(app, ",", ["meta"]);
    const projectsTab = page.locator('[role="tab"][id$="-tab-projects"]');
    await focusOn(projectsTab);
    await pressKey(projectsTab, "Enter");
    const settings = await openProject(page, repo.id);
    const personas = settings.locator(`[data-review-personas="${repo.id}"]`);
    await expect(personas.locator("[data-review-personas-empty]")).toHaveText(
      m.settingsProjectsPersonasEmpty(),
    );

    const create = personas.getByRole("button", { name: m.settingsProjectsPersonasCreate() });
    await pressKey(create, "Enter");
    const editor = personas.locator("[data-review-persona-editor]");
    const name = editor.getByLabel(m.settingsProjectsPersonasName());
    await untilFocused(name);
    await typeInto(name, NAME);
    const when = editor.getByLabel(m.settingsProjectsPersonasWhen());
    await pressKey(name, "Tab");
    await typeInto(when, "src/payments/**\n*.sql");
    const text = editor.getByLabel(m.settingsProjectsPersonasText());
    await pressKey(when, "Tab");
    await typeInto(text, TEXT);
    await pressKey(text, "Tab");
    const save = editor.getByRole("button", { name: m.settingsProjectsPersonasSave() });
    await untilFocused(save);
    await pressKey(save, "Enter");

    const row = personas.locator("[data-review-persona]");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(NAME);
    await expect(row).toContainText("src/payments/**, *.sql");
    await expect(create).toBeFocused();
    // The saved instructions read without entering the write form.
    const instructions = row.locator("[data-review-persona-text]");
    await pressKey(instructions.locator("summary"), "Enter");
    await expect(instructions).toContainText(TEXT);
    expect(await page.evaluate(() => window.infinitary.settings.reviewPersonas())).toEqual([
      {
        repoId: repo.id,
        runbookId: expect.stringMatching(/^review-personas-[0-9a-f]+-[0-9a-f]{6}$/),
        path: expect.stringContaining(join(launched.userDataDir, "review-personas")),
        admitted: true,
        personas: [
          {
            id: expect.stringMatching(/^payments-[0-9a-f]{8}$/),
            name: NAME,
            when: ["src/payments/**", "*.sql"],
            text: TEXT,
          },
        ],
      },
    ]);

    // The keys alone: Create follows the rows, so real Shift+Tab presses from it reach Delete, Edit and the saved instructions, and Tab walks back to Create.
    await focusOn(create);
    const rowDelete = row.getByRole("button", {
      name: m.settingsProjectsPersonasDeleteNamed({ name: NAME }),
    });
    const rowEdit = row.getByRole("button", {
      name: m.settingsProjectsPersonasEditNamed({ name: NAME }),
    });
    for (const stop of [rowDelete, rowEdit, instructions.locator("summary")]) {
      await page.keyboard.press("Shift+Tab");
      await expect(stop).toBeFocused();
    }
    for (const stop of [rowEdit, rowDelete, create]) {
      await page.keyboard.press("Tab");
      await expect(stop).toBeFocused();
    }

    await heroShot(app, page, { region: personas, name: "review-personas" });

    const edit = row.getByRole("button", {
      name: m.settingsProjectsPersonasEditNamed({ name: NAME }),
    });
    await pressKey(edit, "Enter");
    const first = editor.getByLabel(m.settingsProjectsPersonasName());
    await typeInto(first, ADDED);
    await pressKey(first, "Escape");
    await expect(editor).toHaveCount(0);
    await expect(edit).toBeFocused();
    await expect(row).toContainText(NAME);
    await expect(row).not.toContainText(ADDED);

    // Focus is where Escape left it: the next key goes there without being moved first.
    await page.keyboard.press("Enter");
    const renamed = editor.getByLabel(m.settingsProjectsPersonasName());
    await typeInto(renamed, ADDED);
    await pressKey(renamed, "Enter");
    await expect(row).toContainText(`${NAME}${ADDED}`);

    const remove = row.getByRole("button", {
      name: m.settingsProjectsPersonasDeleteNamed({ name: `${NAME}${ADDED}` }),
    });
    await pressKey(remove, "Enter");
    const cancel = row.getByRole("button", { name: m.settingsProjectsPersonasCancel() });
    await untilFocused(cancel);
    await pressKey(cancel, "Enter");
    await expect(row).toHaveCount(1);
    await expect(remove).toBeFocused();
    await page.keyboard.press("Enter");
    const confirm = row.getByRole("button", { name: m.settingsProjectsPersonasDelete() });
    // The keys are the person's own: Cancel has focus, Tab reaches Delete, Enter confirms.
    await expect(cancel).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(confirm).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(row).toHaveCount(0);
    await expect(create).toBeFocused();
    await expect(personas.locator("[data-review-personas-empty]")).toBeVisible();
    expect(await page.evaluate(() => window.infinitary.settings.reviewPersonas())).toEqual([]);

    // Another surface saves a persona: this page shows it with no key pressed here.
    await page.evaluate(
      ([id, name, text]) =>
        window.infinitary.settings.saveReviewPersona(id as string, {
          name: name as string,
          when: [],
          text: text as string,
        }),
      [repo.id, ELSEWHERE, ELSEWHERE_TEXT],
    );
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(ELSEWHERE);
    // With the editor open on it, another surface deletes it: closing the editor shows the list as it is now.
    const elsewhere = row.getByRole("button", {
      name: m.settingsProjectsPersonasEditNamed({ name: ELSEWHERE }),
    });
    await pressKey(elsewhere, "Enter");
    await expect(editor).toHaveCount(1);
    const [gone] = await page.evaluate(() => window.infinitary.settings.reviewPersonas());
    await page.evaluate(
      ([id, persona]) =>
        window.infinitary.settings.deleteReviewPersona(id as string, persona as string),
      [repo.id, gone?.personas[0]?.id],
    );
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);
    await expect(row).toHaveCount(0);
    await expect(personas.locator("[data-review-personas-empty]")).toBeVisible();
    // The row that held focus is gone: focus is on Create, and the next real key reaches it.
    await expect(create).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(editor).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(editor).toHaveCount(0);

    // A folder at a project's place that the writer did not make is refused and kept: the page says it could not read, offers no Create, and recovers once the folder is gone.
    const { repo: other } = await page.evaluate(() =>
      window.infinitary.repos.setup({ kind: "init", name: "lost", key: "LST" }),
    );
    const foreign = join(
      launched.userDataDir,
      "review-personas",
      ReviewPersonas.runbookId(other.id),
    );
    // e2e-fixture: input -- a folder at the persona runbook's id that the app did not write, which it must refuse to serve or touch.
    mkdirSync(foreign, { recursive: true });
    // e2e-fixture: input -- the foreign folder's own file, which must survive.
    writeFileSync(join(foreign, "notes.md"), NOTES);
    await page.locator("[data-project-back]").click();
    const lost = await openProject(page, other.id);
    const unreadable = lost.locator(
      `[data-review-personas="${other.id}"] [data-review-personas-unreadable]`,
    );
    await expect(unreadable).toHaveText(m.settingsProjectsPersonasLoadFailed());
    await expect(
      lost.getByRole("button", { name: m.settingsProjectsPersonasCreate() }),
    ).toHaveCount(0);
    expect(existsSync(join(foreign, "notes.md"))).toBe(true);
    // e2e-fixture: mutation -- removes the foreign folder so the next read can recover.
    rmSync(foreign, { recursive: true });
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(
      lost.getByRole("button", { name: m.settingsProjectsPersonasCreate() }),
    ).toBeVisible();

    // Settings, Runbooks: a persona's runbook is the app's own and is not offered for sharing, while an ordinary runbook of the person's keeps Share.
    seedRunbookCopy(launched.userDataDir, "sequences", "my-workflows", "My workflows");
    await page.evaluate(
      ([id, name, text]) =>
        window.infinitary.settings.saveReviewPersona(id as string, {
          name: name as string,
          when: [],
          text: text as string,
        }),
      [repo.id, ELSEWHERE, ELSEWHERE_TEXT],
    );
    const runbooksTab = page.locator('[role="tab"][id$="-tab-runbooks"]');
    await focusOn(runbooksTab);
    await pressKey(runbooksTab, "Enter");
    const personaBook = settingRow(page, `runbook-${ReviewPersonas.runbookId(repo.id)}`);
    await expect(personaBook).toBeVisible();
    await expect(personaBook.getByRole("switch")).toBeVisible();
    await expect(personaBook.locator("[data-share]")).toHaveCount(0);
    await expect(settingRow(page, "runbook-my-workflows").locator("[data-share]")).toHaveCount(1);
    const [saved] = await page.evaluate(() => window.infinitary.settings.reviewPersonas());
    await page.evaluate(
      ([id, persona]) =>
        window.infinitary.settings.deleteReviewPersona(id as string, persona as string),
      [repo.id, saved?.personas[0]?.id],
    );

    await leaveSettings(page);
    // The first mate does the same through the asked catalog action, and its line reads in Activity.
    const ask = (action: string, value: Record<string, unknown>) =>
      askFirstmate(page, APP_CATALOG_PROMPT_MARKER + JSON.stringify({ action, value }));
    await ask("review-persona", {
      repoId: repo.id,
      name: "Secrets",
      when: [],
      text: "No keys in the change.",
    });
    await expect(
      feedLine(page, ACTIONS["review-persona"].done({ change: "saved", name: "Secrets" })),
    ).toBeVisible();
    const [asked] = await page.evaluate(() => window.infinitary.settings.reviewPersonas());
    expect(asked?.personas).toEqual([
      {
        id: expect.stringMatching(/^secrets-[0-9a-f]{8}$/),
        name: "Secrets",
        when: [],
        text: "No keys in the change.",
      },
    ]);
    // An asked Edit is read back from the writer, apart from the line Activity shows.
    await ask("review-persona", {
      repoId: repo.id,
      id: asked?.personas[0]?.id,
      name: "Secrets",
      when: ["*.env"],
      text: "No keys, and no env files.",
    });
    const [edited] = await page.evaluate(() => window.infinitary.settings.reviewPersonas());
    expect(edited?.personas).toEqual([
      {
        id: asked?.personas[0]?.id,
        name: "Secrets",
        when: ["*.env"],
        text: "No keys, and no env files.",
      },
    ]);
    await ask("review-persona-delete", { repoId: repo.id, id: asked?.personas[0]?.id });
    await expect(
      feedLine(page, ACTIONS["review-persona-delete"].done({ change: "deleted", name: "Secrets" })),
    ).toBeVisible();
    expect(await page.evaluate(() => window.infinitary.settings.reviewPersonas())).toEqual([]);
  } finally {
    await launched.close();
  }
});
