import { type ChildProcess, execFile, spawn } from "node:child_process";
import type { CallerProof } from "@shared/callerProof";
import { describe, expect, it } from "vitest";
import { BIN_DIR, channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import { descriptorsWholeHere, universeWholeHere } from "../../../tests/helpers/procWhole";
import type { TaskIntegrations } from "../integrations";
import { type LoopbackEnds, loopbackPeers } from "../placed/loopbackCaller";
import { readProcesses } from "../placed/processResources";
import { processRoots } from "../placed/processRoots";
import { ShellGroups } from "../placed/shellGroups";
import { proofBoundMs, type TaskShell } from "./channel";
import { crewCommandTool } from "./crewCommandTool";

const { openChannel } = channelFixture(bundleAxiProcess);

// Intent: INA-6 part 1, "Caller proven": the task channel names a task by its key
// file alone, so it also says whether the program that called is that task's own,
// read from the process table as the command door reads it. Real launcher, real
// shells, real curl and the real process table; nothing here reads the proof yet.
describe.skipIf(process.platform !== "linux")(
  "a task's integrations call is proven by who made it",
  () => {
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

    /** The real reader where this system shows every program; elsewhere (a namespace) the same reader told so, which the next test shows it needs. */
    const here = async () =>
      (await universeWholeHere())
        ? {}
        : {
            callerReader: (at: LoopbackEnds) =>
              loopbackPeers(at, true, undefined, async () => true),
          };

    const CALL = 'infinitary-integrations-axi call GitHub read "{}"';

    it("proves a call from a program under the task's own root, and no other", async (ctx) => {
      if (!(await descriptorsWholeHere())) return ctx.skip();
      const roots = new Map<number, string>();
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => roots,
        ...(await here()),
      });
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

    it("reads a call unreadable, not proven, where some program's descriptors are closed to the app", async (ctx) => {
      if (await descriptorsWholeHere()) return ctx.skip();
      const roots = new Map<number, string>();
      const channel = await openChannel(undefined, undefined, { processRoots: () => roots });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const own = start(a, CALL);
      roots.set(own.pid ?? 0, "task-a");
      expect(await exited(own)).toBe(0);
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unreadable" });
    });

    it("reads a call unreadable where the system does not show every program, even when the caller is the task's own root", async () => {
      const roots = new Map<number, string>();
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => roots,
        callerReader: (at) => loopbackPeers(at, true, undefined, async () => false),
      });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const own = start(a, CALL);
      roots.set(own.pid ?? 0, "task-a");
      expect(await exited(own)).toBe(0);
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unreadable" });
    });

    it("proves a Claude subagent's command as its parent task, since it runs under the same client", async (ctx) => {
      if (!(await descriptorsWholeHere())) return ctx.skip();
      const roots = new Map<number, string>();
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => roots,
        ...(await here()),
      });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      // The client is task A's root; the subagent's shell is a child of it, two programs below.
      const client = start(a, `/bin/sh -c '/bin/sh -c "${CALL}"; exit $?'`);
      roots.set(client.pid ?? 0, "task-a");
      expect(await exited(client)).toBe(0);
      expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });
    });

    it("leaves a program unproven when only a kept shell group names its task, since a claim is not verified against the task's root", async (ctx) => {
      if (!(await descriptorsWholeHere())) return ctx.skip();
      const groups = new ShellGroups();
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => new Map(),
        ...(await here()),
        shellGroups: groups,
      });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const kept = start(a, `sleep 1; ${CALL}; exit $?`, true);
      groups.add(kept.pid ?? 0, "task-a", await birthOf(kept));
      expect(await exited(kept)).toBe(0);
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "no-task" });
    });

    it("leaves the in-process command tool's call unproven, since the app's process serves every session", async (ctx) => {
      if (!(await descriptorsWholeHere())) return ctx.skip();
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => new Map(),
        ...(await here()),
      });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const answer = await crewCommandTool(a, process.cwd()).run({
        command: "infinitary-integrations-axi call GitHub read '{}'",
      });
      expect(answer.text).toContain("{}");
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unsupported" });
    });

    it("reads the caller only for a call, never for a list", async () => {
      const reads: LoopbackEnds[] = [];
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => new Map(),
        callerReader: async (ends) => {
          reads.push(ends);
          return { status: "unreadable" };
        },
      });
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
      expect(reads).toEqual([]);
      await exited(start(a, CALL));
      expect(reads).toHaveLength(1);
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unreadable" });
    });

    /** A channel whose caller reading waits until released, and says when a call has entered it. */
    async function heldReading() {
      let release: () => void = () => {};
      let entered: () => void = () => {};
      let heldOnce = false;
      let stopped: () => void = () => {};
      const stops = new Promise<void>((resolve) => {
        stopped = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const reading = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const channel = await openChannel(undefined, undefined, {
        processRoots: () => new Map(),
        callerReader: async (_ends, signal) => {
          // Only the first call is held; a later one is a barrier that comes straight back.
          if (heldOnce) return { status: "unreadable" };
          heldOnce = true;
          signal.addEventListener("abort", () => stopped());
          entered();
          await held;
          return { status: "unreadable" };
        },
      });
      return { channel, release, reading, stops };
    }

    it("never calls an integration binding replaced while the caller was being read", async () => {
      const { channel, release, reading } = await heldReading();
      const old = recording();
      const a = channel.grant("task-a", { integrations: old });
      const replacement = recording();
      const running = exited(start(a, CALL));
      await reading;
      channel.grant("task-a", { integrations: replacement });
      release();
      await running;
      expect(old.proofs).toEqual([]);
      expect(replacement.proofs).toEqual([]);
    });

    it("starts no call once its request ended while the caller was being read", async () => {
      const { channel, release, reading, stops } = await heldReading();
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const running = start(a, CALL, true);
      await reading;
      process.kill(-(running.pid ?? 0), "SIGKILL");
      // The channel heard the connection close: it stopped the request's own reading.
      await stops;
      release();
      // A second call, read straight back, answers after the ended one was let go.
      expect(await exited(start(a, CALL))).toBe(0);
      expect(reach.proofs).toEqual([{ status: "unproven", reason: "unreadable" }]);
    });

    it("holds a call for the lookup only as long as half of what a capped shell has left", () => {
      expect(proofBoundMs(undefined)).toBe(5000);
      expect(proofBoundMs(Date.now() + 60_000)).toBe(5000);
      expect(proofBoundMs(Date.now() + 1_000)).toBeLessThanOrEqual(500);
      expect(proofBoundMs(Date.now() - 1)).toBe(0);
    });

    it("stamps no birth on a root the app did not start", async () => {
      // Program 1 stands for a program that took a launched root's number: not the app's own descendant.
      const child = spawn("/bin/sleep", ["3"], { stdio: "ignore" });
      const release = processRoots.addCaller(1, "task-a");
      const own = processRoots.addCaller(child.pid ?? 0, "task-a");
      try {
        await expect
          .poll(() => processRoots.birthOf(child.pid ?? 0), { timeout: 1_500 })
          .toBeDefined();
        // The reading for program 1 began first; a table read after it settles has seen it done.
        await readProcesses();
        expect(processRoots.birthOf(1)).toBeUndefined();
      } finally {
        own();
        release();
        child.kill();
      }
    });

    it("keeps a newer registration of a number when an older one is released", async () => {
      const pid = process.pid;
      const first = processRoots.addCaller(pid, "task-a");
      const second = processRoots.add(pid, "task-b", false, false);
      try {
        first();
        expect(processRoots.read().get(pid)).toBe("task-b");
        expect(processRoots.readCallers().has(pid)).toBe(false);
      } finally {
        second();
      }
      expect(processRoots.read().has(pid)).toBe(false);
    });

    it("proves through the registry's own roots only once their births are read", async (ctx) => {
      if (!(await descriptorsWholeHere())) return ctx.skip();
      const channel = await openChannel(undefined, undefined, { ...(await here()) });
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const child = start(a, `sleep 2; ${CALL}`);
      const release = processRoots.addCaller(child.pid ?? 0, "task-a");
      try {
        await expect
          .poll(() => processRoots.birthOf(child.pid ?? 0), { timeout: 1_500 })
          .toBeDefined();
        expect(await exited(child)).toBe(0);
        expect(reach.proofs.at(-1)).toEqual({ status: "proven", taskId: "task-a" });
      } finally {
        release();
      }
    });
  },
);
