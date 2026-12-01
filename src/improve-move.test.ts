import { describe, expect, it } from "vitest";
import { nextImproveMove } from "./improve-move.js";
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
});
