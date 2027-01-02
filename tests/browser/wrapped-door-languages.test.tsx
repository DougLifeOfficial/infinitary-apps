import { inLanguage } from "@shared/i18n/current";
import { formatNumber } from "@shared/i18n/format";
import * as m from "@shared/i18n/messages.generated";
import { SMALLEST_WINDOW } from "@shared/smallestWindow";
import { expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";
import { fakeBridge } from "./bridge";
import { freshHome } from "./freshHome";
import { languages, speak, sweep, sweepReads } from "./languageSweep";
import { openWindow } from "./window";

/**
 * The top bar's Wrapped door draws only in local December, from the first
 * finished task (docs/usage.md, "The December door"), so the test pins a
 * local December date to read it whatever month the runner is in.
 */
test("the Wrapped door adds no language finding to the smallest window in December", async () => {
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
    await expect.element(words).toBeVisible();
    expect(await reading.read("wrapped door", door)).toEqual([]);
    // The sweep passes over what it cannot see, so an empty reading counts only for a label it read.
    expect(sweepReads(words)).toBe(true);
  }
  expect(bridge.unanswered).toEqual([]);
});
