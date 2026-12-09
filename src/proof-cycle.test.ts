import { describe, expect, it } from "vitest";
import { detectProofCycle, productChangedBetweenProves } from "./proof-cycle.js";
import { applyReadyToHealth, emptyReady } from "./ready.js";
import type { Health, ProofCaseResult, ProofRun, ReadyMeter } from "./types.js";

const HASH = "same-spec-hash";

function passed(id: string): ProofCaseResult {
  return {
    id,
    kind: "allow",
    verdict: "pass",
    noul: 0.91,
    message: `${id} outcome matched (noul 0.91).`,
  };
}

function failedEmptyList(id: string, noul = 0.03): ProofCaseResult {
  return {
    id,
    kind: "allow",
    verdict: "fail",
    noul,
    message: `${id} outcome did not match (noul ${noul.toFixed(2)}).`,
  };
}

function report(failId: string, noul = 0.03, extra: Partial<ProofRun> = {}): ProofRun {
  const passedIds = Array.from({ length: 10 }, (_, index) => `UC-${String(index + 1).padStart(3, "0")}`);
  return {
    specHash: HASH,
    checkedAt: "2026-12-08T00:00:00.000Z",
    boot: { ok: true },
    cases: [...passedIds.map(passed), failedEmptyList(failId, noul)],
    ...extra,
  };
}

const fixtureEvidence = {
  productChanged: false,
  planText: "Do not change the product. Schema delta: none.",
  answersText: "Should every role share one seed? Yes. Lock one shared seed.",
  cases: [
    {
      id: "UC-011",
      preconditions: "The signed-in role has no rows.",
      outcome: "The list is empty.",
      steps: ["Open the list"],
    },
  ],
};

const ready: ReadyMeter = {
  ...emptyReady("passed"),
  state: "ready",
  jevCurrent: true,
  packNoul: 0.88,
};

function healthWithProof(proof: Health["proof"]): Health {
  return {
    requirementId: "pack",
    spec: { state: "valid", findings: [] },
    ready,
    build: { state: "succeeded" },
    proof,
    nextAction: { id: "prove", label: "Re-prove", enabled: true },
    howThisIsGoing: "",
  };
}

describe("proof cycle", () => {
  it("does not treat the first unchanged failure as a cycle", () => {
    expect(
      detectProofCycle({
        previous: null,
        current: report("UC-011"),
        evidence: fixtureEvidence,
      }),
    ).toBeNull();
  });

  it("stops Fix from proof as the primary action after two stuck Proves", () => {
    const previous = report("UC-011");
    const current = report("UC-011", 0.03, { checkedAt: "2026-12-08T01:00:00.000Z" });
    const cycle = detectProofCycle({ previous, current, evidence: fixtureEvidence });
    expect(cycle).not.toBeNull();
    expect(cycle?.caseIds).toEqual(["UC-011"]);
    expect(cycle?.next).toBe("improve");
    expect(cycle?.conflict).toMatchObject({
      kind: "seed-empty",
      caseId: "UC-011",
      preconditions: "The signed-in role has no rows.",
      outcome: "The list is empty.",
    });
    expect(cycle?.conflict?.seedText).toMatch(/seed/i);
    expect(cycle?.message).toMatch(/UC-011 \(noul 0\.03\) is stuck/);
    expect(cycle?.message).toMatch(/another product pass did not move it/i);
    expect(cycle?.message).toMatch(/Fix from proof cannot edit requirement\.md/);
    expect(cycle?.message).toMatch(/Improve those cases/);

    const health = applyReadyToHealth(
      healthWithProof({
        state: "failed",
        runtime: true,
        failed: 1,
        passed: 10,
        findings: [
          {
            id: "proof.UC-011",
            specId: "UC-011",
            severity: "fail",
            message: "UC-011 outcome did not match (noul 0.03).",
            noul: 0.03,
          },
        ],
        cycle: cycle!,
        message: cycle!.message,
      }),
      ready,
    );
    expect(health.nextAction.id).not.toBe("fix-from-proof");
    expect(health.nextAction).toMatchObject({ id: "improve", label: "Improve it", enabled: true });
    expect(health.stages?.proof).toMatchObject({ id: "prove", label: "Re-prove", enabled: true });
    expect(health.stages?.fixFromProof).toBeUndefined();
    expect(health.howThisIsGoing).toBe(cycle!.message);
  });

  it("keeps Fix from proof after a single failed Prove", () => {
    const health = applyReadyToHealth(
      healthWithProof({
        state: "failed",
        runtime: true,
        findings: [
          { id: "proof.UC-011", specId: "UC-011", severity: "fail", message: "UC-011 outcome did not match (noul 0.03)." },
        ],
      }),
      ready,
    );
    expect(health.nextAction).toMatchObject({ id: "fix-from-proof", enabled: true });
  });

  it("does not suggest a product change when the harness missed a named enter", () => {
    const fail = (message: string): ProofRun => ({
      specHash: HASH,
      checkedAt: "2026-12-08T00:00:00.000Z",
      boot: { ok: true },
      cases: [{ id: "UC-004", kind: "allow", verdict: "fail", message }],
    });
    const message = "Harness could not enter A reason.";
    const cycle = detectProofCycle({
      previous: fail(message),
      current: fail(message),
      evidence: { productChanged: false },
    });
    expect(cycle?.next).toBe("reprove");
    expect(cycle?.message).toMatch(/Harness could not enter/);
    expect(cycle?.message).not.toMatch(/Improve those cases/);
    const health = applyReadyToHealth(
      healthWithProof({
        state: "failed",
        runtime: true,
        findings: [{ id: "proof.UC-004", specId: "UC-004", severity: "fail", message }],
        cycle: cycle!,
        message: cycle!.message,
      }),
      ready,
    );
    expect(health.nextAction.id).toBe("prove");
    expect(health.nextAction.label).toBe("Re-prove");
    expect(health.stages?.fixFromProof).toBeUndefined();
  });

  it("is not a cycle when noul crosses 0.15 and the message changes", () => {
    const cycle = detectProofCycle({
      previous: report("UC-011", 0.03),
      current: {
        ...report("UC-011", 0.44),
        cases: [
          ...report("UC-011", 0.44).cases.slice(0, 10),
          {
            id: "UC-011",
            kind: "allow",
            verdict: "review",
            noul: 0.44,
            message: "UC-011 outcome needs review (noul 0.44).",
          },
        ],
      },
      evidence: fixtureEvidence,
    });
    expect(cycle).toBeNull();
  });

  it("sets Improve when an empty-list case is stuck and the plan said not to change the product", () => {
    const evidence = {
      productChanged: false,
      planText: "This pass does not edit `requirement.md`. No product change.",
      answersText: "",
      cases: [
        {
          id: "UC-008",
          preconditions: "The signed-in role has no notification rows.",
          outcome: "The inbox shows that state.",
          steps: ["Open the inbox"],
        },
      ],
    };
    const previous = report("UC-008", 0.04);
    const current = report("UC-008", 0.04, { checkedAt: "2026-12-09T01:00:00.000Z" });
    const cycle = detectProofCycle({ previous, current, evidence });
    expect(cycle?.next).toBe("improve");
    expect(cycle?.conflict).toMatchObject({
      kind: "seed-empty",
      caseId: "UC-008",
      preconditions: "The signed-in role has no notification rows.",
      outcome: "The inbox shows that state.",
    });
    expect(cycle?.message).toMatch(/UC-008 \(noul 0\.04\) is stuck/);
    expect(cycle?.message).toMatch(/Improve those cases/);
    expect(cycle?.message).not.toMatch(/Wait for the owner/);

    const health = applyReadyToHealth(
      healthWithProof({
        state: "failed",
        runtime: true,
        failed: 1,
        passed: 10,
        findings: [
          {
            id: "proof.UC-008",
            specId: "UC-008",
            severity: "fail",
            message: "UC-008 outcome did not match (noul 0.04).",
            noul: 0.04,
          },
        ],
        cycle: cycle!,
        message: cycle!.message,
      }),
      ready,
    );
    expect(health.nextAction).toMatchObject({
      id: "improve",
      label: "Improve it",
      enabled: true,
      hint: cycle!.message,
    });
    expect(health.stages?.proof).toMatchObject({ id: "prove", label: "Re-prove", enabled: true });
    expect(health.stages?.fixFromProof).toBeUndefined();
  });

  it("does not treat a plan that does not edit the spec as a spec-edit when the stuck case is not an empty list", () => {
    const cycle = detectProofCycle({
      previous: report("UC-008", 0.04),
      current: report("UC-008", 0.04, { checkedAt: "2026-12-09T01:00:00.000Z" }),
      evidence: {
        productChanged: false,
        planText: "This pass does not edit `requirement.md`. No product change.",
        cases: [
          {
            id: "UC-008",
            preconditions: "The signed-in member is on the inbox.",
            outcome: "A notification is listed.",
            steps: ["Open the inbox"],
          },
        ],
      },
    });
    expect(cycle?.next).toBe("wait");
    expect(cycle?.message).toMatch(/Wait for the owner/);
  });

  it("does not treat a new buildAt as a product change when the plan said not to change the product", () => {
    expect(
      productChangedBetweenProves({
        planText: "Do not change the product. Schema delta: none.",
        previousBuildAt: "2026-12-08T00:00:00.000Z",
        currentBuildAt: "2026-12-08T02:00:00.000Z",
      }),
    ).toBe(false);
    expect(
      productChangedBetweenProves({
        planText: "Add a CommissionStatement entity.",
        previousBuildAt: "2026-12-08T00:00:00.000Z",
        currentBuildAt: "2026-12-08T02:00:00.000Z",
      }),
    ).toBe(true);
  });
});
