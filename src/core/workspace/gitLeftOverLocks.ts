import { lstat, unlink } from "node:fs/promises";
import { join, relative } from "node:path";
import { entriesOf, kindAt, walk } from "../files/noFollow";

/**
 * How old an empty lock must be before the app takes it as left over. Git
 * holds a ref's lock for one command's update of its refs: milliseconds, or
 * as long as a reference-transaction hook runs. An hour is far past either.
 */
export const LEFT_OVER_AFTER_MS = 60 * 60 * 1000;

/**
 * Removes each lock on a ref or its history in the git folder `gitFolder`
 * that a stopped git left, and returns their paths inside it.
 *
 * Git makes a ref's lock empty and writes into it only to set a new value, so
 * a git stopped between making one and noting it for removal leaves it empty,
 * and every later command that takes that ref fails on it, the cleanup's
 * pass over every ref's history among them (INF-14069). A lock counts as left
 * over when it is a plain empty file at least `LEFT_OVER_AFTER_MS` old, at
 * `HEAD.lock` or under `refs/` or `logs/`, in the git folder or in a working
 * copy's own folder under `worktrees/`. The age is read without asking which
 * programs run, so it holds the same on every system and for programs other
 * than git that take the same locks. A link, a Windows junction included, is
 * never followed: not at `refs`, `logs`, `worktrees` or a working copy's own
 * folder, nor anywhere inside them, so no lock outside the git folder goes.
 */
export async function removeLeftOverLocks(
  gitFolder: string,
  now: number = Date.now(),
): Promise<string[]> {
  const worktrees = join(gitFolder, "worktrees");
  const ownFolders = ((await realFolder(worktrees)) ? await entriesOf(worktrees) : [])
    .filter((entry) => entry.kind === "folder")
    .map((entry) => join(worktrees, entry.name));
  const locks: string[] = [];
  for (const folder of [gitFolder, ...ownFolders]) {
    locks.push(join(folder, "HEAD.lock"));
    for (const top of ["refs", "logs"]) locks.push(...(await locksUnder(join(folder, top))));
  }
  const removed: string[] = [];
  for (const lock of locks)
    if (await removeIfLeftOver(lock, now)) removed.push(relative(gitFolder, lock));
  return removed;
}

/** Each `.lock` file under a real folder at `folder`, walked without following a link. */
async function locksUnder(folder: string): Promise<string[]> {
  const locks: string[] = [];
  if (!(await realFolder(folder))) return locks;
  await walk(folder, ({ name, kind }) => {
    if (kind === "file" && name.endsWith(".lock")) locks.push(join(folder, ...name.split("/")));
    return kind === "folder";
  });
  return locks;
}

/** Whether a folder, never a link to one, stands at `path`. */
async function realFolder(path: string): Promise<boolean> {
  const kind = await kindAt(path).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOTDIR") return undefined;
    throw error;
  });
  return kind === "folder";
}

async function removeIfLeftOver(lock: string, now: number): Promise<boolean> {
  const found = await lstat(lock).catch(() => undefined);
  if (!found?.isFile() || found.size !== 0 || now - found.mtimeMs < LEFT_OVER_AFTER_MS)
    return false;
  // A lock its git released meanwhile is gone, and on Windows one a program
  // still has open cannot be removed; either way it is not this app's to count.
  return unlink(lock).then(
    () => true,
    () => false,
  );
}
