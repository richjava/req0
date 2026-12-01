import { NOUL_FAIL, NOUL_PASS } from "./gates.js";
import { questionsBriefSection } from "./agent-questions.js";
import { standardsBriefSection, type LoadedStandards } from "./standards.js";
import type { JevAnswer, JevPack, JevQuestion, ReadyFinding, ReadyMeter, SpecAst } from "./types.js";

export class ImproveLockedError extends Error {
  readonly code = "improve_gate";

  constructor(message = "Improve it is only when Ready is blocked or pack noul is below 0.75.") {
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

export function improveAllowed(ready: ReadyMeter): boolean {
  if (ready.jevCurrent === true && (ready.alreadyImproved?.length ?? 0) > 0) return false;
  const open = improveFindings(ready);
  if (open.length === 0) return false;
  if (open.some((finding) => finding.kind === "persona_missing")) return true;
  if (ready.jevCurrent !== true) return false;
  if (ready.state === "blocked") return true;
  return typeof ready.packNoul === "number" && ready.packNoul < NOUL_PASS;
}

export function improveHint(ready: ReadyMeter): string {
  if (typeof ready.packNoul === "number" && ready.packNoul < NOUL_PASS) {
    return `Opinionated pass to raise pack noul above ${NOUL_PASS.toFixed(2)}.`;
  }
  const first = improveFindings(ready)[0];
  return first?.message ?? "Opinionated pass for Ready blockers.";
}

export function assertImproveAllowed(ready: ReadyMeter): void {
  if (!improveAllowed(ready)) {
    throw new ImproveLockedError();
  }
}

export function emitImproveBrief(input: {
  spec: SpecAst | null;
  ready: ReadyMeter;
  findings?: ReadyFinding[];
  standards?: LoadedStandards | null;
  jevPack?: JevPack;
  answers?: JevAnswer[];
}): string {
  const findings = sortImproveFindings(input.findings ?? improveFindings(input.ready));
  const personas = findings.some((finding) => finding.kind === "persona_missing");
  const noul =
    typeof input.ready.packNoul === "number" ? input.ready.packNoul.toFixed(2) : "unknown";
  const ruleIds = input.spec?.businessRules.map((rule) => rule.id) ?? [];
  const useCaseIds = input.spec?.useCases.map((useCase) => useCase.id) ?? [];
  const specIds = input.spec ? [...ruleIds, ...useCaseIds, ...input.spec.matrix.roles] : [];
  const nextRule = nextNumberedId("BR", ruleIds);
  const nextUseCase = nextNumberedId("UC", useCaseIds);
  const work = openJevWork(input.jevPack, input.answers);

  const lines = [
    `# Improve: ${input.spec?.requirementId ?? "requirement"}`,
    "",
    "Opinionated writer pass. Patch the pack so a coding agent can implement without guessing.",
    "If a required owner decision is missing, write derived/agent-questions.json with channel improve and stop. Do not guess. Do not patch requirement.md in that same turn.",
    "",
    "## Goal",
    "",
    `- pack.agent-ready noul is ${noul}. That single answer is the Ready gate, not an average of the other scores. Pass is noul at or above ${NOUL_PASS.toFixed(2)}.`,
    `- Ready is ${input.ready.state} (${input.ready.blockers} blocker${input.ready.blockers === 1 ? "" : "s"}, ${input.ready.nits} nit${input.ready.nits === 1 ? "" : "s"}).`,
    `- Move the gate by clearing use-case/matrix contradictions (pass noul at or below ${NOUL_FAIL.toFixed(2)}) and house-standard completeness (pass noul at or above ${NOUL_PASS.toFixed(2)}).`,
    "- Do not raise contradiction noul. Do not spend the pass rewriting Observables that already pass.",
    "- Read the house standards. Satisfy them in substance. Emit frozen grammar. Do not copy those files into the pack.",
    "",
    "## Jev answers to move",
    "",
  ];

  if (work.length === 0) {
    lines.push("No open Jev answers below their pass line.", "");
  } else {
    for (const [index, item] of work.entries()) {
      lines.push(`### ${index + 1}. ${item.id}`, "");
      lines.push(`- Instructions: ${item.instructions}`);
      for (const line of item.criteriaLines) lines.push(`- ${line}`);
      lines.push(`- Current: ${item.current}`);
      lines.push(`- Pass: ${item.pass}`);
      lines.push(`- Direction: ${item.direction}`, "");
    }
  }

  lines.push("## Findings", "");
  if (findings.length === 0) {
    lines.push("No open Ready findings.", "");
  }
  for (const [index, finding] of findings.entries()) {
    lines.push(`### ${index + 1}. ${finding.specId ?? finding.id}`, "");
    lines.push(`- Kind: ${finding.kind}`);
    lines.push(`- Severity: ${finding.severity}`);
    if (finding.specId) lines.push(`- Spec id: ${finding.specId}`);
    if (typeof finding.noul === "number") lines.push(`- Noul: ${finding.noul.toFixed(2)}`);
    lines.push(`- Message: ${finding.message}`, "");
    lines.push(...excerptForFinding(finding, input.spec));
  }

  lines.push(
    "## Work",
    "",
    "### Grammar",
    "",
    "One actor per use case. Steps stay inside that actor's matrix column. `Look for …` only for an action that column denies. Outcomes in this pack name only controls this pack defines.",
    `When a use case mixes actors or ends on another role's screen, split it. You may add ${nextUseCase} or ${nextRule} when this brief names that split. Say which finding the new id clears.`,
    "Do not rewrite a rule Observable whose `rule.observable.*` noul is already at or above 0.75.",
    "",
    "### Owner decision",
    "",
    "Behavior owned by another pack, or a real product trade-off, is not a grammar patch. Completeness staying mid-band usually means scope the owner has not decided.",
    "Write `derived/agent-questions.json` with channel improve and stop. Do not patch `requirement.md` in that same turn.",
    "",
    "## Existing spec IDs",
    "",
    `Next free: ${nextRule}, ${nextUseCase}. You may add those only to split a mixed-actor use case named above. Do not invent IDs otherwise.`,
    "",
  );
  if (specIds.length === 0) {
    lines.push("- (none compiled)", "");
  } else {
    for (const id of specIds) lines.push(`- ${id}`);
    lines.push("");
  }

  lines.push(
    "## Opinionated rules",
    "",
    `- Contradiction (usecase.contradicts.*): pass is noul at or below ${NOUL_FAIL.toFixed(2)}. Lower is better. Do not try to raise this number.`,
    `- Completeness and other house-standard noul questions: pass is at or above ${NOUL_PASS.toFixed(2)}. These nits are not Ready blockers by severity, but they are how pack.agent-ready reaches the gate.`,
    "- `Choose …` is an allow path. `Look for …` is a deny path. Do not invert a use case to match a matrix cell.",
    "- A matrix allow cell plus a business rule that hides or disables the control is consistent. Keep those Look-for use cases.",
    "- Do not write matrix talk in Outcome or Entities: no `is allow`, `is deny`, no restating action cells, no `without changing the matrix cell`.",
    "- Name the exact Choose / Look for / Select controls. State tester preconditions.",
    personas
      ? "- Missing persona: prefer asking whether the owner has a real test user. If they do not, add `email: <role-slug>@example.test` and `password: test-only-not-production` in fixtures/personas.yaml."
      : "- Do not add personas unless a finding is persona_missing.",
    "- You may edit every section the open Jev answers name. This is one pack pass.",
    "",
    ...standardsBriefSection(input.standards),
    questionsBriefSection({ channel: "improve" }).trimEnd(),
    "",
    "## Fence",
    "",
    "- Patch `requirement.md` only, then stop — unless you wrote questions and stopped with no patch.",
    personas
      ? "- At least one finding is a missing persona: you may also edit `fixtures/personas.yaml`."
      : "- Do not add files except the patch to `requirement.md`.",
    `- You may add ${nextRule} or ${nextUseCase} only when a Grammar split named above requires it. Do not invent IDs for any other reason.`,
    "- Do not implement the product app.",
    "- Stop after the patch so the owner can review the diff, then Check with Jev. Do not Check yourself.",
    "",
  );

  return `${lines.join("\n")}\n`;
}

export type ImproveJevWork = {
  id: string;
  instructions: string;
  criteriaLines: string[];
  current: string;
  pass: string;
  direction: string;
};

export function openJevWork(pack: JevPack | undefined, answers: JevAnswer[] | undefined): ImproveJevWork[] {
  if (!pack?.questions.length || !answers?.length) return [];
  const byId = new Map(answers.map((answer) => [answer.id, answer]));
  const items: ImproveJevWork[] = [];
  for (const question of pack.questions) {
    const answer = byId.get(question.id);
    if (!answer || !jevAnswerOpen(question, answer)) continue;
    items.push(formatJevWork(question, answer));
  }
  items.sort((a, b) => jevWorkRank(a.id) - jevWorkRank(b.id) || a.id.localeCompare(b.id));
  return items;
}

function jevAnswerOpen(question: JevQuestion, answer: JevAnswer): boolean {
  if (question.id === "pack.next-id") return false;
  if (question.id.startsWith("usecase.contradicts.")) {
    return typeof answer.noul === "number" && answer.noul > NOUL_FAIL;
  }
  if (question.type === "score") return typeof answer.score === "number" && answer.score < 2;
  if (typeof answer.noul === "number") return answer.noul < NOUL_PASS;
  return false;
}

function jevWorkRank(id: string): number {
  if (id.startsWith("usecase.contradicts.")) return 0;
  if (id === "std.pack.completeness" || id === "std.document.usecases-complete") return 1;
  if (id.startsWith("std.")) return 2;
  if (id.startsWith("section.score.")) return 3;
  if (id === "pack.agent-ready") return 4;
  if (id.startsWith("rule.observable.")) return 5;
  return 6;
}

function formatJevWork(question: JevQuestion, answer: JevAnswer): ImproveJevWork {
  const criteria = question.criteria;
  const criteriaLines: string[] = [];
  if (criteria && !Array.isArray(criteria)) {
    if (criteria.true) criteriaLines.push(`True: ${criteria.true}`);
    if (criteria.false) criteriaLines.push(`False: ${criteria.false}`);
    for (const [key, value] of Object.entries(criteria)) {
      if (key === "true" || key === "false") continue;
      criteriaLines.push(`${key}: ${value}`);
    }
  } else if (Array.isArray(criteria)) {
    criteriaLines.push(`Levels: ${criteria.join(" / ")}`);
  }

  if (question.id.startsWith("usecase.contradicts.")) {
    return {
      id: question.id,
      instructions: question.instructions,
      criteriaLines,
      current: `noul ${fmtNoul(answer.noul)}`,
      pass: `noul at or below ${NOUL_FAIL.toFixed(2)}`,
      direction: "Lower is better. Do not try to raise this number.",
    };
  }
  if (question.type === "score") {
    return {
      id: question.id,
      instructions: question.instructions,
      criteriaLines,
      current: `score ${typeof answer.score === "number" ? answer.score.toFixed(2) : "unknown"}`,
      pass: "score 2 (agent-ready)",
      direction: "Higher is better. Below 2 is only partial.",
    };
  }
  return {
    id: question.id,
    instructions: question.instructions,
    criteriaLines,
    current: `noul ${fmtNoul(answer.noul)}`,
    pass: `noul at or above ${NOUL_PASS.toFixed(2)}`,
    direction: "Higher is better.",
  };
}

function sortImproveFindings(findings: ReadyFinding[]): ReadyFinding[] {
  return [...findings].sort((a, b) => findingRank(a) - findingRank(b) || a.id.localeCompare(b.id));
}

function findingRank(finding: ReadyFinding): number {
  if (finding.kind === "matrix_contradiction" || finding.id.includes("contradict")) return 0;
  if (finding.id.includes("std.pack.completeness") || finding.id.includes("std.document.usecases-complete")) {
    return 1;
  }
  if (finding.kind === "standards") return 2;
  if (finding.kind === "section_score") return 3;
  if (finding.kind === "pack_gate") return 4;
  if (finding.kind === "untestable_rule") return 5;
  return 6;
}

export function nextNumberedId(prefix: string, ids: string[]): string {
  let max = 0;
  for (const id of ids) {
    const match = id.match(new RegExp(`^${prefix}-(\\d+)$`));
    if (match) max = Math.max(max, Number(match[1]));
  }
  return `${prefix}-${String(max + 1).padStart(3, "0")}`;
}

function fmtNoul(noul: number | undefined): string {
  return typeof noul === "number" ? noul.toFixed(2) : "unknown";
}

export function excerptForFinding(finding: ReadyFinding, spec: SpecAst | null | undefined): string[] {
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
