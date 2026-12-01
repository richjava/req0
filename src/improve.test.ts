import { describe, expect, it } from "vitest";
import {
  assertImproveAllowed,
  emitImproveBrief,
  ImproveLockedError,
  improveAllowed,
  improveFindings,
  improveHint,
} from "./improve.js";
import { improvePrompt } from "./implement.js";
import { emitJevPack } from "./jev-pack.js";
import { applyReadyToHealth } from "./ready.js";
import type { Health, JevAnswer, ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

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

const packGate: ReadyFinding = {
  id: "ready.pack-gate",
  kind: "pack_gate",
  severity: "blocker",
  message: "Pack noul 0.69 is below the 0.75 gate.",
  noul: 0.69,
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
  it("includes pack-gate and section nits in one pass", () => {
    const meter = ready([packGate, nit, untestable], { packNoul: 0.69 });
    expect(improveAllowed(meter)).toBe(true);
    expect(improveFindings(meter).map((finding) => finding.id)).toEqual([
      "ready.pack-gate",
      "ready.section",
      "ready.untestable.BR-001",
    ]);
    expect(improveHint(meter)).toMatch(/0\.75/);
  });

  it("hides Improve after Ready when pack noul meets the gate", () => {
    const meter = ready([nit], { state: "ready", reason: "passed", packNoul: 0.79, jevCurrent: true });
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
    const meter = ready([packGate, untestable], {
      packNoul: 0.69,
      alreadyImproved: ["ready.pack-gate", "ready.untestable.BR-001", "BR-001"],
    });
    expect(improveFindings(meter).map((finding) => finding.id)).toEqual([
      "ready.pack-gate",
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

  it("writes Jev answers with pass direction and does not rewrite passing Observables", () => {
    const pack = emitJevPack(spec);
    const answers: JevAnswer[] = pack.questions.map((question) => {
      if (question.id === "usecase.contradicts.UC-001") {
        return { id: question.id, type: "noul", noul: 0.32 };
      }
      if (question.id === "std.pack.completeness") {
        return { id: question.id, type: "noul", noul: 0.55 };
      }
      if (question.id === "std.document.usecases-complete") {
        return { id: question.id, type: "noul", noul: 0.5 };
      }
      if (question.id === "pack.agent-ready") {
        return { id: question.id, type: "noul", noul: 0.37 };
      }
      if (question.id === "rule.observable.BR-001") {
        return { id: question.id, type: "noul", noul: 0.91 };
      }
      if (question.id.startsWith("section.score.")) {
        return { id: question.id, type: "score", score: 1.7 };
      }
      if (question.type === "noul") return { id: question.id, type: "noul", noul: 0.9 };
      if (question.type === "choice") return { id: question.id, type: "choice", choice: "BR-001" };
      return { id: question.id, type: "score", score: 2 };
    });
    const contradict: ReadyFinding = {
      id: "ready.contradict.UC-001",
      kind: "uncertain",
      severity: "nit",
      message: "UC-001 may contradict the matrix (noul 0.32).",
      specId: "UC-001",
      noul: 0.32,
    };
    const completeness: ReadyFinding = {
      id: "ready.std.pack.completeness",
      kind: "standards",
      severity: "nit",
      message: "std.pack.completeness is uncertain.",
      noul: 0.55,
    };
    const brief = emitImproveBrief({
      spec,
      ready: ready([packGate, contradict, completeness], { packNoul: 0.37 }),
      standards: {
        pack: { path: "/repo/docs/requirement-standards/pack.md", source: "convention", text: "pack" },
        document: { path: "/repo/docs/requirement-standards/document.md", source: "convention", text: "document" },
      },
      jevPack: pack,
      answers,
    });
    expect(brief).toContain("Opinionated writer pass");
    expect(brief).toContain("pack.agent-ready noul is 0.37");
    expect(brief).toContain("not an average");
    expect(brief.indexOf("usecase.contradicts.UC-001")).toBeLessThan(brief.indexOf("std.pack.completeness"));
    expect(brief).toContain("Does this contradict the matrix for its Actor?");
    expect(brief).toContain("Lower is better. Do not try to raise this number.");
    expect(brief).toContain("noul at or below 0.15");
    expect(brief).toContain("std.document.usecases-complete");
    expect(brief).not.toContain("### 1. rule.observable.BR-001");
    expect(brief).not.toMatch(/Tighten every rule Observable/);
    expect(brief).not.toMatch(/Rewrite every Outcome/);
    expect(brief).toContain("\"channel\": \"improve\"");
    expect(brief).toContain("Next free: BR-002, UC-002");
    expect(brief).toContain("You may add UC-002 or BR-002");
    expect(brief).toContain("ready.pack-gate");
    expect(brief).toContain("one pack pass");
    expect(brief).toContain("agent-questions.json");
    expect(brief).not.toContain("Do not invent spec IDs");
    expect(brief).not.toContain("Do not interview the owner");
    expect(brief).not.toContain("They never block Ready by themselves.");
    expect(brief).toContain("docs/requirement-standards/pack.md");
    expect(brief).toContain("House standards");
  });

  it("refuses Improve when Ready and pack noul is at the gate", () => {
    expect(() =>
      assertImproveAllowed(ready([], { state: "ready", reason: "passed", packNoul: 0.75, findings: [] })),
    ).toThrow(ImproveLockedError);
  });

  it("does not reopen Improve for leftover standards nits after Ready", () => {
    expect(
      improveAllowed(
        ready(
          [
            {
              id: "ready.std.pack.completeness",
              kind: "standards",
              severity: "nit",
              message: "std.pack.completeness is uncertain.",
            },
          ],
          { state: "ready", reason: "passed", packNoul: 0.91 },
        ),
      ),
    ).toBe(false);
  });

  it("puts the improve brief path in the Cursor prompt", () => {
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "/repo/docs/requirements/pack/derived/improve-brief.md",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "agent-questions.json",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "channel improve",
    );
    expect(improvePrompt("/repo/docs/requirements/pack/derived/improve-brief.md")).toContain(
      "when the brief names that split",
    );
  });
});
