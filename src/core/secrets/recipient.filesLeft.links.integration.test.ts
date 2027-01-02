/**
 * The rule that a Secrets run's receipt never counts through a link: a link
 * the run left, a Windows junction included, is one file removed, nothing in
 * the folder it leads to counts, and removing the run's folder takes the link
 * alone, whether it stands directly in the run's private folder, deeper
 * inside it or in place of the folder itself. A bounded check through the
 * real recipient, one run of a real Node program for each place, beside the
 * run's own output and its unchanged copy, which never count. Runs on
 * Windows too (.github/windows-tests/secrets-files-left-links.yml), where
 * each link is a junction.
 *
 * Integration budget (docs/test-cohorts.md): each case starts one short Node
 * program.
 */
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { snapshot, writeFiles } from "../../../tests/helpers/folderTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { prepareRecipient } from "./recipient";

/** Where the run puts its link, from its folder; `folder` is in place of the folder itself. */
const PLACES = ["linked", "out/linked", "inputs/program/deeper/linked", "folder"] as const;

// The run finds its folder from its own copy's place, as a script saving beside itself does.
const MAKE = `const { mkdirSync, renameSync, symlinkSync } = require("node:fs");
const { dirname, join } = require("node:path");
const [place, outside] = process.argv.slice(2);
const runDir = join(dirname(process.argv[1]), "..", "..");
if (place === "folder") renameSync(runDir, runDir + "-moved");
else mkdirSync(dirname(join(runDir, place)), { recursive: true });
// A directory junction on Windows, a symbolic link elsewhere.
symlinkSync(outside, place === "folder" ? runDir : join(runDir, place), "junction");
`;

it(`counts a link the run left as one file removed and nothing behind it, in each of ${PLACES.length} places`, {
  timeout: 30_000,
}, async () => {
  const wrong: string[] = [];
  for (const place of PLACES) {
    const root = realpathSync(scratchDir("secrets-files-left-links-"));
    const cwd = join(root, "project");
    const outside = join(root, "outside");
    const runDir = join(root, "run");
    writeFiles(outside, ["kept.png", "score.m4a", "stills/day one.png"]);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "make.cjs"), MAKE);
    const before = snapshot(outside);
    const recipient = await prepareRecipient(
      { argv: [process.execPath, "make.cjs", place, outside], cwd, env: { KEY: "image-key" } },
      runDir,
      process.env.PATH ?? "",
    );
    if ("refused" in recipient) throw new Error(`Refused: ${recipient.refused}`);

    const ended = await recipient.launch(
      { KEY: Buffer.from("invented-image-key") },
      process.env,
      () => true,
    );
    await recipient.dispose();

    const at = `link at ${place}`;
    if (JSON.stringify(ended) !== JSON.stringify({ exitCode: 0, filesRemoved: 1 }))
      wrong.push(`${at}: ended ${JSON.stringify(ended)}`);
    if (lstatSync(runDir, { throwIfNoEntry: false }))
      wrong.push(`${at}: the run's folder or its link is still there`);
    if (JSON.stringify(snapshot(outside)) !== JSON.stringify(before))
      wrong.push(`${at}: the linked folder changed`);
  }
  expect(wrong).toEqual([]);
});
