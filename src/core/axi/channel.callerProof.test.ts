import { type ChildProcess, execFile, spawn } from "node:child_process";
import type { CallerProof } from "@shared/callerProof";
import { describe, expect, it } from "vitest";
import { BIN_DIR, channelFixture } from "../../../tests/helpers/axiChannelFixture";
import { bundleAxiProcess } from "../../../tests/helpers/axiProcessBundle";
import type { TaskIntegrations } from "../integrations";
import { crewCommandTool } from "./crewCommandTool";

const { openChannel } = channelFixture(bundleAxiProcess);

// Intent: INA-6 part 1: a task's integrations call carries a typed proof of who called. No program is
// proven to be its task's yet (no reading of who called is trusted), so every call carries the same
// unproven fact, whichever program sent it, and no other command carries one.
describe.skipIf(process.platform === "win32")(
  "a task's integrations call carries its proof",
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
    const CALL = 'infinitary-integrations-axi call GitHub read "{}"';

    it("is unproven, unsupported, from a task's own shell and from the in-process command tool, and none for a list", async () => {
      const channel = await openChannel();
      const reach = recording();
      const a = channel.grant("task-a", { integrations: reach });
      const shell = spawn("/bin/sh", ["-c", CALL], {
        stdio: "ignore",
        env: {
          PATH: [...a.path, process.env.PATH ?? ""].join(":"),
          HOME: process.env.HOME ?? "",
          ...a.env,
        },
      });
      expect(await exited(shell)).toBe(0);
      expect(reach.proofs).toEqual([{ status: "unproven", reason: "unsupported" }]);

      const answer = await crewCommandTool(a, process.cwd()).run({ command: CALL });
      expect(answer.text).toContain("{}");
      expect(reach.proofs.at(-1)).toEqual({ status: "unproven", reason: "unsupported" });

      const listed = await new Promise<string>((resolve) =>
        execFile(
          "/bin/sh",
          ["-c", "infinitary-integrations-axi"],
          { env: { PATH: [BIN_DIR, process.env.PATH].join(":"), ...a.env } },
          (_error, stdout) => resolve(stdout),
        ),
      );
      expect(listed).toContain("integrations");
      expect(reach.proofs).toHaveLength(2);
    });
  },
);
