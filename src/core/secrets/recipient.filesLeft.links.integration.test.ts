/**
 * The rule that a Secrets run's receipt never counts through a link: a link
 * the run left, a Windows junction included, is one file removed, nothing in
 * the folder it leads to counts, and removing the run's folder takes the link
 * alone, whether it stands directly in the run's private folder, deeper
 * inside it or in place of the folder itself. A bounded check through the
 * real recipient, one run of a real Node program for each place, beside the
 * run's own output and its unchanged copy, which never count. Runs on
 * Windows too (.github/windows-tests/secrets-files-left-links.yml), where
 * each link is a junction. There alone, the junction in place of the folder
 * comes with no run: the real count and removal meet it after the prepare,
 * so a pass there proves those two, not a receipt through a run.
 *
 * Integration budget (docs/test-cohorts.md): each case with a run starts one
 * short Node program, the slowest 0.29 s at its fastest of three runs on
 * Linux, so vitest's 5 s default.
 */
import {
  lstatSync,
  mkdirSync,
  realpathSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { snapshot, writeFiles } from "../../../tests/helpers/folderTrip";
import { scratchDir } from "../../../tests/helpers/scratchDirs";
import { filesLeft, prepareRecipient } from "./recipient";

/**
 * Where the run puts its link, from its folder; `folder` is in place of the
 * folder itself. Windows refuses to move a folder while a file under it is
 * open, as the run's output files are until its count, so there the case in
 * place of the folder plants its junction between the prepare and the count.
 */
const PLACES = [
  "linked",
  "out/linked",
  "inputs/program/deeper/linked",
  ...(process.platform === "win32" ? [] : ["folder"]),
];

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

/** A prepared run of `make.cjs` beside a folder of files outside the run. */
async function prepared(place: string) {
  const root = realpathSync(scratchDir("secrets-files-left-links-"));
  const cwd = join(root, "project");
  const outside = join(root, "outside");
  const runDir = join(root, "run");
  writeFiles(outside, ["kept.png", "score.m4a", "stills/day one.png"]);
  mkdirSync(cwd);
  writeFileSync(join(cwd, "make.cjs"), MAKE);
  const recipient = await prepareRecipient(
    { argv: [process.execPath, "make.cjs", place, outside], cwd, env: { KEY: "image-key" } },
    runDir,
    process.env.PATH ?? "",
  );
  if ("refused" in recipient) throw new Error(`Refused: ${recipient.refused}`);
  return { outside, runDir, recipient, before: snapshot(outside) };
}

it.each(PLACES)(
  "counts a link the run left at %s as one file removed and nothing behind it",
  async (place) => {
    const { outside, runDir, recipient, before } = await prepared(place);

    const ended = await recipient.launch(
      { KEY: Buffer.from("invented-image-key") },
      process.env,
      () => true,
    );
    await recipient.dispose();

    expect(ended).toEqual({ exitCode: 0, filesRemoved: 1 });
    expect(lstatSync(runDir, { throwIfNoEntry: false })).toBeUndefined();
    expect(snapshot(outside)).toEqual(before);
  },
);

it.runIf(process.platform === "win32")(
  "counts a junction in place of the run's folder as one file removed and removes it alone",
  async () => {
    const { outside, runDir, recipient, before } = await prepared("folder");
    renameSync(runDir, `${runDir}-moved`);
    symlinkSync(outside, runDir, "junction");

    expect(await filesLeft(runDir, [])).toBe(1);
    await recipient.dispose();

    expect(lstatSync(runDir, { throwIfNoEntry: false })).toBeUndefined();
    expect(snapshot(outside)).toEqual(before);
  },
);
