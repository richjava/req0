import { mkdir, readFile, writeFile } from "node:fs/promises";
import type { AgentQuestion, AgentQuestionsRound } from "./agent-questions.js";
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
import type { ProofCycle, ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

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

export type ImprovePatchKind = "persona" | "constraint" | "grammar" | "rule" | "completeness" | "proof-cycle";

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
      cycle?: ProofCycle;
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
  cycle?: ProofCycle | null;
}): ImproveMove {
  const persona = input.ready.findings.find((finding) => finding.kind === "persona_missing");
  if (persona) {
    return { kind: "patch", patch: "persona", finding: persona };
  }

  const controls = foreignControls(input.spec);
  const completenessBlocker = input.ready.findings.find(
    (item) =>
      item.severity === "blocker" &&
      (item.id === "ready.std.pack.completeness" || item.specId === "completeness"),
  );
  const answered = Boolean(input.constraint && !input.constraint.skipped && !input.constraint.pending && input.constraint.text);
  if (completenessBlocker && controls.length > 0 && !answered) {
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
    input.cycle?.next === "improve" &&
    (constraint?.optionId === "keep-empty" ||
      constraint?.optionId === "keep-seed" ||
      (constraint?.optionId === "custom" && constraint.text && input.cycle.conflict))
  ) {
    return { kind: "patch", patch: "proof-cycle", cycle: input.cycle, constraint };
  }
  if (
    constraint?.optionId === "visibility-only" ||
    constraint?.optionId === "custom" ||
    (constraint?.text &&
      constraint.optionId !== "identity-only" &&
      constraint.optionId !== "keep-empty" &&
      constraint.optionId !== "keep-seed")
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

  if (input.ready.state === "ready" && input.cycle?.next === "improve") {
    if (input.cycle.conflict?.kind === "seed-empty" && !answered) {
      return {
        kind: "questions",
        round: proofCycleCloseRound(input.cycle),
        controls: [{ id: input.cycle.conflict.caseId, label: input.cycle.conflict.caseId }],
        given: input.cycle.conflict.caseId,
      };
    }
    return { kind: "patch", patch: "proof-cycle", cycle: input.cycle, constraint };
  }

  const skippedId = input.constraint?.skipped ? input.constraint.given : undefined;
  const violation = grammarViolations(input.spec).find((item) => item.specId !== skippedId);
  if (violation?.kind === "look-for-allow" && !answered && input.constraint?.optionId !== "look-for-allow") {
    const useCase = input.spec.useCases.find((item) => item.id === violation.specId);
    if (useCase && hideOutcome(useCase.outcome)) {
      return {
        kind: "questions",
        round: lookForAllowRound(violation),
        controls: [{ id: violation.control ?? "", label: violation.control ?? displayControl(violation) }],
        given: violation.specId,
      };
    }
  }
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

  if (input.cycle?.next === "improve") {
    return { kind: "patch", patch: "proof-cycle", cycle: input.cycle, constraint };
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

export function proofCycleCloseRound(cycle: ProofCycle): AgentQuestionsRound {
  const conflict = cycle.conflict;
  const id = conflict?.caseId ?? cycle.caseIds[0] ?? "this case";
  const preconditions = conflict?.preconditions ?? "";
  const outcome = conflict?.outcome ?? "";
  const seed = conflict?.seedText ?? "a locked seed";
  return {
    version: 1,
    channel: "improve",
    status: "open",
    at: new Date().toISOString(),
    questions: [
      {
        id: "proof-cycle-close",
        prompt: `${id} preconditions: ${preconditions} Outcome: ${outcome} An answered question locked a seed (${seed}) that gives this role rows. Which close?`,
        kind: "choice",
        options: [
          {
            id: "keep-empty",
            label: `Keep ${id}'s empty-state. Do not share the locked seed with this actor. (recommended)`,
          },
          {
            id: "keep-seed",
            label: `Keep the locked seed. Edit ${id} so the outcome is not an empty list.`,
          },
          { id: "custom", label: "You type the close." },
        ],
        required: true,
        allowCustom: true,
      },
    ],
  };
}

export function lookForAllowRound(violation: GrammarViolation): AgentQuestionsRound {
  return {
    version: 1,
    channel: "improve",
    status: "open",
    at: new Date().toISOString(),
    questions: [
      {
        id: "look-for-allow",
        prompt: `${violation.message} The outcome already hides that control. How should this pack treat it?`,
        kind: "choice",
        options: [
          {
            id: "look-for-hide",
            label:
              "Keep Look-for. State in a business rule that this control is absent under these preconditions. (recommended)",
          },
          {
            id: "look-for-choose",
            label: "This is an allow path. Change Look-for to Choose.",
          },
          {
            id: "look-for-deny",
            label: "Change this actor's matrix cell to deny.",
          },
          { id: "custom", label: "You type the repair." },
        ],
        required: true,
        allowCustom: true,
      },
    ],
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
  } else if (optionId === "look-for-hide") {
    text = `Keep Look-for on ${previous?.given ?? "this use case"}. State in a business rule that ${names} is absent under these preconditions. Do not invert the use case.`;
  } else if (optionId === "look-for-choose") {
    text = `Change the Look-for on ${previous?.given ?? "this use case"} to Choose. This is an allow path.`;
  } else if (optionId === "look-for-deny") {
    text = `Change this actor's matrix cell to deny for ${names}.`;
  } else if (optionId === "keep-empty") {
    text = `Keep the empty-state on ${previous?.given ?? "this use case"}. Do not share the locked seed with this actor.`;
  } else if (optionId === "keep-seed") {
    text = `Keep the locked seed. Edit ${previous?.given ?? "this use case"} so the outcome is not an empty list.`;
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
    text: "Owner skipped the Improve question.",
    ...(previous?.optionId ? { optionId: previous.optionId } : {}),
    controls: previous?.controls,
    given: previous?.given,
  };
}

export function pendingConstraint(
  controls: NamedControl[],
  given: string,
  optionId?: string,
): ImproveConstraint {
  return {
    at: new Date().toISOString(),
    pending: true,
    text: "",
    ...(optionId ? { optionId } : {}),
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

function hideOutcome(outcome: string): boolean {
  return /\b(absent|disabled|not available|unavailable|hidden)\b/i.test(outcome);
}

function displayControl(violation: GrammarViolation): string {
  return violation.control ?? violation.specId;
}

function firstConstraintViolation(spec: SpecAst, constraint: ImproveConstraint): GrammarViolation | undefined {
  const violations = grammarViolations(spec);
  if (constraint.optionId?.startsWith("look-for-")) {
    return violations.find((item) => item.kind === "look-for-allow");
  }
  if (constraint.optionId === "visibility-only") {
    return violations.find((item) => item.kind === "look-for-allow") ?? violations[0];
  }
  return violations[0];
}
