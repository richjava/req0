import { describe, expect, it } from "vitest";
import { applyReadyToHealth, emptyReady, specHash } from "./ready.js";
import { evaluateProof } from "./proof.js";
import { explainProofReview, fileNotOnPage, reviewProofAllowed } from "./proof-review.js";
import { fixFromProofAllowed } from "./fix-from-proof.js";
import type { Health, ProofRun, ReadyMeter, SpecAst } from "./types.js";

const spec: SpecAst = {
  requirementId: "16-organisation-export",
  title: "Organisation export",
  optional: {},
  businessRules: [],
  useCases: [
    {
      id: "UC-006",
      title: "Developer exports their organisation",
      actor: "Developer",
      preconditions: "Signed in as this organisation",
      steps: ["Choose Export"],
      outcome:
        "The downloaded file names this organisation, includes its creator lines and the fee invoice, and does not name the other organisation.",
      line: 1,
    },
  ],
  matrix: { roles: ["Developer"], actions: [] },
};

const ready: ReadyMeter = {
  ...emptyReady("passed"),
  state: "ready",
  jevCurrent: true,
  packNoul: 0.88,
};

function reviewRun(extra: Partial<ProofRun> = {}): ProofRun {
  return {
    specHash: specHash(spec),
    checkedAt: "2026-12-10T00:00:00.000Z",
    boot: { ok: true },
    cases: [
      {
        id: "UC-006",
        kind: "allow",
        verdict: "review",
        noul: 0.63,
        message: "UC-006 outcome needs review (noul 0.63).",
        url: "http://127.0.0.1:3000/organisations/1",
        downloadUrl: "http://127.0.0.1:3000/exports/organisations/1.zip",
        clicked: true,
        control: "Export",
      },
    ],
    ...extra,
  };
}

function healthWithProof(proof: Health["proof"]): Health {
  return {
    requirementId: spec.requirementId,
    spec: { state: "valid", findings: [] },
    ready,
    build: { state: "succeeded" },
    proof,
    nextAction: { id: "prove", label: "Re-prove", enabled: true },
    howThisIsGoing: "",
  };
}

describe("proof review", () => {
  it("explains a download that Jev scored from page text", () => {
    const cases = explainProofReview(spec, reviewRun());
    expect(cases).toHaveLength(1);
    expect(cases[0]?.explanation).toMatch(/UC-006, "Developer exports their organisation," at 0\.63/);
    expect(cases[0]?.explanation).toMatch(/downloaded file names this organisation/);
    expect(cases[0]?.explanation).toMatch(/Prove clicks Export and then reads the page text/);
    expect(cases[0]?.explanation).toMatch(/\/exports\/organisations\/1\.zip/);
    expect(cases[0]?.explanation).toMatch(/never appear on the page Jev sees/);
    expect(cases[0]?.suggestion?.action).toBe("accept");
    expect(cases[0]?.suggestion?.prompt).toMatch(/on-page confirmation/);
    expect(fileNotOnPage({ outcome: spec.useCases[0]!.outcome })).toBe(true);
  });

  it("makes Review the primary action when only cases need review", () => {
    const proof = evaluateProof({ spec, runtime: true, run: reviewRun() });
    expect(proof.state).toBe("needs_review");
    expect(fixFromProofAllowed(healthWithProof(proof), ready)).toBe(false);
    expect(reviewProofAllowed(healthWithProof(proof), ready)).toBe(true);
    const health = applyReadyToHealth(healthWithProof(proof), ready);
    expect(health.nextAction).toMatchObject({ id: "review-proof", label: "Review", enabled: true });
    expect(health.nextAction.hint).toMatch(/never appear on the page Jev sees/);
    expect(health.stages?.proof).toMatchObject({ id: "prove", label: "Re-prove", enabled: true });
    expect(health.stages?.fixFromProof).toBeUndefined();
    expect(health.howThisIsGoing).toMatch(/UC-006/);
  });

  it("treats owner-accepted review cases as passed", () => {
    const proof = evaluateProof({
      spec,
      runtime: true,
      run: reviewRun({
        accepted: { specHash: specHash(spec), ids: ["UC-006"], at: "2026-12-10T01:00:00.000Z" },
      }),
    });
    expect(proof.state).toBe("passed");
    expect(proof.findings).toEqual([]);
    expect(proof.reviewCases).toBeUndefined();
  });

  it("keeps Fix from proof after a failed case", () => {
    const health = applyReadyToHealth(
      healthWithProof({
        state: "failed",
        runtime: true,
        failed: 1,
        findings: [{ id: "proof.UC-001", specId: "UC-001", severity: "fail", message: "missing" }],
      }),
      ready,
    );
    expect(health.nextAction).toMatchObject({ id: "fix-from-proof", enabled: true });
    expect(health.stages?.reviewProof).toBeUndefined();
  });
});
