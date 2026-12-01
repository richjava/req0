import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { AgentQuestion, AgentQuestionsRound } from "./agent-questions.js";
import { NOUL_PASS } from "./gates.js";
import {
  CONTRADICTION_FALSE,
  CONTRADICTION_TRUE,
  coverageGaps,
  foreignControls,
  grammarViolations,
  scopeGiveaway,
  type CoverageGap,
  type GrammarViolation,
  type NamedControl,
} from "./grammar-check.js";
import type { ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

export const IMPROVE_CONSTRAINT_FILE = "improve-constraint.json";

export type ImproveConstraint = {
  at: string;
  optionId?: string;
  text: string;
  skipped?: boolean;
  pending?: boolean;
  controls?: string[];
  given?: string;
};

export type ImprovePatchKind = "persona" | "constraint" | "grammar" | "rule" | "completeness";

export type ImproveMove =
  | { kind: "questions"; round: AgentQuestionsRound; controls: NamedControl[]; given: string }
  | {
      kind: "patch";
      patch: ImprovePatchKind;
      constraint?: ImproveConstraint | null;
      violation?: GrammarViolation;
      finding?: ReadyFinding;
      gap?: CoverageGap;
      split?: boolean;
      addUseCase?: boolean;
    };

export type ImproveMovePaths = {
  derived: string;
  improveConstraint: string;
};

export function parseImproveConstraint(raw: unknown): ImproveConstraint | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.at !== "string" || !body.at.trim()) return null;
  if (typeof body.text !== "string") return null;
  const controls = Array.isArray(body.controls)
    ? body.controls.filter((item): item is string => typeof item === "string")
    : undefined;
  return {
    at: body.at,
    text: body.text,
    ...(typeof body.optionId === "string" ? { optionId: body.optionId } : {}),
    ...(body.skipped === true ? { skipped: true } : {}),
    ...(body.pending === true ? { pending: true } : {}),
    ...(controls?.length ? { controls } : {}),
    ...(typeof body.given === "string" ? { given: body.given } : {}),
  };
}

export async function readImproveConstraint(paths: ImproveMovePaths): Promise<ImproveConstraint | null> {
  try {
    return parseImproveConstraint(JSON.parse(await readFile(paths.improveConstraint, "utf8")));
  } catch {
    return null;
  }
}

export async function writeImproveConstraint(
  paths: ImproveMovePaths,
  constraint: ImproveConstraint,
): Promise<void> {
  await mkdir(paths.derived, { recursive: true });
  await writeFile(paths.improveConstraint, `${JSON.stringify(constraint, null, 2)}\n`, "utf8");
}

export function nextImproveMove(input: {
  spec: SpecAst;
  ready: ReadyMeter;
  constraint?: ImproveConstraint | null;
}): ImproveMove {
  const persona = input.ready.findings.find((finding) => finding.kind === "persona_missing");
  if (persona) {
    return { kind: "patch", patch: "persona", finding: persona };
  }

  const controls = foreignControls(input.spec);
  const completeness = completenessNoul(input.ready);
  const answered = Boolean(input.constraint && !input.constraint.skipped && !input.constraint.pending && input.constraint.text);
  if (
    typeof completeness === "number" &&
    completeness < NOUL_PASS &&
    controls.length > 0 &&
    !answered
  ) {
    const given = scopeGiveaway(input.spec, controls);
    return {
      kind: "questions",
      round: scopeQuestionRound(controls, given),
      controls,
      given,
    };
  }

  const constraint = answered ? input.constraint : null;
  if (constraint?.optionId === "identity-only" && constraintControlsPresent(input.spec, constraint.controls)) {
    return { kind: "patch", patch: "constraint", constraint };
  }
  if (
    constraint?.optionId === "visibility-only" ||
    constraint?.optionId === "custom" ||
    (constraint?.text && constraint.optionId !== "identity-only")
  ) {
    const violation = firstConstraintViolation(input.spec, constraint);
    return {
      kind: "patch",
      patch: "constraint",
      constraint,
      violation,
      split: violation?.split === true,
    };
  }

  const violation = grammarViolations(input.spec)[0];
  if (violation) {
    const finding = input.ready.findings.find(
      (item) => item.kind === "matrix_contradiction" && item.specId === violation.specId,
    );
    return { kind: "patch", patch: "grammar", violation, finding, split: violation.split === true };
  }

  const rule = input.ready.findings.find((finding) => finding.kind === "untestable_rule" && finding.severity === "blocker");
  if (rule) return { kind: "patch", patch: "rule", finding: rule };

  const gap = coverageGaps(input.spec)[0];
  if (gap) {
    const finding = input.ready.findings.find(
      (item) => item.specId === gap.specId || item.id === "ready.std.pack.completeness",
    );
    return { kind: "patch", patch: "completeness", gap, finding, addUseCase: true };
  }

  const first = input.ready.findings.find((finding) => finding.severity === "blocker");
  return { kind: "patch", patch: "completeness", finding: first };
}

export function scopeQuestionRound(controls: NamedControl[], given: string): AgentQuestionsRound {
  const names = controls.map((control) => control.label).join(", ");
  return {
    version: 1,
    channel: "improve",
    status: "open",
    at: new Date().toISOString(),
    questions: [scopeQuestion(names, given)],
  };
}

export function scopeQuestion(names: string, given: string): AgentQuestion {
  return {
    id: "scope-ownership",
    prompt: `${names} are named here, and Out of scope gives ${given} to other packs. What does this pack own?`,
    kind: "choice",
    options: [
      {
        id: "identity-only",
        label:
          "Identity screens only. Remove those controls from the glossary, rules, use cases, and matrix. (recommended)",
      },
      {
        id: "visibility-only",
        label:
          "Visibility only. This pack may say those controls are absent for a visitor or an unverified identity, and other packs define the screens.",
      },
      { id: "custom", label: "You type what this pack shows." },
    ],
    required: true,
    allowCustom: true,
  };
}

export function constraintFromAnswers(
  round: AgentQuestionsRound,
  previous: ImproveConstraint | null,
): ImproveConstraint {
  const question = round.questions[0];
  const optionId = question?.answer?.optionId;
  const custom = question?.answer?.text?.trim();
  const names = previous?.controls?.join(", ") ?? "those controls";
  let text = custom ?? previous?.text ?? "";
  if (optionId === "identity-only") {
    text = `Identity screens only. Remove ${names} from the glossary, rules, use cases, and matrix.`;
  } else if (optionId === "visibility-only") {
    text = `Visibility only. This pack may say ${names} are absent for a visitor or an unverified identity. Other packs define those screens. A Look-for of an allow cell stays only where a business rule in this pack names that control absent under this use case's preconditions.`;
  } else if (optionId === "custom" && custom) {
    text = custom;
  }
  return {
    at: new Date().toISOString(),
    optionId,
    text,
    controls: previous?.controls,
    given: previous?.given,
  };
}

export function skippedConstraint(previous: ImproveConstraint | null): ImproveConstraint {
  return {
    at: new Date().toISOString(),
    skipped: true,
    text: "Owner skipped the scope question.",
    controls: previous?.controls,
    given: previous?.given,
  };
}

export function pendingConstraint(controls: NamedControl[], given: string): ImproveConstraint {
  return {
    at: new Date().toISOString(),
    pending: true,
    text: "",
    controls: controls.map((control) => control.label),
    given,
  };
}

export function contradictionRuleLines(): string[] {
  return [`True: ${CONTRADICTION_TRUE}`, `False: ${CONTRADICTION_FALSE}`];
}

export function constraintControlsPresent(spec: SpecAst, labels: string[] | undefined): boolean {
  if (!labels?.length) return false;
  const hay = [
    ...Object.values(spec.optional),
    ...spec.businessRules.flatMap((rule) => [rule.title, rule.statement, rule.observable]),
    ...spec.useCases.flatMap((useCase) => [useCase.title, useCase.preconditions, ...useCase.steps, useCase.outcome]),
    ...spec.matrix.actions.map((action) => action.id),
  ].join("\n");
  return labels.some((label) => {
    const trimmed = label.trim();
    if (!trimmed) return false;
    return new RegExp(`\\b${escapeRegExp(trimmed)}\\b`, "i").test(hay);
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function completenessNoul(ready: ReadyMeter): number | undefined {
  const finding = ready.findings.find((item) => item.id === "ready.std.pack.completeness" || item.specId === "completeness");
  return finding?.noul;
}

function firstConstraintViolation(spec: SpecAst, constraint: ImproveConstraint): GrammarViolation | undefined {
  const violations = grammarViolations(spec);
  if (constraint.optionId === "visibility-only") {
    return violations.find((item) => item.kind === "look-for-allow") ?? violations[0];
  }
  return violations[0];
}
