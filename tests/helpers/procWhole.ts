import { readdir, readlink } from "node:fs/promises";

/**
 * Whether every program's descriptors can be read here, which a proof of who
 * called needs (`procOpenFilesChecked`). A desktop session's non-dumpable
 * services close theirs, so the real-process proof tests run where the table
 * is whole, such as a CI runner or a user and process namespace (`unshare -rpf --mount-proc`).
 * Read here on its own, so a change to the reader the proof uses cannot decide which tests run.
 */
export async function descriptorsWholeHere(): Promise<boolean> {
  const gone = (error: unknown) =>
    ["ENOENT", "ESRCH"].includes((error as { code?: string }).code ?? "");
  const pids = (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry));
  for (const pid of pids) {
    try {
      for (const fd of await readdir(`/proc/${pid}/fd`))
        await readlink(`/proc/${pid}/fd/${fd}`).catch((error) => {
          if (!gone(error)) throw error;
        });
    } catch (error) {
      if (!gone(error)) return false;
    }
  }
  return true;
}
