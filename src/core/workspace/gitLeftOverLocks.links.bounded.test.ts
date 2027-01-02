/**
 * The rule that the left-over lock cleanup never follows a link: a lock
 * reached only through a link, a Windows junction included, stays, whether
 * the link stands at a folder the cleanup walks or anywhere inside one. A
 * bounded check on the real `removeLeftOverLocks` over real folders: each
 * walked folder, with a link at it, directly inside it or deeper inside it,
 * leading to a folder outside the git folder full of old empty locks, beside
 * one real left-over lock that must go. Runs on Windows too
 * (.github/windows-tests/git-lock-links.yml), where each link is a junction.
 */
import { mkdirSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { snapshot } from "../../../tests/helpers/folderTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { removeLeftOverLocks } from "./gitLeftOverLocks";

const NOW = Date.parse("2026-12-16T09:00:00.000Z");
const OLD = new Date(NOW - 3 * 24 * 60 * 60 * 1000);

/** The folders the cleanup walks, in the git folder and in a working copy's own. */
const WALKED = ["refs", "logs", "worktrees", "worktrees/copy/refs", "worktrees/copy/logs"] as const;
/** Where the link stands, from the walked folder. */
const AT = ["", "linked", "heads/linked"] as const;
/** What the linked folder holds: every place a walk into it would take for a lock. */
const OUTSIDE_LOCKS = [
  "HEAD.lock",
  "main.lock",
  "heads/main.lock",
  "refs/heads/main.lock",
  "logs/HEAD.lock",
  "copy/HEAD.lock",
  "copy/refs/heads/main.lock",
  "copy/logs/HEAD.lock",
];

const CASES = WALKED.flatMap((walked) => AT.map((at) => (at ? `${walked}/${at}` : walked)));

it(`keeps every lock reached through a link, in each of ${CASES.length} places for one link`, async () => {
  const wrong: string[] = [];
  for (const link of CASES) {
    const root = scratchDir("infinitary-lock-links-");
    const [gitFolder, outside] = [join(root, ".git"), join(root, "outside")];
    for (const name of OUTSIDE_LOCKS) {
      mkdirSync(dirname(join(outside, name)), { recursive: true });
      writeFileSync(join(outside, name), "");
      utimesSync(join(outside, name), OLD, OLD);
    }
    for (const walked of WALKED)
      if (walked !== link && !walked.startsWith(`${link}/`))
        mkdirSync(join(gitFolder, walked), { recursive: true });
    mkdirSync(dirname(join(gitFolder, link)), { recursive: true });
    // A directory junction on Windows, a symbolic link elsewhere.
    symlinkSync(outside, join(gitFolder, link), "junction");
    writeFileSync(join(gitFolder, "HEAD.lock"), "");
    utimesSync(join(gitFolder, "HEAD.lock"), OLD, OLD);
    const before = snapshot(outside);

    const removed = await removeLeftOverLocks(gitFolder, NOW);

    const after = snapshot(outside);
    if (JSON.stringify(removed) !== JSON.stringify(["HEAD.lock"]))
      wrong.push(`link at ${link}: removed ${removed.join(", ")}`);
    if (JSON.stringify(after) !== JSON.stringify(before))
      wrong.push(`link at ${link}: the linked folder now holds ${Object.keys(after).join(", ")}`);
  }
  expect(wrong).toEqual([]);
});
