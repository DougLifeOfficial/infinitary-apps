import { expect, test } from "@playwright/test";
import * as m from "../../src/shared/i18n/messages.generated";
import { launchApp } from "./launch";
import { heroShot } from "./pictures";
import { openProject } from "./projects";
import { focusOn, pressKey, pressWindowKey, typeInto, untilFocused } from "./windowKeys";

/**
 * The captain's ask (INAF-7, part persona-editor): create, edit and delete a
 * project's review personas in Settings -> Projects, and every control works
 * from the keyboard. One disposable repository in the launcher's private home;
 * completion is what the page lists, what the app keeps, and where focus lands.
 */
const NAME = "Payments";
const ADDED = " and refunds";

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
    await typeInto(text, "Every charge must be idempotent.");
    await pressKey(text, "Tab");
    const save = editor.getByRole("button", { name: m.settingsProjectsPersonasSave() });
    await untilFocused(save);
    await pressKey(save, "Enter");

    const row = personas.locator("[data-review-persona]");
    await expect(row).toHaveCount(1);
    await expect(row).toContainText(NAME);
    await expect(row).toContainText("src/payments/**, *.sql");
    await expect(create).toBeFocused();
    expect(await page.evaluate(() => window.infinitary.settings.reviewPersonas())).toEqual([
      {
        repoId: repo.id,
        personas: [
          {
            id: "payments",
            name: NAME,
            when: ["src/payments/**", "*.sql"],
            text: "Every charge must be idempotent.",
          },
        ],
      },
    ]);

    await heroShot(app, page, { region: personas, name: "review-personas" });

    const edit = row.getByRole("button", {
      name: m.settingsProjectsPersonasEditNamed({ name: NAME }),
    });
    await pressKey(edit, "Enter");
    const first = editor.getByLabel(m.settingsProjectsPersonasName());
    await typeInto(first, ADDED);
    await pressKey(first, "Escape");
    await expect(editor).toHaveCount(0);
    await expect(row).toContainText(NAME);
    await expect(row).not.toContainText(ADDED);

    await pressKey(edit, "Enter");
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
    await pressKey(remove, "Enter");
    const confirm = row.getByRole("button", { name: m.settingsProjectsPersonasDelete() });
    await pressKey(confirm, "Enter");
    await expect(row).toHaveCount(0);
    await expect(personas.locator("[data-review-personas-empty]")).toBeVisible();
    expect(await page.evaluate(() => window.infinitary.settings.reviewPersonas())).toEqual([]);
  } finally {
    await launched.close();
  }
});
