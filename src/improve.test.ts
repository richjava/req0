import { describe, expect, it } from "vitest";
import {
  assertImproveAllowed,
  emitImproveBrief,
  ImproveLockedError,
  improveAllowed,
  improveFindings,
  improveHint,
} from "./improve.js";
import { nextImproveMove } from "./improve-move.js";
import { improvePrompt } from "./implement.js";
import { applyReadyToHealth } from "./ready.js";
import type { Health, ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

const spec: SpecAst = {
  requirementId: "invoice-approval",
  title: "Invoice approval",
  optional: {},
  businessRules: [{ id: "BR-001", title: "A", statement: "s", observable: "o", line: 1 }],
  useCases: [
    {
      id: "UC-001",
      title: "Allow",
      actor: "Manager",
      preconditions: "Logged in",
      steps: ["Choose Approve"],
      outcome: "Approved",
      line: 2,
    },
  ],
  matrix: {
    roles: ["Manager"],
    actions: [{ id: "approve-invoice", permissions: { Manager: "allow" }, line: 3 }],
  },
};

const untestable: ReadyFinding = {
  id: "ready.untestable.BR-001",
  kind: "untestable_rule",
  severity: "blocker",
  message: "BR-001 is not testable.",
  specId: "BR-001",
};

const completeness: ReadyFinding = {
  id: "ready.std.pack.completeness",
  kind: "standards",
  severity: "blocker",
  message: "Pack completeness is 0.49 (pass is 0.75).",
  specId: "completeness",
  noul: 0.49,
};

const nit: ReadyFinding = {
  id: "ready.section",
  kind: "section_score",
  severity: "nit",
  message: "partial",
  specId: "Business Rules",
};

function ready(findings: ReadyFinding[], extra: Partial<ReadyMeter> = {}): ReadyMeter {
  return {
    state: extra.state ?? "blocked",
    reason: extra.reason ?? "blockers",
    blockers: findings.filter((finding) => finding.severity === "blocker").length,
    nits: findings.filter((finding) => finding.severity === "nit").length,
    findings,
    jevCurrent: extra.jevCurrent ?? true,
    packNoul: extra.packNoul,
    alreadyImproved: extra.alreadyImproved,
    nextId: extra.nextId,
  };
}

describe("improve pass", () => {
  it("allows Improve for checklist blockers, not pack noul", () => {
    const meter = ready([completeness, nit, untestable], { packNoul: 0.29 });
    expect(improveAllowed(meter)).toBe(true);
    expect(improveFindings(meter).map((finding) => finding.id)).toEqual([
      "ready.std.pack.completeness",
      "ready.section",
      "ready.untestable.BR-001",
    ]);
    expect(improveHint(meter)).toMatch(/completeness/);
  });

  it("hides Improve after Ready", () => {
    const meter = ready([nit], { state: "ready", reason: "passed", packNoul: 0.29, jevCurrent: true });
    expect(improveAllowed(meter)).toBe(false);
  });

  it("allows Improve for a missing persona before Jev", () => {
    const persona: ReadyFinding = {
      id: "persona.missing.Viewer",
      kind: "persona_missing",
      severity: "blocker",
      message: "Role Viewer has no persona.",
      specId: "Viewer",
    };
    expect(improveAllowed(ready([persona], { jevCurrent: false, packNoul: undefined }))).toBe(true);
    expect(
      improveFindings(ready([persona], { alreadyImproved: ["persona.missing.Viewer", "Viewer"] })),
    ).toEqual([]);
  });

  it("asks for Check after a pass was accepted, until the next Jev run", () => {
    const meter = ready([completeness, untestable], {
      packNoul: 0.29,
      alreadyImproved: ["ready.std.pack.completeness", "ready.untestable.BR-001", "BR-001"],
    });
    expect(improveFindings(meter).map((finding) => finding.id)).toEqual([
      "ready.std.pack.completeness",
      "ready.untestable.BR-001",
    ]);
    expect(improveAllowed(meter)).toBe(false);
    const health = applyReadyToHealth(
      {
        requirementId: "invoice-approval",
        spec: { state: "valid", findings: [] },
        ready: meter,
        build: { state: "not_yet" },
        proof: { state: "not_yet", runtime: false, findings: [] },
        nextAction: { id: "improve", label: "Improve it", enabled: true },
        howThisIsGoing: "",
      } satisfies Health,
      meter,
    );
    expect(health.stages?.ready).toMatchObject({ id: "check-jev", enabled: true });
    expect(health.stages?.ready.hint).toMatch(/same findings/);
  });

  it("names one grammar move and does not list every Jev row", () => {
    const denied: SpecAst = {
      ...spec,
      useCases: [
        {
          id: "UC-001",
          title: "Viewer approves",
          actor: "Viewer",
          preconditions: "Logged in",
          steps: ["Choose Approve"],
          outcome: "Approved",
          line: 2,
        },
      ],
      matrix: {
        roles: ["Manager", "Viewer"],
        actions: [{ id: "approve-invoice", permissions: { Manager: "allow", Viewer: "deny" }, line: 3 }],
      },
    };
    const meter = ready([
      {
        id: "ready.contradict.UC-001",
        kind: "matrix_contradiction",
        severity: "blocker",
        message: 'UC-001 Chooses "Approve" as approve-invoice, which Viewer\'s matrix cell denies.',
        specId: "UC-001",
        noul: 0.31,
      },
    ]);
    const move = nextImproveMove({ spec: denied, ready: meter });
    expect(move.kind).toBe("patch");
    if (move.kind !== "patch") return;
    const brief = emitImproveBrief({
      spec: denied,
      ready: meter,
      move,
      standards: {
        pack: { path: "/repo/docs/requirement-standards/pack.md", source: "convention", text: "pack" },
        document: { path: "/repo/docs/requirement-standards/document.md", source: "convention", text: "document" },
      },
    });
    expect(brief).toContain("One turn, one move");
    expect(brief).toContain("Fix UC-001 only");
    expect(brief).toContain("Chooses \"Approve\" as approve-invoice");
    expect(brief).toContain("A use case that does not mention the actor's other allow cells is false");
    expect(brief).not.toContain("Keep those Look-for use cases");
    expect(brief).not.toContain("pack.agent-ready noul is");
    expect(brief).not.toContain("\"channel\": \"improve\"");
    expect(brief).not.toContain("write `derived/agent-questions.json`");
    expect(brief).toContain("The only write this turn is requirement.md");
    expect(brief).toContain("Do not write derived/agent-questions.json");
    expect(brief).toContain("docs/requirement-standards/pack.md");
    expect(brief.split("UC-001").length).toBeGreaterThan(2);
  });

  it("names the empty-list vs locked-seed conflict in the proof-cycle brief", () => {
    const brief = emitImproveBrief({
      spec,
      ready: ready([], { state: "ready", reason: "passed", packNoul: 0.88 }),
      move: {
        kind: "patch",
        patch: "proof-cycle",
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
        constraint: {
          at: "2026-12-08T00:00:00.000Z",
          optionId: "keep-empty",
          text: "Keep the empty-state on UC-011. Do not share the locked seed with this actor.",
          given: "UC-011",
        },
      },
    });
    expect(brief).toContain("The signed-in role has no rows.");
    expect(brief).toContain("The list is empty.");
    expect(brief).toContain("Lock one shared seed.");
    expect(brief).toContain("Keep UC-011's empty-state outcome.");
    expect(brief).not.toContain("Edit requirement.md so UC-011 can close.");
  });

  it("does not tell an identity-only strip to restore a Developer profile", () => {
    const brief = emitImproveBrief({
      spec,
      ready: ready([completeness]),
      move: {
        kind: "patch",
        patch: "constraint",
        constraint: {
          at: "2026-12-01T00:00:00.000Z",
          optionId: "identity-only",
          text: "Identity screens only. Remove Apply from the glossary, rules, use cases, and matrix.",
          controls: ["Apply"],
        },
      },
    });
    expect(brief).toContain("Remove Apply");
    expect(brief).not.toMatch(/Developer profile/i);
  });

  it("refuses Improve when Ready", () => {
    expect(() =>
      assertImproveAllowed(ready([], { state: "ready", reason: "passed", packNoul: 0.29, findings: [] })),
    ).toThrow(ImproveLockedError);
  });

  it("does not reopen Improve for leftover standards nits after Ready", () => {
    expect(
      improveAllowed(
        ready(
          [
            {
              id: "ready.std.document.overview-intent",
              kind: "standards",
              severity: "nit",
              message: "overview is uncertain.",
            },
          ],
          { state: "ready", reason: "passed", packNoul: 0.91 },
        ),
      ),
    ).toBe(false);
  });

  it("puts one-move fences in the Cursor prompt", () => {
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "/repo/docs/requirements/pack/derived/improve-brief.md",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "Do not write derived/agent-questions.json",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "one move named in the brief",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "when the brief names that split",
    );
  });
});
