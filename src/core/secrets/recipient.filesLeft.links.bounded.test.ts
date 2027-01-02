/**
 * The rule that a Secrets run's count of the files it left never follows a
 * link: a link the run left, a Windows junction included, counts as one file
 * and nothing inside the folder it leads to counts, whether it stands
 * directly in the run's private folder, deeper inside it or in place of the
 * folder itself. A bounded check on the real count over real folders, one
 * case for each place, beside the run's own output and its unchanged copy,
 * which never count. Runs on Windows too
 * (.github/windows-tests/secrets-files-left-links.yml), where each link is a
 * junction.
 */
import { mkdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { snapshot, writeFiles } from "../../../tests/helpers/folderTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { digestFile, filesLeft } from "./recipient";

/** Where the link stands in the run's folder; empty is in place of the folder itself. */
const PLACES = ["linked", "out/linked", "inputs/program/deeper/linked", ""] as const;

it(`counts a link the run left as one file and nothing behind it, in each of ${PLACES.length} places`, async () => {
  const wrong: string[] = [];
  for (const place of PLACES) {
    const root = scratchDir("secrets-files-left-links-");
    const [runDir, outside] = [join(root, "run"), join(root, "outside")];
    writeFiles(outside, ["kept.png", "score.m4a", "stills/day one.png"]);
    writeFiles(runDir, ["out/stdout", "out/stderr"]);
    const copy = join(runDir, "inputs", "program", "make.sh");
    mkdirSync(dirname(copy), { recursive: true });
    writeFileSync(copy, "#!/bin/sh\nexit 3\n");
    const given = [{ path: copy, sha256: await digestFile(copy) }];
    // In place of the folder itself, the run moved its folder away first.
    if (!place) renameSync(runDir, join(root, "moved"));
    else mkdirSync(dirname(join(runDir, place)), { recursive: true });
    // A directory junction on Windows, a symbolic link elsewhere.
    symlinkSync(outside, join(runDir, place), "junction");
    const before = snapshot(outside);

    const count = await filesLeft(runDir, given);

    if (count !== 1) wrong.push(`link at ${place || "the run's folder"}: counted ${count}`);
    if (JSON.stringify(snapshot(outside)) !== JSON.stringify(before))
      wrong.push(`link at ${place || "the run's folder"}: the linked folder changed`);
  }
  expect(wrong).toEqual([]);
});
