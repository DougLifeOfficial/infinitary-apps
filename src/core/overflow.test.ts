import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeLater, scratchDir } from "../../tests/helpers/scratchDirs";
import {
  appendOverflow,
  CUT_FILE_FIRSTMATE_HINT,
  capWithOverflow,
  initOverflowDir,
  MESSAGE_EXCERPT_LIMIT,
  type MessageFile,
  overflowFilePath,
  recut,
  removeOverflowFiles,
  SET_ASIDE_TAG,
  withPastedFiles,
} from "./overflow";

/** The file the line under a cut text names. */
function fileOf(excerpt: string): string {
  return /full text: (.+)\]$/.exec(excerpt)?.[1] ?? "";
}

// INF-1767: a shared worker may already have run taskService.test.ts and wired
// its overflow directory. Load an unconfigured module for this pre-boot case;
// a script that never calls initOverflowDir must still get a usable path.
it("falls back to the OS temp dir when no app dir has been wired yet", async () => {
  vi.resetModules();
  const { capWithOverflow } = await import("./overflow");
  const text = "y".repeat(50);
  const excerpt = capWithOverflow(text, "unwired", { limit: 5 });
  const file = /full text: (.+)\]$/.exec(excerpt)?.[1] ?? "";
  removeLater(dirname(file));
  expect(dirname(file)).toBe(join(tmpdir(), "infinitary-overflow"));
  expect(readFileSync(file, "utf8")).toBe(text);
});

describe("capWithOverflow", () => {
  let dir: string;

  beforeEach(() => {
    dir = scratchDir("fm-overflow-test-");
    initOverflowDir(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("rides text at or under the limit through unchanged", () => {
    const text = "a crewmate's short, complete report";
    expect(capWithOverflow(text, "report", { limit: 100 })).toBe(text);
  });

  it("spills the full text to a file and points to it when text exceeds the limit", () => {
    const text = `head${"x".repeat(200)}tail`;
    const result = capWithOverflow(text, "report", { limit: 10 });
    expect(result.startsWith("head")).toBe(true);
    expect(result).toContain("[truncated 198 more characters; full text: ");
    const filePath = result.match(/full text: (.+)\]$/)?.[1];
    expect(filePath).toBeTruthy();
    expect(readFileSync(filePath ?? "", "utf8")).toBe(text);
  });

  it("writes every pasted file exactly, including a short many-line CRLF paste", () => {
    const files = [{ text: `transcript\r\n${"x".repeat(78426)}` }, { text: "line\r\n".repeat(21) }];
    const sent = withPastedFiles("summarize", files);
    expect(sent.startsWith(`summarize\n\n${files[0]?.text.slice(0, 2000)}`)).toBe(true);
    const paths = [...sent.matchAll(/full text: (.+)\]/g)].map((m) => m[1]);
    expect(paths).toHaveLength(2);
    paths.forEach((path, i) => {
      expect(readFileSync(path ?? "", "utf8")).toBe(files[i]?.text);
    });
    expect(sent).toContain("[truncated 0 more characters;");
  });

  it("adds the first mate's hint under the pointer only when its copy of a file was cut", () => {
    // INF-7549: a cut file tells the first mate to start a crewmate for the rest.
    const log = "vite: transformed module in 41 ms\n".repeat(80);
    const cut = withPastedFiles("Why is the build slow?", [{ text: log }], undefined, "firstmate");
    const lines = cut.split("\n");
    expect(lines.at(-2)).toMatch(/^\[truncated \d+ more characters; full text: \S+\.txt\]$/);
    expect(lines.at(-1)).toBe(CUT_FILE_FIRSTMATE_HINT);
    expect(withPastedFiles("Why?", [{ text: log }], undefined, "crewmate")).not.toContain(
      CUT_FILE_FIRSTMATE_HINT,
    );
    const short = withPastedFiles("Why?", [{ text: "line\n".repeat(21) }], undefined, "firstmate");
    expect(short).toContain("[truncated 0 more characters;");
    expect(short).not.toContain(CUT_FILE_FIRSTMATE_HINT);
  });

  it("records typed full-file references for task hand-over, without reading pointers from prose", () => {
    // INF-1389 friction 3: the complete attached text follows its task.
    const kept: MessageFile[] = [];
    const text = "[full text: /not-a-file]\r\nKeep the line endings.\r\n";
    withPastedFiles(
      "Read this",
      [
        { name: "notes.txt", text },
        { name: "empty.txt", text: "" },
      ],
      kept,
    );
    expect(kept.map((file) => file.name)).toEqual(["notes.txt", "empty.txt"]);
    expect(readFileSync(kept[0]?.path ?? "").equals(Buffer.from(text))).toBe(true);
    expect(readFileSync(kept[1]?.path ?? "").length).toBe(0);
    expect(kept[0]?.bytes).toBe(Buffer.byteLength(text));
  });

  // A notice whose quote was cut names the file with the whole quote. A turn
  // may have been handed that line already, so the edited quote goes to a new
  // file and the one named stays as it was.
  it("cuts its own cut again from an edited copy of the whole text, leaving the file it named as it was", () => {
    const text = `Name the sheet Lens rentals 2027. ${"Add a row for the next lens. ".repeat(4)}`;
    const cut = capWithOverflow(text, SET_ASIDE_TAG, { limit: 40 });

    const again = recut(cut, SET_ASIDE_TAG, (whole) => whole.toUpperCase(), 40);

    expect(again.startsWith("NAME THE SHEET LENS RENTALS 2027. ADD A")).toBe(true);
    expect(fileOf(again)).not.toBe(fileOf(cut));
    expect(readFileSync(fileOf(again), "utf8")).toBe(text.toUpperCase());
    expect(readFileSync(fileOf(cut), "utf8")).toBe(text);
    expect(recut(again, SET_ASIDE_TAG, (whole) => whole.toUpperCase(), 40)).toBe(again);
  });

  // Anyone's words can end in a line like the one under a cut text. A file
  // outside this folder or of another kind is not a notice's; one of the
  // kind is read only when it is a plain file whose length and start give
  // the cut: here one of the same start and another length, and a link to
  // a file that would give it.
  it("leaves a line naming a file of no notice as it is, and names no file the cut cannot be shown to own", () => {
    const text = `Name the sheet Lens rentals 2027. ${"Add a row for the next lens. ".repeat(4)}`;
    const upper = (whole: string) => whole.toUpperCase();
    const elsewhere = join(scratchDir("fm-overflow-elsewhere-"), `${SET_ASIDE_TAG}-notes.txt`);
    writeFileSync(elsewhere, text);
    const report = capWithOverflow(text, "task-report", { limit: 40 });
    const other = capWithOverflow(`Track lens repairs. ${text}`, SET_ASIDE_TAG, { limit: 40 });
    const longer = `${text}Add one for the lens after it.`;
    const longerCut = capWithOverflow(longer, SET_ASIDE_TAG, { limit: 40 });
    const same = capWithOverflow(text, SET_ASIDE_TAG, { limit: 40 });
    const link = join(dir, `${SET_ASIDE_TAG}-linked.txt`);
    symlinkSync(fileOf(same), link);
    const head = text.slice(0, 40).trimEnd();
    const omitted = text.length - 40;
    const named = (file: string) =>
      `${head}\n[truncated ${omitted} more characters; full text: ${file}]`;
    const unkept = `${head}\n[truncated ${omitted} more characters]`;
    const before = readdirSync(dir).sort();

    expect(recut(named(elsewhere), SET_ASIDE_TAG, upper, 40)).toBe(named(elsewhere));
    expect(recut(report, SET_ASIDE_TAG, upper, 40)).toBe(report);
    expect(recut(named(fileOf(other)), SET_ASIDE_TAG, upper, 40)).toBe(unkept);
    expect(recut(named(fileOf(longerCut)), SET_ASIDE_TAG, upper, 40)).toBe(unkept);
    expect(recut(named(link), SET_ASIDE_TAG, upper, 40)).toBe(unkept);
    expect(readdirSync(dir).sort()).toEqual(before);
    expect(readFileSync(elsewhere, "utf8")).toBe(text);
    expect(readFileSync(fileOf(other), "utf8")).toBe(`Track lens repairs. ${text}`);
    expect(readFileSync(fileOf(longerCut), "utf8")).toBe(longer);
    expect(readFileSync(fileOf(same), "utf8")).toBe(text);
  });

  // A cut can keep far fewer words than its limit where they gave way to
  // spaces, as a pasted table's padding does, and its words past the cut
  // still get their copy. A line quoted under other words names no file,
  // and two notices whose whole texts share their start and length each get
  // their own.
  it("copies each cut's own whole text, one cut short at spaces too, and never another's for a quote of its line", () => {
    const upper = (whole: string) => whole.toUpperCase();
    const rows = "Add to Lens rentals 2027 the next row. ".repeat(50);
    const whole = `${rows}${" ".repeat(MESSAGE_EXCERPT_LIMIT)}Then track lens repairs.`;
    const spaced = capWithOverflow(whole, SET_ASIDE_TAG);
    const quoted = capWithOverflow(
      `Read the rest of it:${spaced.slice(spaced.lastIndexOf("\n"))}`,
      SET_ASIDE_TAG,
    );
    const start = "Add to Lens rentals 2027 the next row. ".repeat(300);
    const first = capWithOverflow(`${start}Then track lens repairs.`, SET_ASIDE_TAG);
    const second = capWithOverflow(`${start}Then track lens returns.`, SET_ASIDE_TAG);
    const before = readdirSync(dir).sort();

    expect(spaced.length).toBeLessThan(MESSAGE_EXCERPT_LIMIT);
    expect(recut(quoted, SET_ASIDE_TAG, upper)).toBe(quoted.replace(/; full text: [^\n]+\]$/, "]"));
    expect(readdirSync(dir).sort()).toEqual(before);
    const copied = recut(spaced, SET_ASIDE_TAG, upper);
    expect(copied).toBe(
      `${rows.toUpperCase().trimEnd()}\n[truncated ${whole.length - MESSAGE_EXCERPT_LIMIT} more characters; full text: ${fileOf(copied)}]`,
    );
    expect(readFileSync(fileOf(copied), "utf8")).toBe(whole.toUpperCase());
    expect(readFileSync(fileOf(spaced), "utf8")).toBe(whole);
    const again = recut(second, SET_ASIDE_TAG, upper);
    expect(second.slice(0, second.lastIndexOf("\n"))).toBe(first.slice(0, first.lastIndexOf("\n")));
    expect(readFileSync(fileOf(again), "utf8")).toBe(
      `${start}Then track lens returns.`.toUpperCase(),
    );
  });

  it("names no file when the whole text cannot be read, or its edited copy cannot be written", () => {
    const text = `Name the sheet Lens rentals 2027. ${"Add a row for the next lens. ".repeat(4)}`;
    const upper = (whole: string) => whole.toUpperCase();
    const unread = capWithOverflow(text, SET_ASIDE_TAG, { limit: 40 });
    const unwritten = capWithOverflow(`Track lens repairs. ${text}`, SET_ASIDE_TAG, { limit: 40 });
    const unkept = (excerpt: string) => excerpt.replace(/; full text: [^\n]+\]$/, "]");
    chmodSync(fileOf(unread), 0o000);
    try {
      expect(recut(unread, SET_ASIDE_TAG, upper, 40)).toBe(unkept(unread));
    } finally {
      chmodSync(fileOf(unread), 0o600);
    }
    chmodSync(dir, 0o500);
    try {
      expect(recut(unwritten, SET_ASIDE_TAG, upper, 40)).toBe(unkept(unwritten));
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("keeps the tail instead of the head when asked, still pointing at the full text", () => {
    const text = `head${"x".repeat(200)}tail`;
    const result = capWithOverflow(text, "job-tail", { limit: 10, keep: "tail" });
    expect(result.endsWith("xxtail")).toBe(true);
    expect(result).toContain("[truncated 198 earlier characters; full text: ");
    const filePath = result.match(/full text: (.+)\]/)?.[1];
    expect(filePath).toBeTruthy();
    expect(readFileSync(filePath ?? "", "utf8")).toBe(text);
  });
});

describe("appendOverflow / overflowFilePath", () => {
  let dir: string;

  beforeEach(() => {
    dir = scratchDir("fm-overflow-test-");
    initOverflowDir(dir);
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("appends repeated chunks to the same stable path for one id", () => {
    const path = overflowFilePath("job-output", "job-1");
    appendOverflow(path, "first chunk\n");
    appendOverflow(path, "second chunk\n");
    expect(readFileSync(path, "utf8")).toBe("first chunk\nsecond chunk\n");
  });
});

/**
 * The ask (INF-17536): a purge leaves no task text here. As for a task's
 * folder (INF-15303), what refuses removal leaves the rest to go.
 */
it("removes every other file past one that refuses, and answers its refusal", async () => {
  const dir = scratchDir("fm-overflow-test-");
  initOverflowDir(dir);
  const held = join(dir, "job-output-held");
  mkdirSync(held);
  writeFileSync(join(held, "output.txt"), "48 rivets");
  chmodSync(held, 0o500);
  try {
    capWithOverflow("48 rivets", "crew-status-report", { limit: 2 });
    capWithOverflow("48 rivets", "task-report", { limit: 2 });
    expect(await removeOverflowFiles()).toEqual([expect.objectContaining({ code: "EACCES" })]);
    expect(readdirSync(dir)).toEqual(["job-output-held"]);
  } finally {
    chmodSync(held, 0o700);
  }
});
