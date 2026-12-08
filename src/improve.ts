import { NOUL_FAIL, NOUL_PASS } from "./gates.js";
import { CONTRADICTION_FALSE, CONTRADICTION_TRUE } from "./grammar-check.js";
import { contradictionRuleLines, type ImproveMove } from "./improve-move.js";
import { standardsBriefSection, type LoadedStandards } from "./standards.js";
import type { ProofMeter, ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

export class ImproveLockedError extends Error {
  readonly code = "improve_gate";

  constructor(message = "Improve it is only when Ready is blocked.") {
    super(message);
    this.name = "ImproveLockedError";
  }
}

export function findingKeys(finding: ReadyFinding): string[] {
  return [finding.id, finding.specId].filter((key): key is string => Boolean(key));
}

export function improveFindings(ready: ReadyMeter): ReadyFinding[] {
  const skip = new Set(ready.alreadyImproved ?? []);
  return ready.findings.filter((finding) => {
    if (finding.kind !== "persona_missing") return true;
    return !skip.has(finding.id) && !(finding.specId && skip.has(finding.specId));
  });
}

export function improveAllowed(ready: ReadyMeter, proof?: Pick<ProofMeter, "cycle"> | null): boolean {
  if (proof?.cycle?.next === "improve") return true;
  if (ready.jevCurrent === true && (ready.alreadyImproved?.length ?? 0) > 0) return false;
  const open = improveFindings(ready);
  if (open.length === 0) return false;
  if (open.some((finding) => finding.kind === "persona_missing")) return true;
  if (ready.jevCurrent !== true) return false;
  return ready.state === "blocked";
}

export function improveHint(ready: ReadyMeter): string {
  const first = improveFindings(ready).find((finding) => finding.severity === "blocker") ?? improveFindings(ready)[0];
  return first?.message ?? "One Improve move for the next failing check.";
}

export function assertImproveAllowed(ready: ReadyMeter, proof?: Pick<ProofMeter, "cycle"> | null): void {
  if (!improveAllowed(ready, proof)) {
    throw new ImproveLockedError();
  }
}

export function emitQuestionTurnBrief(spec: SpecAst | null): string {
  return [
    `# Improve: ${spec?.requirementId ?? "requirement"}`,
    "",
    "This turn is an owner question. Do not patch requirement.md.",
    "Req0 already wrote derived/agent-questions.json. That file is the only write this turn.",
    "",
  ].join("\n");
}

export function emitImproveBrief(input: {
  spec: SpecAst | null;
  ready: ReadyMeter;
  move: Extract<ImproveMove, { kind: "patch" }>;
  standards?: LoadedStandards | null;
}): string {
  const spec = input.spec;
  const move = input.move;
  const personas = move.patch === "persona";
  const ruleIds = spec?.businessRules.map((rule) => rule.id) ?? [];
  const useCaseIds = spec?.useCases.map((useCase) => useCase.id) ?? [];
  const nextRule = nextNumberedId("BR", ruleIds);
  const nextUseCase = nextNumberedId("UC", useCaseIds);
  const names = move.constraint?.controls?.join(", ");
  const blocker = input.ready.findings.find((finding) => finding.severity === "blocker");

  const lines = [
    `# Improve: ${spec?.requirementId ?? "requirement"}`,
    "",
    "One turn, one move. Do that move, then stop.",
    "",
  ];

  if (move.constraint?.text) {
    lines.push("## Owner constraint", "", move.constraint.text, "");
  }

  lines.push(
    "## This turn",
    "",
    ...thisTurnLines(move, nextUseCase, names),
    "",
    "## Grammar",
    "",
    ...contradictionRuleLines(),
    "Edit only the use case this brief names. You may add the next UC-NNN only when this brief names a split or a coverage gap. Then stop.",
    "Do not rewrite a rule Observable whose noul is already at or above 0.75.",
    "",
  );

  if (move.violation || move.gap || move.finding || move.cycle) {
    lines.push("## Named work", "");
    if (move.cycle) {
      const conflict = move.cycle.conflict;
      if (conflict?.kind === "seed-empty") {
        lines.push(`- ${conflict.caseId} preconditions: ${conflict.preconditions}`);
        lines.push(`- ${conflict.caseId} outcome: ${conflict.outcome}`);
        lines.push(`- Locked seed: ${conflict.seedText}`);
      }
      for (const item of move.cycle.cases) {
        const noul = typeof item.noul === "number" ? ` (noul ${item.noul.toFixed(2)})` : "";
        lines.push(`- ${item.id}${noul}: ${item.message}`);
      }
      lines.push("");
    } else if (move.violation) {
      lines.push(`- ${move.violation.specId}: ${move.violation.message}`);
      if (move.split) {
        lines.push(`- Split: add ${nextUseCase} so each actor keeps their own screen. Do not invent any other ID.`);
      }
      lines.push("");
      lines.push(...excerptForFinding({ specId: move.violation.specId } as ReadyFinding, spec));
    } else if (move.gap) {
      lines.push(`- ${move.gap.specId}: ${move.gap.message}`);
      if (move.addUseCase) {
        lines.push(`- Add ${nextUseCase} so ${move.gap.specId} has a use case. Do not invent any other ID.`);
      }
      lines.push("");
      lines.push(...excerptForFinding({ specId: move.gap.specId }, spec));
    } else if (move.finding) {
      lines.push(`- ${move.finding.specId ?? move.finding.id}: ${move.finding.message}`);
      lines.push("");
      lines.push(...excerptForFinding(move.finding, spec));
    }
  }

  if (blocker && blocker.id !== move.finding?.id && blocker.specId !== move.violation?.specId) {
    lines.push(
      "## Ready checklist",
      "",
      `- Next failing check after this move: ${blocker.specId ?? blocker.id}. ${blocker.message}`,
      `- Do not chase pack.agent-ready. Ready opens from the checklist, not that noul.`,
      "",
    );
  }

  lines.push(
    "## Opinionated rules",
    "",
    `- Contradiction pass is noul at or below ${NOUL_FAIL.toFixed(2)}. Lower is better. Do not try to raise this number.`,
    `- Completeness pass is noul at or above ${NOUL_PASS.toFixed(2)}.`,
    "- `Choose …` is an allow path. `Look for …` is a deny path. Do not invert a use case to match a matrix cell.",
    `- True: ${CONTRADICTION_TRUE}`,
    `- False: ${CONTRADICTION_FALSE}`,
    "- Do not write matrix talk in Outcome or Entities: no `is allow`, `is deny`, no restating action cells.",
    personas
      ? "- Missing persona: prefer asking whether the owner has a real test user. If they do not, add `email: <role-slug>@example.test` and `password: test-only-not-production` in fixtures/personas.yaml."
      : "- Do not add personas unless this brief is a persona fix.",
    "",
    ...standardsBriefSection(input.standards, { questions: false }),
    "## Fence",
    "",
    personas
      ? "- The only write this turn is requirement.md, except you may also edit fixtures/personas.yaml for the missing persona."
      : "- The only write this turn is requirement.md.",
    "- Do not write derived/agent-questions.json.",
    move.split
      ? `- You may add ${nextUseCase} because this brief names a split. Do not add ${nextRule} or any other ID.`
      : move.addUseCase
        ? `- You may add ${nextUseCase} because this brief names a coverage gap. Do not add ${nextRule} or any other ID.`
        : `- Do not add ${nextRule} or ${nextUseCase}. This brief does not name a split.`,
    "- Do not implement the product app.",
    "- Stop after the patch so the owner can review the diff, then Check with Jev. Do not Check yourself.",
    "",
  );

  return `${lines.join("\n")}\n`;
}

function thisTurnLines(
  move: Extract<ImproveMove, { kind: "patch" }>,
  nextUseCase: string,
  names: string | undefined,
): string[] {
  if (move.patch === "persona" && move.finding) {
    return [
      `Add a persona for ${move.finding.specId ?? "the missing role"}. Then stop.`,
    ];
  }
  if (move.patch === "constraint" && move.constraint?.optionId === "identity-only") {
    return [
      `Remove ${names ?? "the foreign controls"} from the glossary, rules, use cases, and matrix.`,
      "Do not rewrite other use cases except to drop those controls. Then stop.",
    ];
  }
  if (move.patch === "constraint" && move.constraint?.optionId === "visibility-only") {
    return [
      "Keep a Look-for of an allow cell only where a business rule in this pack names that control absent under this use case's preconditions.",
      move.violation
        ? `Fix ${move.violation.specId}: ${move.violation.message}`
        : "If no such hide rule exists for a Look-for of an allow cell, edit that use case.",
      "Then stop.",
    ];
  }
  if (move.patch === "constraint" && move.constraint?.optionId === "look-for-hide") {
    return [
      "Keep the Look-for.",
      "Add or tighten a business rule that names this control absent under these preconditions.",
      "Do not invert the use case. Then stop.",
    ];
  }
  if (move.patch === "constraint" && move.constraint?.optionId === "look-for-choose") {
    return [
      `Change the Look-for on ${move.constraint.given ?? "this use case"} to Choose. This is an allow path. Then stop.`,
    ];
  }
  if (move.patch === "constraint" && move.constraint?.optionId === "look-for-deny") {
    return [`Change this actor's matrix cell to deny for ${names ?? "that action"}. Then stop.`];
  }
  if (move.patch === "constraint") {
    return [
      "Follow the owner constraint above.",
      move.violation ? `Then fix this named violation: ${move.violation.message}` : "Do not start a second rewrite.",
      "Then stop.",
    ];
  }
  if (move.patch === "grammar" && move.violation) {
    const lines = [`Fix ${move.violation.specId} only.`, move.violation.message];
    if (move.violation.kind === "look-for-allow") {
      lines.push(
        "If a business rule already says this control is absent under these preconditions, do not rewrite this use case.",
      );
    }
    lines.push(
      move.split ? `You may add ${nextUseCase} to split that mixed screen. Then stop.` : "Then stop.",
    );
    return lines;
  }
  if (move.patch === "rule" && move.finding) {
    return [`Make ${move.finding.specId ?? "this rule"} testable. Then stop.`];
  }
  if (move.patch === "proof-cycle" && move.cycle) {
    const id = move.cycle.conflict?.caseId ?? move.cycle.caseIds.join(", ");
    if (move.constraint?.optionId === "keep-empty") {
      return [
        `Keep ${id}'s empty-state outcome.`,
        "Do not share the locked seed with this actor. Edit that use case only. Do not invent another ID.",
        "Fix from proof cannot edit requirement.md. Do not change the product app. Then stop.",
      ];
    }
    if (move.constraint?.optionId === "keep-seed") {
      return [
        "Keep the locked seed.",
        `Edit ${id} so the outcome is not an empty list. Do not invent another ID.`,
        "Fix from proof cannot edit requirement.md. Do not change the product app. Then stop.",
      ];
    }
    return [
      `Edit requirement.md so ${id} matches the owner close.`,
      "Fix from proof cannot edit requirement.md.",
      "Do not change the product app. Then stop.",
    ];
  }
  if (move.patch === "completeness" && move.gap) {
    return [
      `Add ${nextUseCase} so ${move.gap.specId} has a use case.`,
      move.gap.message,
      "Then stop.",
    ];
  }
  if (move.finding) {
    return [`${move.finding.message} Then stop.`];
  }
  return ["Do the named move, then stop."];
}

export function nextNumberedId(prefix: string, ids: string[]): string {
  let max = 0;
  for (const id of ids) {
    const match = id.match(new RegExp(`^${prefix}-(\\d+)$`));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

export function excerptForFinding(finding: Pick<ReadyFinding, "specId">, spec: SpecAst | null | undefined): string[] {
  if (!spec) return [];
  const useCase = spec.useCases.find((item) => item.id === finding.specId);
  if (useCase) {
    const cells = spec.matrix.actions
      .map((action) => `${action.id}: ${action.permissions[useCase.actor] ?? "—"}`)
      .join("; ");
    return [
      "Current spec:",
      "",
      `- Actor: ${useCase.actor}`,
      `- Preconditions: ${useCase.preconditions}`,
      "- Steps:",
      ...useCase.steps.map((step, index) => `  ${index + 1}. ${step}`),
      `- Outcome: ${useCase.outcome}`,
      `- Matrix for ${useCase.actor}: ${cells || "—"}`,
      "",
    ];
  }
  const rule = spec.businessRules.find((item) => item.id === finding.specId);
  if (rule) {
    return [
      "Current spec:",
      "",
      `- Statement: ${rule.statement}`,
      `- Observable: ${rule.observable}`,
      "",
    ];
  }
  return [];
}
