import { adapterDisplayName } from "./adapter.js";
import { createHash } from "node:crypto";
import { NOUL_FAIL, NOUL_PASS } from "./gates.js";
import { coverageGaps, grammarViolations } from "./grammar-check.js";
import { improveAllowed } from "./improve.js";
import { missingPersonaRoles, type PersonasResult } from "./personas.js";
import { computeStages, primaryAction } from "./stages.js";
import type {
  BuildMeter,
  BuildRun,
  CompileResult,
  Health,
  JevRun,
  ReadyFinding,
  ReadyMeter,
  SpecAst,
} from "./types.js";

export function specHash(spec: SpecAst): string {
  return createHash("sha256").update(JSON.stringify(spec)).digest("hex");
}

/** Pids of implement agents this process launched and is still waiting on. */
export const followedImplementPids = new Set<number>();

export const IMPLEMENT_INTERRUPTED =
  "Implement was interrupted. This Req0 process is not following an implement agent. Reimplement or Fix from proof.";

export function followImplementPid(pid?: number): void {
  if (typeof pid === "number" && pid > 0) followedImplementPids.add(pid);
}

export function unfollowImplementPid(pid?: number): void {
  if (typeof pid === "number") followedImplementPids.delete(pid);
}

export function evaluateBuild(spec: SpecAst | null, run: BuildRun | null): BuildMeter {
  if (!run) return { state: "not_yet" };
  if (spec && run.specHash !== specHash(spec) && run.state !== "failed") {
    return {
      state: "stale",
      adapter: run.adapter,
      message: "Spec changed after the last implement run.",
    };
  }
  if (run.state === "running" && !isFollowedImplement(run.pid)) {
    if (run.waitingOnQuestions) {
      return {
        state: "running",
        adapter: run.adapter,
        message: run.message,
        ...(run.phase ? { phase: run.phase } : {}),
      };
    }
    return {
      state: "failed",
      adapter: run.adapter,
      message: IMPLEMENT_INTERRUPTED,
      ...(run.phase ? { phase: run.phase } : {}),
    };
  }
  return {
    state: run.state,
    adapter: run.adapter,
    message: run.message,
    ...(run.ignored ? { ignored: true } : {}),
    ...(run.phase ? { phase: run.phase } : {}),
  };
}

export class IgnoreBuildLockedError extends Error {
  readonly code = "ignore_build_gate";

  constructor(message = "Ignore is only when Build failed.") {
    super(message);
    this.name = "IgnoreBuildLockedError";
  }
}

export function isFollowedImplement(pid?: number): boolean {
  return typeof pid === "number" && pid > 0 && followedImplementPids.has(pid);
}

export function implementProcessGone(pid?: number): boolean {
  if (typeof pid !== "number" || pid <= 0) return true;
  try {
    process.kill(pid, 0);
    return false;
  } catch {
    return true;
  }
}

export function emptyReady(reason: ReadyMeter["reason"] = "spec_invalid"): ReadyMeter {
  return {
    state: "not_yet",
    reason,
    blockers: 0,
    nits: 0,
    jevCurrent: false,
    findings: [],
  };
}

export function attachReady(
  result: CompileResult,
  input: {
    personas: PersonasResult;
    jevRun?: JevRun | null;
    hasApiKey: boolean;
  },
): CompileResult {
  const ready = evaluateReady({
    spec: result.spec,
    specState: result.health.spec.state,
    personas: input.personas,
    jevRun: input.jevRun,
    hasApiKey: input.hasApiKey,
  });
  return {
    ...result,
    health: applyReadyToHealth(result.health, ready),
  };
}

export function evaluateReady(input: {
  spec: SpecAst | null;
  specState: Health["spec"]["state"];
  personas: PersonasResult;
  jevRun?: JevRun | null;
  hasApiKey: boolean;
}): ReadyMeter {
  if (input.specState !== "valid" || !input.spec) {
    return emptyReady("spec_invalid");
  }

  const findings: ReadyFinding[] = [];

  if (input.personas.missingFile) {
    findings.push({
      id: "persona.file",
      kind: "persona_missing",
      severity: "blocker",
      message: "fixtures/personas.yaml is missing. Ready needs a test persona per matrix role.",
    });
  }

  for (const finding of input.personas.findings) {
    findings.push({
      id: `persona.parse.${finding.line}`,
      kind: "persona_missing",
      severity: "blocker",
      message: finding.message,
      line: finding.line,
    });
  }

  for (const role of missingPersonaRoles(input.spec, input.personas)) {
    findings.push({
      id: `persona.missing.${role}`,
      kind: "persona_missing",
      severity: "blocker",
      message: `Role "${role}" has no persona in fixtures/personas.yaml.`,
      specId: role,
    });
  }

  let packNoul: number | undefined;
  let nextId: string | undefined;
  const run =
    input.jevRun && input.jevRun.specHash === specHash(input.spec) ? input.jevRun : null;

  if (run) {
    const byId = new Map(run.answers.map((answer) => [answer.id, answer]));
    for (const rule of input.spec.businessRules) {
      const answer = byId.get(`rule.observable.${rule.id}`);
      if (!answer || typeof answer.noul !== "number") continue;
      classifyNoul(findings, {
        id: `ready.untestable.${rule.id}`,
        kind: "untestable_rule",
        specId: rule.id,
        line: rule.line,
        noul: answer.noul,
        yesMeansPass: true,
        blockerMessage: `${rule.id} is not testable. Observable does not make Statement noticeable (noul ${fmt(answer.noul)}).`,
        nitMessage: `${rule.id} observability is uncertain (noul ${fmt(answer.noul)}).`,
      });
    }

    for (const violation of grammarViolations(input.spec)) {
      const useCase = input.spec.useCases.find((item) => item.id === violation.specId);
      const answer = byId.get(`usecase.contradicts.${violation.specId}`);
      const noul = typeof answer?.noul === "number" ? answer.noul : undefined;
      if (typeof noul === "number" && noul <= NOUL_FAIL) continue;
      findings.push({
        id: `ready.contradict.${violation.specId}`,
        kind: "matrix_contradiction",
        severity: "blocker",
        message:
          typeof noul === "number"
            ? `${violation.message} (noul ${fmt(noul)}). Contradiction pass is ${NOUL_FAIL} or below.`
            : violation.message,
        specId: violation.specId,
        line: useCase?.line,
        noul,
      });
    }

    const choice = byId.get("pack.next-id");
    if (choice?.choice) nextId = choice.choice;

    const pack = byId.get("pack.agent-ready");
    if (typeof pack?.noul === "number") packNoul = pack.noul;

    for (const answer of run.answers) {
      if (!answer.id.startsWith("std.") || typeof answer.noul !== "number") continue;
      classifyStandardsNoul(findings, {
        id: `ready.${answer.id}`,
        noul: answer.noul,
        spec: input.spec,
        failMessage: `${answer.id} does not meet the house standard (noul ${fmt(answer.noul)}).`,
        uncertainMessage: `${answer.id} is uncertain against the house standard (noul ${fmt(answer.noul)}).`,
      });
    }

    const checklistOpen = findings.some(
      (finding) =>
        finding.severity === "blocker" &&
        (finding.kind === "untestable_rule" ||
          finding.kind === "matrix_contradiction" ||
          finding.kind === "persona_missing" ||
          finding.kind === "standards"),
    );

    for (const [id, section] of [
      ["section.score.business-rules", "Business Rules"],
      ["section.score.use-cases", "Use Cases"],
      ["section.score.roles-permissions", "Roles & Permissions"],
    ] as const) {
      const answer = byId.get(id);
      if (!answer || typeof answer.score !== "number") continue;
      if (answer.score >= 2) continue;
      if (answer.score >= 1.5 && !checklistOpen) continue;
      findings.push({
        id: `ready.section.${id}`,
        kind: "section_score",
        severity: "nit",
        message:
          answer.score < 1
            ? `${section} is empty for a coding agent.`
            : `${section} is only partial for a coding agent.`,
        specId: section,
      });
    }
  }

  const blockers = findings.filter((finding) => finding.severity === "blocker").length;
  const nits = findings.filter((finding) => finding.severity === "nit").length;
  findings.sort((a, b) => Number(b.severity === "blocker") - Number(a.severity === "blocker"));

  const jevCurrent = Boolean(run);

  if (blockers > 0) {
    return {
      state: "blocked",
      reason: "blockers",
      blockers,
      nits,
      nextId: nextId ?? firstSpecId(findings),
      packNoul,
      jevCurrent,
      findings,
    };
  }

  if (run) {
    return {
      state: "ready",
      reason: "passed",
      blockers: 0,
      nits,
      nextId,
      packNoul,
      jevCurrent: true,
      findings,
    };
  }

  return {
    state: "not_yet",
    reason: input.hasApiKey ? "unchecked" : "no_api_key",
    blockers: 0,
    nits: 0,
    findings,
    packNoul,
    jevCurrent: false,
  };
}

export function applyReadyToHealth(health: Health, ready: ReadyMeter): Health {
  const stages = computeStages(health, ready);
  const nextAction = primaryAction(health, ready, stages);
  return { ...health, ready, stages, nextAction, howThisIsGoing: goingCopy(health, ready) };
}

function goingCopy(health: Health, ready: ReadyMeter): string {
  const specState = health.spec.state;
  const errors = health.spec.findings.filter((finding) => finding.severity === "error");

  if (specState === "empty") return "Nothing here yet. Create the pack to begin.";
  if (specState !== "valid") {
    const first = errors[0];
    return errors.length === 1
      ? `1 compile error. ${first?.message ?? "Keep filling the spec."}`
      : `${errors.length} compile errors. Spec is drafting, not valid.`;
  }

  if (ready.state === "blocked") {
    return ready.nits > 0
      ? `${ready.blockers} blocker${ready.blockers === 1 ? "" : "s"}, ${ready.nits} nit${ready.nits === 1 ? "" : "s"}. ${nextLine(ready)}`
      : `${ready.blockers} blocker${ready.blockers === 1 ? "" : "s"}. ${nextLine(ready)}`;
  }

  if (ready.state === "ready") {
    if (health.build.owned === false || health.build.state === "succeeded" || health.build.ignored) {
      return proofGoing(health);
    }
    if (health.build.state === "running") {
      const agent = adapterDisplayName(health.build.adapter ?? "cursor");
      if (health.build.phase === "plan") {
        return `${agent} agent is planning this implement pass. Stop ends the run.`;
      }
      return `${agent} agent is running. Activity shows tools and messages as they happen. Stop ends the run. Build Succeeded is not proof the app boots.`;
    }
    if (health.build.state === "stale") return "Spec changed after the last implement run. Build is stale.";
    return ready.nits > 0
      ? `Ready. Zero blockers, ${ready.nits} nit${ready.nits === 1 ? "" : "s"}. Implementation is next.`
      : "Ready. Zero blockers. Implementation is next.";
  }

  if (ready.reason === "no_api_key") {
    return "The pack is valid. Ready stays Not yet until a TypeSafe API key is set. Persona checks do not need a key.";
  }
  return "The pack is valid. Check it with Jev to turn on Ready.";
}

function classifyStandardsNoul(
  findings: ReadyFinding[],
  input: {
    id: string;
    noul: number;
    spec: SpecAst;
    failMessage: string;
    uncertainMessage: string;
  },
): void {
  if (input.noul >= NOUL_PASS) return;
  const completeness = input.id === "ready.std.pack.completeness";
  const usecases = input.id === "ready.std.document.usecases-complete";
  if (completeness) {
    const gap = coverageGaps(input.spec)[0];
    findings.push({
      id: input.id,
      kind: "standards",
      severity: gap ? "blocker" : "nit",
      message: gap
        ? `Pack completeness is ${fmt(input.noul)} (pass is ${NOUL_PASS}). ${gap.message}`
        : `Pack completeness is ${fmt(input.noul)} (pass is ${NOUL_PASS}). No missing piece remains in this pack.`,
      specId: gap?.specId ?? "completeness",
      noul: input.noul,
    });
    return;
  }
  if (usecases) {
    findings.push({
      id: input.id,
      kind: "standards",
      severity: "nit",
      message: `Use-case completeness is ${fmt(input.noul)} (pass is ${NOUL_PASS}).`,
      specId: "usecases-complete",
      noul: input.noul,
    });
    return;
  }
  findings.push({
    id: input.id,
    kind: "standards",
    severity: "nit",
    message: input.noul <= NOUL_FAIL ? input.failMessage : input.uncertainMessage,
    noul: input.noul,
  });
}

function classifyNoul(
  findings: ReadyFinding[],
  input: {
    id: string;
    kind: ReadyFinding["kind"];
    specId: string;
    line: number;
    noul: number;
    yesMeansPass: boolean;
    blockerMessage: string;
    nitMessage: string;
  },
): void {
  const pass = input.yesMeansPass ? input.noul >= NOUL_PASS : input.noul <= NOUL_FAIL;
  const fail = input.yesMeansPass ? input.noul <= NOUL_FAIL : input.noul >= NOUL_PASS;
  if (pass) return;
  findings.push({
    id: input.id,
    kind: fail ? input.kind : "uncertain",
    severity: fail ? "blocker" : "nit",
    message: fail ? input.blockerMessage : input.nitMessage,
    specId: input.specId,
    line: input.line,
    noul: input.noul,
  });
}

function firstSpecId(findings: ReadyFinding[]): string | undefined {
  return findings.find((finding) => finding.specId)?.specId;
}

function nextLine(ready: ReadyMeter): string {
  const first = ready.findings.find((finding) => finding.severity === "blocker");
  if (improveAllowed(ready)) {
    return first ? `Improve it: ${first.message}` : "Improve it writes one move.";
  }
  if (first) return first.message;
  if (ready.nextId) return `Fix ${ready.nextId} next.`;
  return "Fix the blockers.";
}

function fmt(noul: number): string {
  return noul.toFixed(2);
}

function proofGoing(health: Health): string {
  if (!health.proof.runtime) return "Proof needs fixtures/runtime.yaml.";
  if (health.proof.cycle) return health.proof.cycle.message;
  if (health.proof.state === "failed") {
    const detail = health.proof.message ? `Proof failed: ${health.proof.message}` : "Proof failed.";
    return health.build.owned === false ? detail : `${detail} Fix from proof updates the app from the last report.`;
  }
  if (health.proof.state === "needs_review") {
    return health.build.owned === false
      ? "Proof needs review."
      : "Proof needs review. Fix from proof updates the app from the last report.";
  }
  if (health.proof.state === "stale") return "Proof is stale.";
  return "";
}

