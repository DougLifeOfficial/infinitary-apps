import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { DECISION_APPROVAL_VERSION } from "../../src/shared/decisionUses";
import type { LaunchedApp } from "./launch";

/**
 * Jev's stand-in for a journey that must see the app's reviewer question
 * while it is still unanswered: each reviewer question is held until the
 * journey releases it, and any other question is answered at once. A
 * released answer names the model `reviewer(n)` gives for the n-th question
 * (from 0) and, when the directed model cannot review now, `ifNotNow`.
 */

export const STUB_KEY = "ts-live-e2e-0000000000";

type Question = { criteria: Record<string, string> };
export type HeldQuestion = {
  state: Record<string, string>;
  questions: Record<string, Question>;
  /** Sends the answer the app is waiting for. */
  release: () => void;
};
export type HeldJev = {
  server: Server;
  url: string;
  asked: HeldQuestion[];
  /** Releases every question still held, then stops the server. */
  close: () => Promise<void>;
};
export type HeldJevAnswers = {
  /** The `provider/id` of the model the n-th reviewer question picks. */
  reviewer: (question: number) => string;
  ifNotNow?: string;
};

export async function startHeldJev(answers: HeldJevAnswers): Promise<HeldJev> {
  const stub: HeldJev = {
    server: createServer(),
    url: "",
    asked: [],
    close: async () => {
      // A held answer left open would keep the server from closing.
      for (const asked of stub.asked) asked.release();
      await new Promise<void>((resolve) => stub.server.close(() => resolve()));
    },
  };
  stub.server.on("request", (request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      // The app's own reachability read sends no question.
      if (chunks.length === 0) {
        response.writeHead(200, { "content-type": "application/json" });
        response.end("{}");
        return;
      }
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8")) as {
        state: Record<string, string>;
        questions: Record<string, Question>;
      };
      const namedReviewer = answers.reviewer(stub.asked.length);
      const reply = Object.fromEntries(
        Object.entries(body.questions).map(([id, question]) => {
          const options = Object.keys(question.criteria);
          const named =
            id === "reviewer"
              ? options.find((option) => question.criteria[option]?.includes(`(${namedReviewer})`))
              : id === "ifNotNow"
                ? answers.ifNotNow
                : undefined;
          const choice = named ?? options[0] ?? "";
          const confidence = named ? 0.95 : 0;
          return [
            id,
            { type: "choice", choice, confidence, probabilities: { [choice]: confidence } },
          ];
        }),
      );
      const send = (inputTokens: number) => {
        if (response.headersSent) return;
        response.writeHead(200, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            model: "jev-1.13.0",
            answers: reply,
            usage: { input_tokens: inputTokens, output_tokens: 0 },
          }),
        );
      };
      if (!("reviewer" in body.questions)) {
        send(1);
        return;
      }
      stub.asked.push({ state: body.state, questions: body.questions, release: () => send(412) });
    });
  });
  await new Promise<void>((resolve) => stub.server.listen(0, "127.0.0.1", resolve));
  stub.url = `http://127.0.0.1:${(stub.server.address() as AddressInfo).port}/v1/systemone`;
  return stub;
}

/** Gives the launched app the stand-in's key and the captain's approval to ask it. */
export async function approveJev(launched: LaunchedApp): Promise<void> {
  await launched.page.evaluate(
    (key) => window.infinitary.models.setDecisionKey("jev", key),
    STUB_KEY,
  );
  await launched.page.evaluate(
    (version) =>
      window.infinitary.models.setDecisions({
        version: 1,
        answerer: { kind: "native", id: "jev" },
        egress: { jev: { enabled: true, consentedVersion: version } },
      }),
    DECISION_APPROVAL_VERSION,
  );
}
