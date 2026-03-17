import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  clearFastTestEnv,
  loadRunCronIsolatedAgentTurn,
  mockRunCronFallbackPassthrough,
  resetRunCronIsolatedAgentTurnHarness,
  resolveCronSessionMock,
  restoreFastTestEnv,
} from "./run.test-harness.js";

const runCronIsolatedAgentTurn = await loadRunCronIsolatedAgentTurn();

function makeForkMainParams() {
  return {
    cfg: {},
    deps: {} as never,
    job: {
      id: "job-1",
      name: "Fork main job",
      schedule: { kind: "at", at: new Date().toISOString() },
      sessionTarget: "fork-main",
      payload: { kind: "agentTurn", message: "Summarize" },
      delivery: { mode: "none" },
    } as never,
    message: "Summarize",
    sessionKey: "cron:job-1",
    deliveryContract: "shared" as const,
  };
}

describe("runCronIsolatedAgentTurn fork-main", () => {
  let previousFastTestEnv: string | undefined;

  beforeEach(() => {
    previousFastTestEnv = clearFastTestEnv();
    resetRunCronIsolatedAgentTurnHarness();
    mockRunCronFallbackPassthrough();
  });

  afterEach(() => {
    restoreFastTestEnv(previousFastTestEnv);
  });

  it("passes forceNew and forkSourceSessionKey to resolveCronSession when sessionTarget is fork-main", async () => {
    await runCronIsolatedAgentTurn(makeForkMainParams());

    expect(resolveCronSessionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        forceNew: true,
        forkSourceSessionKey: "agent:default:cron:test",
      }),
    );
  });
});
