import type { AgentQuestionsRound } from "./agent-questions.js";
import { NOUL_FAIL } from "./gates.js";
import type {
  ProofCaseSnapshot,
  ProofCycle,
  ProofCycleCase,
  ProofCycleConflict,
  ProofRun,
  ProofVerdict,
  QaCase,
} from "./types.js";

export type ProofCycleEvidence = {
  productChanged?: boolean;
  planText?: string;
  answersText?: string;
  cases?: Pick<QaCase, "id" | "preconditions" | "outcome" | "steps">[];
};

export function snapshotProofCases(run: ProofRun): { specHash: string; cases: ProofCaseSnapshot[] } {
  return {
    specHash: run.specHash,
    cases: run.cases.map((item) => ({
      id: item.id,
      verdict: item.verdict,
      message: item.message,
      ...(typeof item.noul === "number" ? { noul: item.noul } : {}),
    })),
  };
}

export function detectProofCycle(input: {
  previous: ProofRun | null | undefined;
  current: ProofRun;
  evidence?: ProofCycleEvidence;
}): ProofCycle | null {
  const previous = input.previous;
  if (!previous || previous.specHash !== input.current.specHash) return null;
  const stuck = stuckCases(previous.cases, input.current.cases);
  if (stuck.length === 0) return null;

  const evidence = input.evidence ?? {};
  const corpus = `${evidence.planText ?? ""}\n${evidence.answersText ?? ""}`;
  const conflict = seedEmptyConflict(corpus, stuck, evidence);
  const next = cycleNext(stuck, evidence, corpus, conflict);
  return {
    caseIds: stuck.map((item) => item.id),
    cases: stuck,
    next,
    message: cycleMessage(stuck, next, corpus, evidence.productChanged === true),
    ...(conflict ? { conflict } : {}),
  };
}

export function productChangedBetweenProves(input: {
  planText?: string;
  previousBuildAt?: string;
  currentBuildAt?: string;
}): boolean {
  if (saysNoProductChange(input.planText ?? "")) return false;
  return Boolean(
    input.previousBuildAt && input.currentBuildAt && input.previousBuildAt !== input.currentBuildAt,
  );
}

export function answersEvidence(round: AgentQuestionsRound | null | undefined): string {
  if (!round?.questions.length) return "";
  return round.questions
    .map((question) => {
      const optionLabels = (question.options ?? []).map((option) => option.label).join(" ");
      const answer = question.answer;
      const value = answer?.skipped
        ? "skipped"
        : [answer?.text, answer?.optionId].filter(Boolean).join(" ");
      return `${question.prompt} ${optionLabels} ${value}`.trim();
    })
    .join("\n");
}

export function parseProofCycle(raw: unknown): ProofCycle | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const body = raw as Record<string, unknown>;
  if (body.next !== "improve" && body.next !== "reprove" && body.next !== "wait") return undefined;
  if (typeof body.message !== "string" || !body.message.trim()) return undefined;
  if (!Array.isArray(body.caseIds) || !body.caseIds.every((id) => typeof id === "string")) return undefined;
  const cases = Array.isArray(body.cases)
    ? body.cases
        .map((item) => parseCycleCase(item))
        .filter((item): item is ProofCycleCase => Boolean(item))
    : [];
  if (cases.length === 0 && body.caseIds.length === 0) return undefined;
  const conflict = parseConflict(body.conflict);
  return {
    caseIds: body.caseIds,
    cases: cases.length ? cases : body.caseIds.map((id) => ({ id, message: body.message as string })),
    next: body.next,
    message: body.message,
    ...(conflict ? { conflict } : {}),
  };
}

function parseConflict(raw: unknown): ProofCycleConflict | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const body = raw as Record<string, unknown>;
  if (body.kind !== "seed-empty") return undefined;
  if (typeof body.caseId !== "string" || !body.caseId.trim()) return undefined;
  if (typeof body.preconditions !== "string" || typeof body.outcome !== "string") return undefined;
  if (typeof body.seedText !== "string") return undefined;
  return {
    kind: "seed-empty",
    caseId: body.caseId,
    preconditions: body.preconditions,
    outcome: body.outcome,
    seedText: body.seedText,
  };
}

function parseCycleCase(raw: unknown): ProofCycleCase | null {
  if (!raw || typeof raw !== "object") return null;
  const body = raw as Record<string, unknown>;
  if (typeof body.id !== "string" || !body.id.trim()) return null;
  if (typeof body.message !== "string") return null;
  return {
    id: body.id,
    message: body.message,
    ...(typeof body.noul === "number" ? { noul: body.noul } : {}),
  };
}

function stuckCases(
  previous: { id: string; verdict: ProofVerdict; noul?: number; message: string }[],
  current: { id: string; verdict: ProofVerdict; noul?: number; message: string }[],
): ProofCycleCase[] {
  const prior = new Map(previous.map((item) => [item.id, item]));
  const stuck: ProofCycleCase[] = [];
  for (const item of current) {
    if (!isOpenVerdict(item.verdict)) continue;
    const last = prior.get(item.id);
    if (!last || !isOpenVerdict(last.verdict)) continue;
    if (!noulSameSide(last.noul, item.noul) && last.message !== item.message) continue;
    stuck.push({
      id: item.id,
      message: item.message,
      ...(typeof item.noul === "number" ? { noul: item.noul } : {}),
    });
  }
  return stuck;
}

function isOpenVerdict(verdict: ProofVerdict): boolean {
  return verdict === "fail" || verdict === "review";
}

function noulSameSide(left?: number, right?: number): boolean {
  if (typeof left !== "number" || typeof right !== "number") return false;
  return left <= NOUL_FAIL === right <= NOUL_FAIL;
}

function cycleNext(
  stuck: ProofCycleCase[],
  evidence: ProofCycleEvidence,
  corpus: string,
  conflict: ProofCycleConflict | null,
): ProofCycle["next"] {
  if (stuck.some((item) => harnessFailure(item.message))) return "reprove";
  if (saysSpecEdit(corpus) || conflict) return "improve";
  if (saysNoProductChange(corpus) && emptyStuckCase(stuck, evidence)) return "improve";
  if (evidence.productChanged) return "wait";
  return "wait";
}

function cycleMessage(
  stuck: ProofCycleCase[],
  next: ProofCycle["next"],
  corpus: string,
  productChanged: boolean,
): string {
  const stuckLine = `${formatStuck(stuck)}. Another product pass did not move ${stuck.length === 1 ? "it" : "them"}.`;
  if (next === "reprove") {
    const harness = stuck.find((item) => harnessFailure(item.message));
    return `${stuckLine} ${harness?.message ?? "The harness did not enter a named value, or opened the wrong target."} Do not change the product for this. Re-prove after the runner can follow the step.`;
  }
  if (next === "improve") {
    return `${stuckLine} Fix from proof cannot edit requirement.md. Improve those cases.`;
  }
  if (productChanged) {
    return `${stuckLine} The last code change did not move the case. Wait for the owner.`;
  }
  if (saysNoProductChange(corpus)) {
    return `${stuckLine} Fix from proof cannot edit requirement.md. Wait for the owner.`;
  }
  return `${stuckLine} Wait for the owner.`;
}

function formatStuck(stuck: ProofCycleCase[]): string {
  const bits = stuck.map((item) =>
    typeof item.noul === "number" ? `${item.id} (noul ${item.noul.toFixed(2)})` : item.id,
  );
  if (bits.length === 1) return `${bits[0]} is stuck`;
  return `${bits.join(", ")} are stuck`;
}

export function harnessFailure(message: string): boolean {
  return /\bharness could not enter\b|\bcould not enter\b|\bcould not follow:\b|\bno option matching\b|\bwrong target\b/i.test(
    message,
  );
}

export function saysNoProductChange(text: string): boolean {
  return /\bnot to change the product\b|\bdo not change the product\b|\bdon't change the product\b|\bno product change\b|\bschema delta[:\s]*none\b/i.test(
    text,
  );
}

export function saysSpecEdit(text: string): boolean {
  return /\bspec edit\b|\bedit requirement\.md\b|\bimprove (the )?(spec|requirement)\b|\bchange the spec\b|\bclose is (a )?spec\b/i.test(
    text,
  );
}

function seedLocked(text: string): boolean {
  return /\bseed\b|\blocked (fixture|data)\b|\bfixture data\b/i.test(text);
}

function emptyStateText(text: string): boolean {
  return /\bempty\b|\bno(?:\s+\w+){0,4}\s+rows\b|\bno listings\b|\bno (records|items|results)\b|\bnothing (to show|listed)\b/i.test(
    text,
  );
}

function emptyStuckCase(
  stuck: ProofCycleCase[],
  evidence: ProofCycleEvidence,
): NonNullable<ProofCycleEvidence["cases"]>[number] | null {
  if (!evidence.cases?.length) return null;
  const stuckIds = new Set(stuck.map((item) => item.id));
  return (
    evidence.cases.find(
      (item) => stuckIds.has(item.id) && emptyStateText(`${item.preconditions} ${item.outcome}`),
    ) ?? null
  );
}

function seedEmptyConflict(
  corpus: string,
  stuck: ProofCycleCase[],
  evidence: ProofCycleEvidence,
): ProofCycleConflict | null {
  const found = emptyStuckCase(stuck, evidence);
  if (!found) return null;
  if (!seedLocked(corpus) && !saysNoProductChange(corpus)) return null;
  return {
    kind: "seed-empty",
    caseId: found.id,
    preconditions: found.preconditions,
    outcome: found.outcome,
    seedText: seedQuote(evidence.answersText || corpus),
  };
}

function seedQuote(text: string): string {
  const line = text.split(/\n/).find((item) => /\bseed\b/i.test(item));
  const clipped = (line ?? text).replace(/\s+/g, " ").trim();
  if (clipped.length <= 220) return clipped;
  return `${clipped.slice(0, 219)}…`;
}
