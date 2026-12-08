import { describe, expect, it } from "vitest";
import { constraintFromAnswers, nextImproveMove } from "./improve-move.js";
import type { ReadyMeter, SpecAst } from "./types.js";

const spec: SpecAst = {
  requirementId: "01-account-and-roles",
  title: "Account and roles",
  optional: {
    "Out of scope": "Listings, applications, partnerships, statements, and payments belong to other packs.",
    Definitions: "Apply Publish Partnership Revenue Payments Statement",
  },
  businessRules: [
    { id: "BR-001", title: "A", statement: "s", observable: "o", line: 1 },
  ],
  useCases: [
    {
      id: "UC-001",
      title: "Visitor registers",
      actor: "Visitor",
      preconditions: "Not logged in",
      steps: ["Choose register-account"],
      outcome: "The email is confirmed.",
      line: 2,
    },
    {
      id: "UC-010",
      title: "Creator looks for Apply",
      actor: "Creator",
      preconditions: "Logged in",
      steps: ["Look for Apply"],
      outcome: "Apply is listed.",
      line: 3,
    },
  ],
  matrix: {
    roles: ["Visitor", "Creator"],
    actions: [
      { id: "register-account", permissions: { Visitor: "allow", Creator: "deny" }, line: 4 },
      { id: "Apply", permissions: { Visitor: "deny", Creator: "allow" }, line: 5 },
    ],
  },
};

function ready(partial: Partial<ReadyMeter> = {}): ReadyMeter {
  return {
    state: "blocked",
    reason: "blockers",
    blockers: 1,
    nits: 0,
    jevCurrent: true,
    findings: [
      {
        id: "ready.std.pack.completeness",
        kind: "standards",
        severity: "blocker",
        message: "Pack completeness is 0.44 (pass is 0.75).",
        specId: "completeness",
        noul: 0.44,
      },
    ],
    ...partial,
  };
}

describe("nextImproveMove", () => {
  it("asks the scope question before any patch when completeness is mid-band and controls are foreign", () => {
    const move = nextImproveMove({ spec, ready: ready() });
    expect(move.kind).toBe("questions");
    if (move.kind !== "questions") return;
    expect(move.round.channel).toBe("improve");
    expect(move.round.questions[0]?.id).toBe("scope-ownership");
    expect(move.round.questions[0]?.options?.[0]?.id).toBe("identity-only");
    expect(move.round.questions[0]?.prompt).toMatch(/What does this pack own/);
  });

  it("patches from the stored constraint instead of asking again", () => {
    const move = nextImproveMove({
      spec,
      ready: ready(),
      constraint: {
        at: "2026-12-01T00:00:00.000Z",
        optionId: "identity-only",
        text: "Identity screens only.",
        controls: ["Apply"],
      },
    });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    expect(move.patch).toBe("constraint");
    expect(move.constraint?.optionId).toBe("identity-only");
  });

  it("leaves the identity-only strip once those labels are gone", () => {
    const stripped: SpecAst = {
      ...spec,
      optional: { "Out of scope": spec.optional["Out of scope"] ?? "", Definitions: "Identity" },
      useCases: [spec.useCases[0]!],
      matrix: {
        roles: ["Visitor", "Creator"],
        actions: [{ id: "register-account", permissions: { Visitor: "allow", Creator: "deny" }, line: 4 }],
      },
    };
    const move = nextImproveMove({
      spec: stripped,
      ready: ready(),
      constraint: {
        at: "2026-12-01T00:00:00.000Z",
        optionId: "identity-only",
        text: "Identity screens only. Remove Apply from the glossary, rules, use cases, and matrix.",
        controls: ["Apply"],
      },
    });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    expect(move.patch).not.toBe("constraint");
    expect(move.patch).toBe("completeness");
    expect(move.addUseCase).toBe(true);
    expect(move.gap?.specId).toMatch(/BR-001|Creator/);
  });

  it("patches grammar before asking scope when completeness is only a nit", () => {
    const denied: SpecAst = {
      ...spec,
      useCases: [
        {
          id: "UC-020",
          title: "Visitor publishes",
          actor: "Visitor",
          preconditions: "Not logged in",
          steps: ["Choose Publish"],
          outcome: "Publish is not available.",
          line: 8,
        },
      ],
      matrix: {
        roles: ["Visitor", "Creator"],
        actions: [
          { id: "register-account", permissions: { Visitor: "allow", Creator: "deny" }, line: 4 },
          { id: "Publish", permissions: { Visitor: "deny", Creator: "allow" }, line: 5 },
        ],
      },
    };
    const move = nextImproveMove({
      spec: denied,
      ready: ready({
        findings: [
          {
            id: "ready.std.pack.completeness",
            kind: "standards",
            severity: "nit",
            message: "Pack completeness is 0.50 (pass is 0.75). No missing piece remains in this pack.",
            specId: "completeness",
            noul: 0.5,
          },
          {
            id: "ready.contradict.UC-020",
            kind: "matrix_contradiction",
            severity: "blocker",
            message: "UC-020 Chooses Publish.",
            specId: "UC-020",
          },
        ],
      }),
    });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    expect(move.patch).toBe("grammar");
    expect(move.violation?.specId).toBe("UC-020");
  });

  it("asks how to treat a Look-for of allow whose outcome already hides the control", () => {
    const hide: SpecAst = {
      ...spec,
      optional: {},
      useCases: [
        {
          id: "UC-008",
          title: "Creator looks for Apply",
          actor: "Creator",
          preconditions: "Logged in as a verified creator",
          steps: ["Look for Apply"],
          outcome: "Apply is absent.",
          line: 3,
        },
      ],
    };
    const move = nextImproveMove({
      spec: hide,
      ready: ready({
        findings: [
          {
            id: "ready.contradict.UC-008",
            kind: "matrix_contradiction",
            severity: "blocker",
            message: "UC-008 Looks for Apply.",
            specId: "UC-008",
          },
        ],
      }),
    });
    expect(move.kind).toBe("questions");
    if (move.kind !== "questions") return;
    expect(move.round.questions[0]?.id).toBe("look-for-allow");
    expect(move.round.questions[0]?.options?.[0]?.id).toBe("look-for-hide");
  });

  it("does not tell the writer to restore a Developer profile", () => {
    const constraint = constraintFromAnswers(
      {
        version: 1,
        channel: "improve",
        status: "answered",
        at: "2026-12-01T00:00:00.000Z",
        questions: [
          {
            id: "scope-ownership",
            prompt: "What does this pack own?",
            kind: "choice",
            required: true,
            answer: { optionId: "identity-only" },
          },
        ],
      },
      { at: "2026-12-01T00:00:00.000Z", text: "", pending: true, controls: ["Apply"] },
    );
    expect(constraint.text).toContain("Identity screens only");
    expect(constraint.text).not.toMatch(/Developer profile/i);
  });

  it("asks which close when a Prove cycle is an empty list vs a locked seed", () => {
    const move = nextImproveMove({
      spec: { ...spec, optional: {} },
      ready: {
        state: "ready",
        reason: "passed",
        blockers: 0,
        nits: 0,
        jevCurrent: true,
        findings: [],
      },
      cycle: {
        caseIds: ["UC-011"],
        cases: [{ id: "UC-011", noul: 0.03, message: "UC-011 outcome did not match (noul 0.03)." }],
        next: "improve",
        message: "UC-011 is stuck.",
        conflict: {
          kind: "seed-empty",
          caseId: "UC-011",
          preconditions: "The signed-in role has no rows.",
          outcome: "The list is empty.",
          seedText: "Lock one shared seed.",
        },
      },
    });
    expect(move.kind).toBe("questions");
    if (move.kind !== "questions") return;
    expect(move.round.questions[0]?.id).toBe("proof-cycle-close");
    expect(move.round.questions[0]?.options?.[0]?.id).toBe("keep-empty");
    expect(move.round.questions[0]?.prompt).toMatch(/The signed-in role has no rows/);
    expect(move.round.questions[0]?.prompt).toMatch(/The list is empty/);
    expect(move.round.questions[0]?.prompt).toMatch(/Lock one shared seed/);
  });

  it("patches the empty-state close after the owner answers", () => {
    const cycle = {
      caseIds: ["UC-011"],
      cases: [{ id: "UC-011", noul: 0.03, message: "stuck" }],
      next: "improve" as const,
      message: "stuck",
      conflict: {
        kind: "seed-empty" as const,
        caseId: "UC-011",
        preconditions: "The signed-in role has no rows.",
        outcome: "The list is empty.",
        seedText: "Lock one shared seed.",
      },
    };
    const constraint = constraintFromAnswers(
      {
        version: 1,
        channel: "improve",
        status: "answered",
        at: "2026-12-08T00:00:00.000Z",
        questions: [
          {
            id: "proof-cycle-close",
            prompt: "Which close?",
            kind: "choice",
            required: true,
            answer: { optionId: "keep-empty" },
          },
        ],
      },
      { at: "2026-12-08T00:00:00.000Z", text: "", pending: true, given: "UC-011" },
    );
    expect(constraint.text).toMatch(/empty-state/);
    expect(constraint.text).toMatch(/Do not share the locked seed/);
    const move = nextImproveMove({
      spec: { ...spec, optional: {} },
      ready: {
        state: "ready",
        reason: "passed",
        blockers: 0,
        nits: 0,
        jevCurrent: true,
        findings: [],
      },
      constraint,
      cycle,
    });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    expect(move.patch).toBe("proof-cycle");
    expect(move.constraint?.optionId).toBe("keep-empty");
  });

  it("does not ask a proof-cycle close when the harness missed a named enter", () => {
    const move = nextImproveMove({
      spec: { ...spec, optional: {} },
      ready: {
        state: "ready",
        reason: "passed",
        blockers: 0,
        nits: 0,
        jevCurrent: true,
        findings: [],
      },
      cycle: {
        caseIds: ["UC-004"],
        cases: [{ id: "UC-004", message: "Harness could not enter A reason." }],
        next: "reprove",
        message: "Harness could not enter A reason. Do not change the product for this.",
      },
    });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    expect(move.patch).not.toBe("proof-cycle");
  });
});
