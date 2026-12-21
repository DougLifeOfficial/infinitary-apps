import { type ChildProcess, execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { request } from "node:http";
import type { CallerProof } from "@shared/callerProof";
import { describe, expect, it } from "vitest";
import { BIN_DIR, channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import type { TaskIntegrations } from "../integrations";
import { readProcesses } from "../placed/processResources";
import { ShellGroups } from "../placed/shellGroups";
import type { TaskShell } from "./channel";
import { crewCommandTool } from "./crewCommandTool";

const { openChannel } = channelFixture(bundleAxiProcess);

// Intent: INA-6 part 1, "Caller proven": the task channel names a task by its key
// file alone, so it also says whether the program that called is that task's own,
// read from the process table as the command door reads it. Real launcher, real
// shells, real curl and the real process table; nothing here reads the proof yet.
describe("a task's integrations call is proven by who made it", () => {
  /** A task's reach that records the proof each call carried. */
  function recording(): TaskIntegrations & { proofs: (CallerProof | undefined)[] } {
    const proofs: (CallerProof | undefined)[] = [];
    return {
      proofs,
      list: async () => [],
      show: async () => ({}),
      call: async (_name, _action, _input, _signal, _reason, proof) => {
        proofs.push(proof);
        return { text: "{}" };
      },
    };
  }

  const exited = (child: ChildProcess) =>
    new Promise<number>((resolve) => child.once("exit", (code) => resolve(code ?? 1)));

  /** Start `script` in a shell holding `granted`'s key, as a task's shell does; the shell's own number is returned before it runs the script. */
  function start(granted: TaskShell, script: string, detached = false): ChildProcess {
    return spawn("/bin/sh", ["-c", script], {
      detached,
      stdio: "ignore",
      env: {
        PATH: [...granted.path, process.env.PATH ?? ""].join(":"),
        HOME: process.env.HOME ?? "",
        ...granted.env,
      },
    });
  }

  /** The birth stamp the app reads for a running shell, as `claimShellGroup` keeps it. */
  async function birthOf(child: ChildProcess): Promise<string> {
    const row = (await readProcesses())?.find((entry) => entry.pid === child.pid);
    if (!row) throw new Error("the shell ended before its birth was read");
    return row.started;
  }

  const CALL = 'infinitary-integrations-axi call GitHub read "{}"';

  it("proves a call from a program under the task's own root, and no other", async () => {
    const roots = new Map<number, string>();
    const channel = await openChannel(undefined, undefined, { processRoots: () => roots });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    const b = channel.grant("task-b", { integrations: recording() });

    // Task A's shell job, the root a Pi job registers, runs the command.
    const own = start(a, CALL);
    roots.set(own.pid ?? 0, "task-a");
    expect(await exited(own)).toBe(0);
    expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });

    // A program in task B's shell holding task A's key is another task's.
    const other = start(a, CALL);
    roots.set(other.pid ?? 0, "task-b");
    expect(await exited(other)).toBe(0);
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "another-task" });

    // A shell no task registered, as one the person started would be, is no task's.
    const none = start(a, CALL);
    roots.clear();
    expect(await exited(none)).toBe(0);
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "no-task" });
    expect(b.env.INFINITARY_AXI_KEY).not.toBe(a.env.INFINITARY_AXI_KEY);
  });

  it("proves a Claude subagent's command as its parent task, since it runs under the same client", async () => {
    const roots = new Map<number, string>();
    const channel = await openChannel(undefined, undefined, { processRoots: () => roots });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    // The client is task A's root; the subagent's shell is a child of it, two programs below.
    const client = start(a, `/bin/sh -c '/bin/sh -c "${CALL}"; exit $?'`);
    roots.set(client.pid ?? 0, "task-a");
    expect(await exited(client)).toBe(0);
    expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });
  });

  it("proves a program only through a kept group whose live leader has its birth stamp, never one whose leader is gone", async () => {
    const roots = new Map<number, string>();
    const groups = new ShellGroups();
    const channel = await openChannel(undefined, undefined, {
      processRoots: () => roots,
      shellGroups: groups,
    });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    // No root is registered: only the kept group can name the task. The shell leads its own group
    // and runs the call while it lives (a program left behind after the shell ends has no leader to read).
    const alive = `${CALL}; exit $?`;
    const unkept = start(a, alive, true);
    await exited(unkept);
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "no-task" });

    const kept = start(a, `sleep 1; ${alive}`, true);
    groups.add(kept.pid ?? 0, "task-a", await birthOf(kept));
    await exited(kept);
    expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });

    // Kept for task B, the same program holding A's key is another task's.
    const foreign = start(a, `sleep 1; ${alive}`, true);
    groups.add(foreign.pid ?? 0, "task-b", await birthOf(foreign));
    await exited(foreign);
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "another-task" });

    // The shell ends before its background program calls, so no live leader names the group.
    const left = `(sleep 2; ${CALL}) & sleep 1; exit 0`;
    const orphan = start(a, left, true);
    groups.add(orphan.pid ?? 0, "task-a", await birthOf(orphan));
    await exited(orphan);
    await expect.poll(() => reach.proofs.length, { timeout: 15_000 }).toBe(4);
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "no-task" });
  });

  it("proves the in-process command tool by its session", async () => {
    const channel = await openChannel(undefined, undefined, { processRoots: () => new Map() });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    const answer = await crewCommandTool(a, process.cwd()).run({
      command: "infinitary-integrations-axi call GitHub read '{}'",
    });
    expect(answer.text).toContain("{}");
    expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });
  });

  it("leaves a call from the app's own process unproven when no in-process tool holds its key", async () => {
    const channel = await openChannel(undefined, undefined, { processRoots: () => new Map() });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    const key = readFileSync(a.env.INFINITARY_AXI_KEY ?? "", "utf8").trim();
    const colon = key.indexOf(":");
    const body = new URLSearchParams([
      ["tool", "infinitary-integrations-axi"],
      ["arg", "call"],
      ["arg", "GitHub"],
      ["arg", "read"],
      ["arg", "{}"],
    ]).toString();
    await new Promise<void>((resolve, reject) => {
      const sent = request(
        `http://${a.env.INFINITARY_AXI_ADDRESS}/run`,
        {
          method: "POST",
          headers: {
            [key.slice(0, colon).trim()]: key.slice(colon + 1).trim(),
            "content-type": "application/x-www-form-urlencoded",
          },
        },
        (response) => {
          response.resume();
          response.on("end", resolve);
        },
      );
      sent.on("error", reject);
      sent.end(body);
    });
    expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unsupported" });
  });

  it("carries no proof for a command that does not call an integration", async () => {
    const channel = await openChannel(undefined, undefined, { processRoots: () => new Map() });
    const reach = recording();
    const a = channel.grant("task-a", { integrations: reach });
    const listed = await new Promise<string>((resolve) =>
      execFile(
        "/bin/sh",
        ["-c", "infinitary-integrations-axi"],
        { env: { PATH: [BIN_DIR, process.env.PATH].join(":"), ...a.env } },
        (_error, stdout) => resolve(stdout),
      ),
    );
    expect(listed).toContain("integrations");
    expect(reach.proofs).toEqual([]);
  });
});
