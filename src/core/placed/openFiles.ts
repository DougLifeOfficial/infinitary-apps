import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { promisify } from "node:util";
import { hostEnv } from "../hostEnv";

const exec = promisify(execFile);

/**
 * What programs hold open, as the system lists it: lsof on a Mac, /proc on
 * Linux. The reading of the programs holding a closed task's folders
 * (`folderHolders`) and of who asked over a loopback connection
 * (`loopbackCaller`) both read here.
 */

/**
 * What lsof lists for `select`, in numbers rather than names, or null when
 * it could not list. lsof exits 1 when some listing failed, with what it
 * could read on stdout, which is kept; a reading stopped at its time limit
 * is cut short, so it is null.
 */
export async function readLsof(
  select: readonly string[],
  options: { timeoutMs: number; maxBuffer?: number; requireComplete?: boolean },
): Promise<string | null> {
  try {
    // `-b` keeps lsof off the kernel calls that can block on a stuck mount,
    // which once held a whole reading past its time limit.
    const { stdout } = await exec("/usr/sbin/lsof", ["-b", "-n", "-P", "-w", ...select], {
      env: hostEnv({ LC_ALL: "C" }),
      encoding: "utf8",
      timeout: options.timeoutMs,
      ...(options.maxBuffer ? { maxBuffer: options.maxBuffer } : {}),
    });
    return stdout;
  } catch (caught) {
    const failed = caught as { stdout?: unknown; code?: unknown; killed?: boolean };
    return !options.requireComplete &&
      failed.code === 1 &&
      failed.killed !== true &&
      typeof failed.stdout === "string" &&
      failed.stdout.length > 0
      ? failed.stdout
      : null;
  }
}

/** Whether a program is below `ancestor` by the parents in /proc, which stay readable for any program of the account. */
async function procUnder(pid: number, ancestor: number): Promise<boolean> {
  let current = pid;
  for (let hops = 0; hops < 64 && current > 1; hops++) {
    if (current === ancestor) return true;
    const text = await readFile(`/proc/${current}/stat`, "utf8").catch(() => "");
    const fields = text
      .slice(text.lastIndexOf(")") + 1)
      .trim()
      .split(/\s+/);
    const parent = Number(fields[1]);
    if (!Number.isSafeInteger(parent) || parent <= 0) return false;
    current = parent;
  }
  return current === ancestor;
}

export async function procPids(): Promise<number[] | null> {
  try {
    return (await readdir("/proc")).filter((entry) => /^\d+$/.test(entry)).map(Number);
  } catch {
    return null;
  }
}

/**
 * `procOpenFiles` for a reading that must be whole: null when a program's
 * descriptors could not be read, unless the program left, is another
 * account's, or is not under the app (`under`): the crew's programs are none
 * of these, and a user session's own non-dumpable services cannot be read yet
 * never are the crew's.
 */
export async function procOpenFilesChecked(
  pid: number,
  under: number = process.pid,
): Promise<string[] | null> {
  let broken = false;
  const failed = async (error: unknown) => {
    const code = (error as { code?: string }).code;
    if (code === "ENOENT" || code === "ESRCH") return;
    if (code === "EACCES" || code === "EPERM") {
      const owner = await stat(`/proc/${pid}`).catch(() => undefined);
      if (!owner || owner.uid !== process.getuid?.()) return;
      if (!(await procUnder(pid, under))) return;
    }
    broken = true;
  };
  const fds = await readdir(`/proc/${pid}/fd`).catch(async (error) => {
    await failed(error);
    return [] as string[];
  });
  const targets = await Promise.all(
    fds.map((fd) =>
      readlink(`/proc/${pid}/fd/${fd}`).catch(async (error) => {
        await failed(error);
        return "";
      }),
    ),
  );
  return broken ? null : targets.filter((target) => target !== "");
}

export async function procOpenFiles(pid: number): Promise<string[]> {
  const fds = await readdir(`/proc/${pid}/fd`).catch(() => [] as string[]);
  const targets = await Promise.all(
    fds.map((fd) => readlink(`/proc/${pid}/fd/${fd}`).catch(() => "")),
  );
  return targets.filter((target) => target !== "");
}
