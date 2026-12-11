import type {
  Health,
  ProofAccepted,
  ProofCaseResult,
  ProofReviewCase,
  ProofRun,
  ReadyMeter,
  SpecAst,
  UseCase,
} from "./types.js";

export class ProofReviewLockedError extends Error {
  readonly code = "proof_review_gate";

  constructor(message = "Review is only after a proof that needs review and has no failed cases.") {
    super(message);
    this.name = "ProofReviewLockedError";
  }
}

export function reviewProofAllowed(health: Health, ready: ReadyMeter = health.ready): boolean {
  if (ready.state !== "ready") return false;
  if (health.proof.state !== "needs_review") return false;
  if (health.proof.cycle?.next === "improve") return false;
  return (health.proof.review ?? 0) > 0 || health.proof.findings.some((item) => item.severity === "review");
}

export function reviewFixAllowed(
  health: Health,
  ready: ReadyMeter = health.ready,
  prompt?: string,
): boolean {
  if (!reviewProofAllowed(health, ready)) return false;
  if (health.build.owned === false) return false;
  if (health.build.state !== "succeeded") return false;
  if (health.build.needsStack) return false;
  return Boolean(prompt?.trim());
}

export function assertReviewProofAllowed(health: Health, ready: ReadyMeter = health.ready): void {
  if (!reviewProofAllowed(health, ready)) {
    throw new ProofReviewLockedError();
  }
}

export function assertReviewFixAllowed(
  health: Health,
  ready: ReadyMeter = health.ready,
  prompt?: string,
): void {
  if (!reviewFixAllowed(health, ready, prompt)) {
    throw new ProofReviewLockedError(
      "Fix from Review needs a prompt, Ready, and a succeeded Build. It does not edit requirement.md.",
    );
  }
}

export function parseProofAccepted(raw: unknown, specHashValue: string): ProofAccepted | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const body = raw as Record<string, unknown>;
  if (typeof body.specHash !== "string" || body.specHash !== specHashValue) return undefined;
  if (!Array.isArray(body.ids) || !body.ids.every((id) => typeof id === "string" && id.trim())) return undefined;
  if (typeof body.at !== "string" || !body.at.trim()) return undefined;
  return { specHash: body.specHash, ids: body.ids, at: body.at };
}

export function acceptedReviewIds(run: ProofRun): Set<string> {
  const accepted = run.accepted;
  if (!accepted || accepted.specHash !== run.specHash) return new Set();
  return new Set(accepted.ids);
}

export function effectiveProofCases(run: ProofRun): ProofCaseResult[] {
  const accepted = acceptedReviewIds(run);
  if (accepted.size === 0) return run.cases;
  return run.cases.map((item) => {
    if (item.verdict !== "review" || !accepted.has(item.id)) return item;
    return {
      ...item,
      verdict: "pass",
      message: `${item.message} Owner accepted.`,
    };
  });
}

export function explainProofReview(spec: SpecAst, run: ProofRun): ProofReviewCase[] {
  const accepted = acceptedReviewIds(run);
  const byId = new Map(spec.useCases.map((item) => [item.id, item]));
  return run.cases
    .filter((item) => item.verdict === "review" && !accepted.has(item.id))
    .map((item) => explainReviewCase(item, byId.get(item.id)));
}

function explainReviewCase(item: ProofCaseResult, useCase: UseCase | undefined): ProofReviewCase {
  const title = useCase?.title ?? "";
  const outcome = useCase?.outcome ?? "";
  const control = item.control ?? controlFromSteps(useCase?.steps ?? []);
  const fileMiss = fileNotOnPage({
    outcome,
    url: item.url,
    downloadUrl: item.downloadUrl,
  });
  const noul = typeof item.noul === "number" ? ` at ${item.noul.toFixed(2)}` : "";
  const named = title ? `, "${title},"` : "";
  const click =
    control && item.clicked !== false
      ? `Prove clicks ${control} and then reads the page text`
      : "Prove reads the page text";
  const where = item.downloadUrl || item.url;
  const whereBit = where ? ` (${where})` : "";
  const why = fileMiss
    ? " The outcome is about a downloaded file. Those file contents never appear on the page Jev sees. The app can be doing the right thing and this case still stays in review."
    : " Jev scored between 0.15 and 0.75, so it is not sure the visible page matches the Outcome.";
  const explanation = `${item.id}${named}${noul}. The outcome says ${outcome || "the expected result"}. ${click}${whereBit}.${why}`;
  return {
    id: item.id,
    title,
    outcome,
    explanation,
    ...(typeof item.noul === "number" ? { noul: item.noul } : {}),
    ...(fileMiss
      ? {
          suggestion: {
            action: "accept",
            label: "Accept and pass. The harness cannot read the downloaded file.",
            prompt: `After ${control ?? "the action"}, show an on-page confirmation that matches this Outcome so Prove can score the page: ${outcome} Do not edit requirement.md.`,
          },
        }
      : {}),
  };
}

export function fileNotOnPage(input: { outcome: string; url?: string; downloadUrl?: string }): boolean {
  if (input.downloadUrl) return true;
  if (downloadPath(input.url)) return true;
  return /\bdownload(?:ed)?\b|\bzip\b|\.csv\b|\.pdf\b|\bexported file\b|\bfile names\b/i.test(
    input.outcome,
  );
}

function downloadPath(url?: string): boolean {
  if (!url) return false;
  return /\/exports?\/|\/downloads?\/|\.zip(?:\?|$)/i.test(url);
}

function controlFromSteps(steps: string[]): string | undefined {
  for (const step of steps) {
    const match = step.match(/^Choose\s+(.+)$/i);
    if (match?.[1]) return match[1].replace(/\s+and enter\b[\s\S]*$/i, "").trim();
  }
  return undefined;
}
