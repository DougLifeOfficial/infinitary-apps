import { inLanguage } from "@shared/i18n/current";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { languages, speak, sweep } from "./languageSweep";
import { openWindow } from "./window";

/**
 * The top bar's Wrapped door draws only in local December, from the first
 * finished task (docs/usage.md, "The December door"). Its label's line was
 * shorter than its letters, so the language sweep read one more span vertical
 * overflow per language on a seeded home with a finished task in December
 * than in January. Those homes' ledger entries, recorded in December, failed
 * the browser gate from January 1 on. The door adds no finding in any month,
 * so their entries hold all year.
 */
test("the Wrapped door adds no language finding to the smallest window in December", async () => {
  // A December other than the runner's own, so the test reads the door in any month.
  const december = new Date(2027, 11, 3, 10);
  vi.useFakeTimers({ toFake: ["Date"], now: december, shouldAdvanceTime: true });
  onTestFinished(() => void vi.useRealTimers());
  const home = freshHome();
  const summary = home["inf:usage:summary"];
  if (!summary) throw new Error("The home reads no usage summary");
  const bridge = fakeBridge(home);
  // The door shows from the first finished task, which a fresh home has none of.
  bridge.answer("inf:usage:summary", async (query) => ({
    ...(typeof summary === "function" ? await summary(query) : summary),
    finishedEver: 1,
  }));
  await page.viewport(SMALLEST_WINDOW.width, SMALLEST_WINDOW.height);
  await openWindow(bridge);

  const year = december.getFullYear();
  const reading = sweep();
  for (const tag of languages) {
    speak(tag);
    const label = inLanguage(tag, () =>
      m.shellTopBarWrapped({ year: formatNumber(year, { useGrouping: false }) }),
    );
    await expect
      .poll(() => document.querySelector('[data-topbar] [data-wrapped-door="label"]')?.textContent)
      .toBe(label);
    const door = document.querySelector('[data-topbar] [data-wrapped-door="label"]') as Element;
    const words = door.querySelector(":scope > span") as HTMLElement;
    // The sweep passes over what it cannot see, so an empty reading counts only for a label on screen.
    await expect.element(words).toBeVisible();
    expect(words.checkVisibility({ opacityProperty: true, visibilityProperty: true })).toBe(true);
    expect(await reading.read("wrapped door", door)).toEqual([]);
  }
  expect(bridge.unanswered).toEqual([]);
});
