import { readFileSync } from "node:fs";
import { mkdir, readFile, writeFile, readdir, access, appendFile, rm } from "node:fs/promises";
import path from "node:path";
import { adapterDisplayName, adapterLaunchesAgent } from "./adapter.js";
import { compileMarkdown, healthToStatusMarkdown, isRequirementId } from "./compile.js";
import {
  assertImplementAllowed,
  ImplementDisabledError,
  fixFromProofPrompt,
  implementPrompt,
  improvePrompt,
  IMPLEMENT_STOPPED,
  launchAdapter,
  requestImplementStop,
  type LaunchAdapterResult,
} from "./implement.js";
import { assertFixFromProofAllowed, emitFixFromProofBrief, FixFromProofLockedError } from "./fix-from-proof.js";
import {
  assertReviewFixAllowed,
  assertReviewProofAllowed,
  parseProofAccepted,
  ProofReviewLockedError,
} from "./proof-review.js";
import {
  assertImproveAllowed,
  emitImproveBrief,
  emitQuestionTurnBrief,
  improveAllowed,
  improveFindings,
} from "./improve.js";
import { clearImproveLog, readImproveLog, recordImprovePending } from "./improve-log.js";
import {
  constraintFromAnswers,
  nextImproveMove,
  pendingConstraint,
  readImproveConstraint,
  skippedConstraint,
  writeImproveConstraint,
  IMPROVE_CONSTRAINT_FILE,
} from "./improve-move.js";
import { beginImproveReview, ImproveReviewPendingError, readImproveSnapshot, rejectImproveReview } from "./improve-review.js";
import { emitImplementBrief } from "./implement-brief.js";
import {
  appendPlanDecisions,
  emitImplementPlanBrief,
  IMPLEMENT_PLAN_BRIEF_FILE,
  IMPLEMENT_PLAN_FILE,
  IMPLEMENT_PLAN_STATE_FILE,
  IMPLEMENT_PLANS_DIR,
  implementPlanPrompt,
  MANUAL_STUB_PLAN,
  PLANNER_STOPPED_WITHOUT_PLAN,
  readImplementPlanMarkdown,
  readImplementPlanState,
  snapshotAcceptedPlan,
  writeImplementPlanState,
} from "./implement-plan.js";
import { loadSystemMap } from "./system-map.js";
import { hasJevAccess, JevRequestError, JevUnavailableError, resolveJevClient, type JevClient } from "./jev.js";
import { emitJevPack } from "./jev-pack.js";
import { loadStandards } from "./standards.js";
import { parsePersonasYaml, type PersonasResult } from "./personas.js";
import {
  answersEvidence,
  detectProofCycle,
  parseProofCycle,
  productChangedBetweenProves,
  snapshotProofCases,
} from "./proof-cycle.js";
import { emitProofReport } from "./proof-report.js";
import { emitQaPlan, emitQaPlanYaml } from "./qa-plan.js";
import {
  assertProveAllowed,
  evaluateProof,
  persistProofRun,
  provePlan,
  ProveLockedError,
  type ProofDriver,
} from "./proof.js";
import {
  applyReadyToHealth,
  attachReady,
  evaluateBuild,
  followImplementPid,
  IMPLEMENT_INTERRUPTED,
  implementProcessGone,
  IgnoreBuildLockedError,
  isFollowedImplement,
  specHash,
  unfollowImplementPid,
} from "./ready.js";
import { ignoreBuildAllowed, packListMeters } from "./stages.js";
import { parseRuntimeYaml, type RuntimeResult } from "./runtime.js";
import {
  inspectProductRepo,
  needsStackChoice,
  readReq0Config,
  resolveStackId,
  StackRequiredError,
  UnknownStackError,
  writeAmplifyEnvExampleIfMissing,
  writeReq0Config,
} from "./stack.js";
import { loadStarterRequirement, PERSONAS_STUB, RUNTIME_STUB } from "./template.js";
import {
  authorPrompt,
  authorQualityTarget,
  AuthorLockedError,
  AUTHOR_AGENT_LOG,
  AUTHOR_BRIEF_FILE,
  AUTHOR_RUN_FILE,
  AUTHOR_STOPPED,
  emitAuthorBrief,
  isAuthorActive,
  listContextFiles,
  listProductLayout,
  nextAuthorStep,
  productBriefBits,
  readAuthorRun,
  seedAuthorMarkdown,
  summarizeRequirementMarkdown,
  writeAuthorArtifact,
  writeAuthorRun,
  type AuthorRun,
  type AuthorStep,
} from "./author.js";
import type { AdapterId, BuildRun, CompileResult, Health, JevRun, PackListItem, ProgressFn, ProofRun, SpecAst } from "./types.js";
import {
  AGENT_QUESTIONS_WAITING,
  AgentAnswersError,
  applyAnswers,
  clearAgentQuestions,
  isOpenQuestions,
  readAgentQuestions,
  roundWasSkipped,
  withOwnerAnswers,
  writeAgentQuestions,
} from "./agent-questions.js";

export const REQUIREMENT_FILE = "requirement.md";
export const PERSONAS_FILE = path.join("fixtures", "personas.yaml");
export const RUNTIME_FILE = path.join("fixtures", "runtime.yaml");

export type PackPaths = {
  id: string;
  root: string;
  requirement: string;
  personas: string;
  derived: string;
  spec: string;
  health: string;
  status: string;
  jevPack: string;
  jevRun: string;
  implementBrief: string;
  fixFromProofBrief: string;
  improveBrief: string;
  improveSnapshot: string;
  improveConstraint: string;
  improveLog: string;
  buildRun: string;
  runtime: string;
  qaPlan: string;
  proofRun: string;
  proofReport: string;
  proveLog: string;
  agentQuestions: string;
  context: string;
  authorBrief: string;
  authorRun: string;
  implementPlan: string;
  implementPlanState: string;
  implementPlanBrief: string;
  implementPlans: string;
};

export function packPaths(root: string): PackPaths {
  const id = path.basename(root);
  const derived = path.join(root, "derived");
  return {
    id,
    root,
    requirement: path.join(root, REQUIREMENT_FILE),
    personas: path.join(root, PERSONAS_FILE),
    derived,
    spec: path.join(derived, "spec.json"),
    health: path.join(derived, "health.json"),
    status: path.join(derived, "status.md"),
    jevPack: path.join(derived, "jev-pack.json"),
    jevRun: path.join(derived, "jev-run.json"),
    implementBrief: path.join(derived, "implement-brief.md"),
    fixFromProofBrief: path.join(derived, "fix-from-proof-brief.md"),
    improveBrief: path.join(derived, "improve-brief.md"),
    improveSnapshot: path.join(derived, "improve-snapshot.json"),
    improveConstraint: path.join(derived, IMPROVE_CONSTRAINT_FILE),
    improveLog: path.join(derived, "improve-log.json"),
    buildRun: path.join(derived, "build-run.json"),
    runtime: path.join(root, RUNTIME_FILE),
    qaPlan: path.join(derived, "qa-plan.yaml"),
    proofRun: path.join(derived, "proof-run.json"),
    proofReport: path.join(derived, "proof-report.md"),
    proveLog: path.join(derived, "prove-run.log"),
    agentQuestions: path.join(derived, "agent-questions.json"),
    context: path.join(root, "context"),
    authorBrief: path.join(derived, AUTHOR_BRIEF_FILE),
    authorRun: path.join(derived, AUTHOR_RUN_FILE),
    implementPlan: path.join(derived, IMPLEMENT_PLAN_FILE),
    implementPlanState: path.join(derived, IMPLEMENT_PLAN_STATE_FILE),
    implementPlanBrief: path.join(derived, IMPLEMENT_PLAN_BRIEF_FILE),
    implementPlans: path.join(derived, IMPLEMENT_PLANS_DIR),
  };
}

export async function withRememberedAnswers(paths: PackPaths, prompt: string): Promise<string> {
  const round = await readAgentQuestions(paths);
  if (!round || round.status !== "answered") return prompt;
  if (round.channel !== "implement" && round.channel !== "plan") return prompt;
  return withOwnerAnswers(prompt, round);
}

export async function isPackDir(dir: string): Promise<boolean> {
  try {
    await access(path.join(dir, REQUIREMENT_FILE));
    return true;
  } catch {
    return false;
  }
}

export async function resolveCockpitPack(cwd: string): Promise<PackPaths | null> {
  const abs = path.resolve(cwd);
  if (await isPackDir(abs)) return packPaths(abs);

  const id = path.basename(abs);
  const parent = path.basename(path.dirname(abs));
  if (isRequirementId(id) && parent === "requirements") {
    return packPaths(abs);
  }
  return null;
}

export async function resolvePack(cwd: string): Promise<PackPaths | null> {
  const fromDir = await resolveCockpitPack(cwd);
  if (fromDir) return fromDir;

  const named = path.join(path.resolve(cwd), "docs", "requirements");
  const packs = await listPacks(named);
  if (packs.length === 1) return packs[0] ?? null;
  return null;
}

export async function summarizePacks(packs: PackPaths[]): Promise<PackListItem[]> {
  const items: PackListItem[] = [];
  for (const pack of packs) {
    items.push(await summarizePack(pack));
  }
  return items;
}

async function summarizePack(paths: PackPaths): Promise<PackListItem> {
  const markdown = await readMarkdown(paths);
  const title = titleFromMarkdown(markdown) || paths.id.replaceAll("-", " ");
  const health = (await readStoredHealth(paths)) ?? (await compilePack(paths)).health;
  return {
    id: paths.id,
    title,
    meters: packListMeters(health, true),
  };
}

function titleFromMarkdown(markdown: string): string {
  const match = markdown.match(/^#\s+(.+)$/m);
  return match?.[1]?.trim() ?? "";
}

async function readStoredHealth(paths: PackPaths): Promise<Health | null> {
  try {
    const raw = JSON.parse(await readFile(paths.health, "utf8")) as Partial<Health>;
    if (raw && typeof raw === "object" && raw.spec && raw.ready && raw.build && raw.proof) {
      return raw as Health;
    }
  } catch {
    /* compile on demand */
  }
  return null;
}

export async function listPacks(requirementsDir: string): Promise<PackPaths[]> {
  try {
    const entries = await readdir(requirementsDir, { withFileTypes: true });
    const packs: PackPaths[] = [];
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const root = path.join(requirementsDir, entry.name);
      if (await isPackDir(root)) packs.push(packPaths(root));
    }
    return packs.sort((a, b) => a.id.localeCompare(b.id));
  } catch {
    return [];
  }
}

export async function findRequirementsDir(cwd: string): Promise<string | null> {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, "docs", "requirements");
    try {
      await access(candidate);
      return candidate;
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return null;
}

export async function readMarkdown(paths: PackPaths): Promise<string> {
  try {
    return await readFile(paths.requirement, "utf8");
  } catch {
    return "";
  }
}

export async function loadPersonas(paths: PackPaths): Promise<PersonasResult> {
  try {
    const text = await readFile(paths.personas, "utf8");
    return parsePersonasYaml(text);
  } catch {
    return {
      personas: new Map(),
      findings: [],
      missingFile: true,
    };
  }
}

export async function compilePack(paths: PackPaths): Promise<CompileResult> {
  const markdown = await readMarkdown(paths);
  let result = compileMarkdown(paths.id, markdown);
  const personas = await loadPersonas(paths);
  const repo = await inspectProductRepo(paths.root);
  const config = repo.root ? await readReq0Config(repo.root) : null;
  const standards = await loadStandards(repo.root, config);
  const system = await loadSystemMap(repo.root, config);
  const contextFiles = await listContextFiles(paths);
  if (result.spec) {
    result = {
      ...result,
      jevPack: emitJevPack(result.spec, { markdown, contextFiles, standards }),
    };
  }
  if (repo.root && repo.recorded) {
    await writeAmplifyEnvExampleIfMissing(repo.root, repo.stack);
  }
  if (result.spec) {
    result = {
      ...result,
      implementBrief: emitImplementBrief({
        spec: result.spec,
        repo,
        adapter: repo.adapter,
        personas,
        standards,
        system,
      }),
    };
  }
  const jevRun = result.spec ? await readJevRun(paths, result.spec) : null;
  result = attachReady(result, {
    personas,
    jevRun,
    hasApiKey: hasJevAccess(),
  });
  const improved = (await readImproveLog(paths)).accepted;
  if (improved.length) {
    result.health.ready = { ...result.health.ready, alreadyImproved: improved };
  }
  const buildRun = await readBuildRun(paths);
  if (
    buildRun?.state === "running" &&
    !buildRun.waitingOnQuestions &&
    !isFollowedImplement(buildRun.pid) &&
    implementProcessGone(buildRun.pid)
  ) {
    await writeBuildRun(paths, {
      specHash: buildRun.specHash,
      state: "failed",
      adapter: buildRun.adapter,
      at: new Date().toISOString(),
      message: IMPLEMENT_INTERRUPTED,
      ...(buildRun.fromProof ? { fromProof: true } : {}),
      ...(buildRun.phase ? { phase: buildRun.phase } : {}),
    });
  }
  const latestBuildRun = await readBuildRun(paths);
  const build = evaluateBuild(result.spec, latestBuildRun);
  result.health.build = repo.implement
    ? {
        ...build,
        needsStack: needsStackChoice(repo),
        adapter: build.adapter,
      }
    : {
        state: "not_yet",
        owned: false,
        message: "Implement is off in req0.json. Build this repo another way. Prove uses fixtures/runtime.yaml.",
      };
  const runtime = await loadRuntime(paths);
  if (result.spec) {
    result.qaPlan = emitQaPlan(result.spec);
  }
  const proofRun = result.spec ? await readProofRun(paths) : null;
  const succeededAt =
    repo.implement && result.health.build.state === "succeeded" ? buildRun?.at : undefined;
  result.health.proof = evaluateProof({
    spec: result.spec,
    runtime: runtime.ok,
    run: proofRun,
    buildAt: succeededAt,
  });
  if (!runtime.ok && !runtime.missing) {
    result.health.proof.message = runtime.findings[0]?.message;
  }
  result.health = applyReadyToHealth(result.health, result.health.ready);
  await persistDerived(paths, result);
  return result;
}

export async function checkPack(paths: PackPaths, client?: JevClient): Promise<CompileResult> {
  const compiled = await compilePack(paths);
  if (!compiled.spec || !compiled.jevPack) return compiled;

  const resolved = client ?? resolveJevClient();
  try {
    const answers = await resolved.judge(compiled.jevPack);
    const run: JevRun = {
      specHash: specHash(compiled.spec),
      checkedAt: new Date().toISOString(),
      answers,
    };
    await mkdir(paths.derived, { recursive: true });
    await writeFile(paths.jevRun, `${JSON.stringify(run, null, 2)}\n`, "utf8");
    await clearImproveLog(paths);
    return compilePack(paths);
  } catch (err) {
    if (err instanceof JevUnavailableError) {
      return attachReady(compiled, {
        personas: await loadPersonas(paths),
        jevRun: null,
        hasApiKey: false,
      });
    }
    if (err instanceof JevRequestError) throw err;
    throw new JevRequestError(err instanceof Error ? err.message : "Jev request failed.");
  }
}

export function isPackWatchInput(filename: string): boolean {
  const relative = filename.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!relative || relative.split("/").includes("derived")) return false;
  const base = path.posix.basename(relative);
  if (relative.split("/").includes("context")) {
    return /\.(png|jpe?g|webp)$/i.test(base);
  }
  return base === REQUIREMENT_FILE || base === path.posix.basename(PERSONAS_FILE) || base === path.posix.basename(RUNTIME_FILE);
}

export function shouldRefreshForWatch(watchPath: string, filename?: string | Buffer | null): boolean {
  const relative = typeof filename === "string" ? filename : Buffer.isBuffer(filename) ? filename.toString("utf8") : "";
  if (relative.trim()) return isPackWatchInput(relative);
  return isPackWatchInput(path.basename(watchPath));
}

export async function persistDerived(paths: PackPaths, result: CompileResult): Promise<void> {
  await mkdir(paths.derived, { recursive: true });
  if (result.spec) {
    await writeIfChanged(paths.spec, `${JSON.stringify(result.spec, null, 2)}\n`);
  }
  if (result.jevPack) {
    await writeIfChanged(paths.jevPack, `${JSON.stringify(result.jevPack, null, 2)}\n`);
  }
  if (result.implementBrief) {
    await writeIfChanged(paths.implementBrief, result.implementBrief);
  }
  if (result.qaPlan) {
    await writeIfChanged(paths.qaPlan, emitQaPlanYaml(result.qaPlan));
  }
  await writeIfChanged(paths.health, `${JSON.stringify(result.health, null, 2)}\n`);
  await writeIfChanged(paths.status, healthToStatusMarkdown(result.health));
}

async function writeIfChanged(file: string, contents: string): Promise<void> {
  try {
    if ((await readFile(file, "utf8")) === contents) return;
  } catch {
    // missing
  }
  await writeFile(file, contents, "utf8");
}

async function readJevRun(paths: PackPaths, spec: SpecAst): Promise<JevRun | null> {
  try {
    const raw = JSON.parse(await readFile(paths.jevRun, "utf8")) as JevRun;
    if (raw.specHash !== specHash(spec)) return null;
    if (!Array.isArray(raw.answers)) return null;
    return raw;
  } catch {
    return null;
  }
}

export async function createPack(root: string): Promise<PackPaths> {
  const paths = packPaths(root);
  await mkdir(path.join(root, "fixtures"), { recursive: true });
  await mkdir(path.join(root, "context"), { recursive: true });
  await mkdir(paths.derived, { recursive: true });
  try {
    await access(paths.requirement);
  } catch {
    await writeFile(paths.requirement, await loadStarterRequirement(), "utf8");
  }
  try {
    await access(paths.personas);
  } catch {
    await writeFile(paths.personas, PERSONAS_STUB, "utf8");
  }
  await writeRuntimeStubIfMissing(paths);
  await compilePack(paths);
  return paths;
}

export async function deletePack(paths: PackPaths): Promise<void> {
  if (!(await isPackDir(paths.root))) {
    throw new Error(`Not a requirement pack: ${paths.id}`);
  }
  await rm(paths.root, { recursive: true, force: true });
}

export async function writeRuntimeStubIfMissing(paths: PackPaths): Promise<boolean> {
  try {
    await access(paths.runtime);
    return false;
  } catch {
    await mkdir(path.dirname(paths.runtime), { recursive: true });
    await writeFile(paths.runtime, RUNTIME_STUB, "utf8");
    return true;
  }
}

async function readBuildRun(paths: PackPaths): Promise<BuildRun | null> {
  try {
    const raw = JSON.parse(await readFile(paths.buildRun, "utf8")) as BuildRun;
    if (typeof raw.specHash !== "string" || !raw.state) return null;
    return raw;
  } catch {
    return null;
  }
}

type ImplementLaunchOptions = {
  adapter?: AdapterId;
  stack?: string;
  fromProof?: boolean;
  onLogLine?: (line: string) => void;
  extraPrompt?: string;
  resume?: boolean;
  /** Resume the coding agent after implement-channel questions. */
  code?: boolean;
};

export async function implementPack(
  paths: PackPaths,
  options: ImplementLaunchOptions = {},
): Promise<{ result: CompileResult; message: string; launch?: LaunchAdapterResult }> {
  const compiled = await compilePack(paths);
  if (!options.resume && isOpenQuestions(await readAgentQuestions(paths))) {
    throw new AgentAnswersError("Answer the agent's questions, or Stop, before starting a new Implement.");
  }
  assertImplementAllowed(compiled);
  const fromProof = options.fromProof === true;
  if (fromProof && !options.resume) {
    if (compiled.health.proof.state === "needs_review") {
      assertReviewFixAllowed(compiled.health, compiled.health.ready, options.extraPrompt);
    } else {
      assertFixFromProofAllowed(compiled.health, compiled.health.ready);
    }
    if (!compiled.spec) throw new FixFromProofLockedError();
  }
  const repo = await inspectProductRepo(paths.root);
  if (!repo.implement) throw new ImplementDisabledError();
  await writeRuntimeStubIfMissing(paths);
  const adapter = options.adapter ?? (repo.adapterRecorded ? repo.adapter : "cursor");
  const requested = options.stack !== undefined ? resolveStackId(options.stack) : null;
  if (options.stack !== undefined && !requested) throw new UnknownStackError(options.stack);
  const stack = requested ?? (repo.recorded ? repo.stack : null);
  if (!stack && needsStackChoice(repo)) throw new StackRequiredError();
  if (repo.root) {
    await writeReq0Config(repo.root, stack ? { adapter, stack } : { adapter });
    if (stack) await writeAmplifyEnvExampleIfMissing(repo.root, stack);
  }
  const previous = await readBuildRun(paths);
  const proof = fromProof || previous?.fromProof === true;
  if (options.code || (options.resume && previous?.phase === "code")) {
    return launchCodePhase(paths, {
      compiled,
      adapter,
      stackId: stack?.id ?? repo.stack.id,
      fromProof: proof,
      extraPrompt: options.extraPrompt,
      onLogLine: options.onLogLine,
    });
  }
  return launchPlanPhase(paths, {
    compiled,
    adapter,
    stackId: stack?.id ?? repo.stack.id,
    fromProof: proof,
    extraPrompt: options.extraPrompt,
    onLogLine: options.onLogLine,
    resume: options.resume === true,
  });
}

async function writePlanBrief(paths: PackPaths, compiled: CompileResult, fromProof: boolean): Promise<void> {
  if (!compiled.spec) return;
  const repo = await inspectProductRepo(paths.root);
  const config = repo.root ? await readReq0Config(repo.root) : null;
  const brief = emitImplementPlanBrief({
    spec: compiled.spec,
    system: await loadSystemMap(repo.root, config),
    standards: await loadStandards(repo.root, config),
    fromProof,
  });
  await mkdir(paths.derived, { recursive: true });
  await writeFile(paths.implementPlanBrief, brief, "utf8");
}

async function launchPlanPhase(
  paths: PackPaths,
  input: {
    compiled: CompileResult;
    adapter: AdapterId;
    stackId: string;
    fromProof: boolean;
    extraPrompt?: string;
    onLogLine?: (line: string) => void;
    resume: boolean;
  },
): Promise<{ result: CompileResult; message: string; launch?: LaunchAdapterResult }> {
  const { compiled, adapter } = input;
  const repo = await inspectProductRepo(paths.root);
  await writePlanBrief(paths, compiled, input.fromProof);
  const specHashValue = compiled.spec ? specHash(compiled.spec) : "";
  const at = new Date().toISOString();
  await writeImplementPlanState(paths, {
    version: 1,
    specHash: specHashValue,
    status: "running",
    at,
  });
  let prompt = implementPlanPrompt(paths.implementPlanBrief);
  if (input.resume) prompt = await withRememberedAnswers(paths, prompt);
  if (input.extraPrompt) prompt = `${prompt}\n\n${input.extraPrompt}`;
  const launch = await launchAdapter(adapter, repo.root, paths.implementPlanBrief, {
    onLogLine: input.onLogLine,
    prompt,
  });
  const following = launch.ok && adapterLaunchesAgent(adapter) && Boolean(launch.finished);
  if (following) followImplementPid(launch.child?.pid);
  await writeBuildRun(paths, {
    specHash: specHashValue,
    state: !launch.ok ? "failed" : following ? "running" : "running",
    adapter,
    at,
    message: launch.message,
    phase: "plan",
    ...(following && launch.child?.pid ? { pid: launch.child.pid } : {}),
    ...(input.fromProof ? { fromProof: true } : {}),
  });
  if (!launch.ok) {
    await writeImplementPlanState(paths, {
      version: 1,
      specHash: specHashValue,
      status: "failed",
      at,
    });
    return { result: await compilePack(paths), message: launch.message, launch };
  }
  if (following) {
    return { result: await compilePack(paths), message: launch.message, launch };
  }
  return settlePlanner(paths, adapter, { fromProof: input.fromProof, onLogLine: input.onLogLine, stackId: input.stackId });
}

async function settlePlanner(
  paths: PackPaths,
  adapter: AdapterId,
  input: { fromProof: boolean; onLogLine?: (line: string) => void; stackId: string },
): Promise<{ result: CompileResult; message: string; launch?: LaunchAdapterResult }> {
  const compiled = await compilePack(paths);
  const specHashValue = compiled.spec ? specHash(compiled.spec) : "";
  const at = new Date().toISOString();
  if (isOpenQuestions(await readAgentQuestions(paths))) {
    await writeImplementPlanState(paths, {
      version: 1,
      specHash: specHashValue,
      status: "waiting_questions",
      at,
    });
    await writeBuildRun(paths, {
      specHash: specHashValue,
      state: "running",
      adapter,
      at,
      message: AGENT_QUESTIONS_WAITING,
      waitingOnQuestions: true,
      phase: "plan",
      ...(input.fromProof ? { fromProof: true } : {}),
    });
    return { result: await compilePack(paths), message: AGENT_QUESTIONS_WAITING };
  }
  let markdown = await readImplementPlanMarkdown(paths);
  if (!markdown.trim()) {
    if (!adapterLaunchesAgent(adapter)) {
      await mkdir(paths.derived, { recursive: true });
      await writeFile(paths.implementPlan, MANUAL_STUB_PLAN, "utf8");
      markdown = MANUAL_STUB_PLAN;
    }
  }
  if (!markdown.trim()) {
    await writeImplementPlanState(paths, { version: 1, specHash: specHashValue, status: "failed", at });
    await writeBuildRun(paths, {
      specHash: specHashValue,
      state: "failed",
      adapter,
      at,
      message: PLANNER_STOPPED_WITHOUT_PLAN,
      phase: "plan",
      ...(input.fromProof ? { fromProof: true } : {}),
    });
    return { result: await compilePack(paths), message: PLANNER_STOPPED_WITHOUT_PLAN };
  }
  const snapshot = await snapshotAcceptedPlan(paths);
  await writeImplementPlanState(paths, {
    version: 1,
    specHash: specHashValue,
    status: "accepted",
    at,
    snapshot,
  });
  return launchCodePhase(paths, {
    compiled,
    adapter,
    stackId: input.stackId,
    fromProof: input.fromProof,
    onLogLine: input.onLogLine,
  });
}

async function launchCodePhase(
  paths: PackPaths,
  input: {
    compiled: CompileResult;
    adapter: AdapterId;
    stackId: string;
    fromProof: boolean;
    extraPrompt?: string;
    onLogLine?: (line: string) => void;
  },
): Promise<{ result: CompileResult; message: string; launch?: LaunchAdapterResult }> {
  const { compiled, adapter } = input;
  const repo = await inspectProductRepo(paths.root);
  let briefPath = paths.implementBrief;
  let prompt = implementPrompt(paths.implementBrief, input.stackId);
  if (input.fromProof && compiled.spec) {
    const brief = emitFixFromProofBrief({
      spec: compiled.spec,
      proof: compiled.health.proof,
      reportPath: "derived/proof-report.md",
      implementBriefPath: "derived/implement-brief.md",
      ...(input.extraPrompt ? { ownerPrompt: input.extraPrompt } : {}),
    });
    await mkdir(paths.derived, { recursive: true });
    await writeFile(paths.fixFromProofBrief, brief, "utf8");
    briefPath = paths.fixFromProofBrief;
    prompt = fixFromProofPrompt(paths.fixFromProofBrief, paths.proofReport, paths.implementBrief);
  }
  prompt = await withRememberedAnswers(paths, prompt);
  if (input.extraPrompt) prompt = `${prompt}\n\n${input.extraPrompt}`;
  const launch = await launchAdapter(adapter, repo.root, briefPath, {
    onLogLine: input.onLogLine,
    prompt,
  });
  const following = launch.ok && adapterLaunchesAgent(adapter) && Boolean(launch.finished);
  if (following) followImplementPid(launch.child?.pid);
  const specHashValue = compiled.spec ? specHash(compiled.spec) : "";
  await writeBuildRun(paths, {
    specHash: specHashValue,
    state: !launch.ok ? "failed" : following ? "running" : "succeeded",
    adapter,
    at: new Date().toISOString(),
    message: launch.message,
    phase: "code",
    ...(following && launch.child?.pid ? { pid: launch.child.pid } : {}),
    ...(input.fromProof ? { fromProof: true } : {}),
  });
  return { result: await compilePack(paths), message: launch.message, launch };
}

export async function finishImplement(
  paths: PackPaths,
  launch: LaunchAdapterResult,
  adapter: AdapterId,
): Promise<{ result: CompileResult; message: string; launch?: LaunchAdapterResult }> {
  const done = launch.finished ? await launch.finished : { code: launch.ok ? 0 : 1 };
  unfollowImplementPid(launch.child?.pid);
  const compiled = await compilePack(paths);
  const previous = await readBuildRun(paths);
  const stopped = launch.stop?.reason;
  const waiting = !stopped && isOpenQuestions(await readAgentQuestions(paths));
  const fromProof = previous?.fromProof === true;
  const phase = previous?.phase ?? "code";
  if (waiting) {
    if (phase === "plan") {
      await writeImplementPlanState(paths, {
        version: 1,
        specHash: compiled.spec ? specHash(compiled.spec) : previous?.specHash ?? "",
        status: "waiting_questions",
        at: new Date().toISOString(),
      });
    }
    await writeBuildRun(paths, {
      specHash: compiled.spec ? specHash(compiled.spec) : previous?.specHash ?? "",
      state: "running",
      adapter,
      at: new Date().toISOString(),
      message: AGENT_QUESTIONS_WAITING,
      waitingOnQuestions: true,
      phase,
      ...(fromProof ? { fromProof: true } : {}),
    });
    return { result: await compilePack(paths), message: AGENT_QUESTIONS_WAITING };
  }
  if (phase === "plan") {
    const ok = !stopped && launch.ok && done.code === 0;
    if (!ok) {
      const name = adapterDisplayName(adapter);
      const message = stopped
        ? stopped
        : `${name} agent exited (${done.code ?? "unknown"}). ${tailImplementLog(paths)}`.trim();
      await writeImplementPlanState(paths, {
        version: 1,
        specHash: compiled.spec ? specHash(compiled.spec) : previous?.specHash ?? "",
        status: "failed",
        at: new Date().toISOString(),
      });
      await writeBuildRun(paths, {
        specHash: compiled.spec ? specHash(compiled.spec) : "",
        state: "failed",
        adapter,
        at: new Date().toISOString(),
        message,
        phase: "plan",
        ...(fromProof ? { fromProof: true } : {}),
      });
      return { result: await compilePack(paths), message };
    }
    const repo = await inspectProductRepo(paths.root);
    return settlePlanner(paths, adapter, {
      fromProof,
      stackId: repo.stack.id,
    });
  }
  const ok = !stopped && launch.ok && done.code === 0;
  const name = adapterDisplayName(adapter);
  const message = stopped
    ? stopped
    : ok
      ? `${name} agent finished. Build Succeeded is not proof the app boots.`
      : `${name} agent exited (${done.code ?? "unknown"}). ${tailImplementLog(paths)}`.trim();
  await writeBuildRun(paths, {
    specHash: compiled.spec ? specHash(compiled.spec) : "",
    state: ok ? "succeeded" : "failed",
    adapter,
    at: new Date().toISOString(),
    message,
    phase: "code",
    ...(fromProof ? { fromProof: true } : {}),
  });
  return { result: await compilePack(paths), message };
}

export class StopImplementLockedError extends Error {
  readonly code = "stop_implement_gate";

  constructor(message = "Stop is only while Implement is running.") {
    super(message);
    this.name = "StopImplementLockedError";
  }
}

export async function stopImplement(
  paths: PackPaths,
  launch: LaunchAdapterResult | null,
  reason = IMPLEMENT_STOPPED,
): Promise<{ result: CompileResult; message: string }> {
  const waiting = isOpenQuestions(await readAgentQuestions(paths));
  if (!waiting && !launch?.child && !launch?.finished) {
    throw new StopImplementLockedError();
  }
  if (launch?.child || launch?.finished) {
    const stop = launch.stop ?? (launch.stop = {});
    requestImplementStop(launch.child, stop, reason);
  }
  await clearAgentQuestions(paths);
  const compiled = await compilePack(paths);
  const previous = await readBuildRun(paths);
  const plan = await readImplementPlanState(paths);
  if (plan && plan.status !== "accepted") {
    await writeImplementPlanState(paths, {
      ...plan,
      status: "failed",
      at: new Date().toISOString(),
    });
  }
  await writeBuildRun(paths, {
    specHash: compiled.spec ? specHash(compiled.spec) : "",
    state: "failed",
    adapter: previous?.adapter ?? "cursor",
    at: new Date().toISOString(),
    message: reason,
    phase: previous?.phase,
    ...(previous?.fromProof ? { fromProof: true } : {}),
  });
  return { result: await compilePack(paths), message: reason };
}

export async function ignoreBuild(
  paths: PackPaths,
  successful: boolean,
): Promise<{ result: CompileResult; message: string }> {
  const compiled = await compilePack(paths);
  if (!ignoreBuildAllowed(compiled.health)) {
    throw new IgnoreBuildLockedError();
  }
  const previous = await readBuildRun(paths);
  await writeBuildRun(paths, {
    specHash: compiled.spec ? specHash(compiled.spec) : previous?.specHash ?? "",
    state: successful ? "succeeded" : "failed",
    adapter: previous?.adapter ?? "cursor",
    at: new Date().toISOString(),
    message: successful
      ? "Owner marked Build successful after Ignore."
      : previous?.message ?? "Owner ignored this failed Build.",
    ignored: true,
  });
  const result = await compilePack(paths);
  return {
    result,
    message: successful
      ? "Build marked successful. Prove is unlocked."
      : "Build stays failed. Prove is unlocked.",
  };
}

export async function acceptProofReview(
  paths: PackPaths,
): Promise<{ result: CompileResult; message: string }> {
  const compiled = await compilePack(paths);
  assertReviewProofAllowed(compiled.health, compiled.health.ready);
  const run = await readProofRun(paths);
  if (!run || !compiled.spec) throw new ProofReviewLockedError();
  const ids = run.cases.filter((item) => item.verdict === "review").map((item) => item.id);
  if (ids.length === 0) throw new ProofReviewLockedError();
  await persistProofRun(paths, {
    ...run,
    accepted: {
      specHash: run.specHash,
      ids: [...new Set([...(run.accepted?.ids ?? []), ...ids])],
      at: new Date().toISOString(),
    },
  });
  const result = await compilePack(paths);
  const count = ids.length;
  return {
    result,
    message:
      count === 1
        ? `Accepted ${ids[0]}. Proof is ${result.health.proof.state}.`
        : `Accepted ${count} review cases. Proof is ${result.health.proof.state}.`,
  };
}

async function writeBuildRun(paths: PackPaths, run: BuildRun): Promise<void> {
  await mkdir(paths.derived, { recursive: true });
  await writeFile(paths.buildRun, `${JSON.stringify(run, null, 2)}\n`, "utf8");
}

function tailImplementLog(paths: PackPaths): string {
  try {
    return readFileSync(path.join(paths.derived, "implement-agent.log"), "utf8")
      .trim()
      .split(/\r?\n/)
      .slice(-3)
      .join(" ")
      .slice(0, 280);
  } catch {
    return "";
  }
}

export async function writeImproveBrief(
  paths: PackPaths,
  compiled?: CompileResult | null,
): Promise<{ result: CompileResult; brief: string; move: "questions" | "patch" }> {
  if (isOpenQuestions(await readAgentQuestions(paths))) {
    throw new AgentAnswersError("Answer the agent's questions, or Stop, before starting a new Improve.");
  }
  const result = compiled ?? (await compilePack(paths));
  assertImproveAllowed(result.health.ready, result.health.proof);
  if (!result.spec) throw new AgentAnswersError("Improve needs a compiled spec.");
  const constraint = await readImproveConstraint(paths);
  const move = nextImproveMove({
    spec: result.spec,
    ready: result.health.ready,
    constraint,
    cycle: result.health.proof.cycle,
  });
  await mkdir(paths.derived, { recursive: true });
  if (move.kind === "questions") {
    await writeAgentQuestions(paths, move.round);
    await writeImproveConstraint(
      paths,
      pendingConstraint(move.controls, move.given, move.round.questions[0]?.id),
    );
    const brief = emitQuestionTurnBrief(result.spec);
    await writeFile(paths.improveBrief, brief, "utf8");
    await beginImproveReview(paths, { turn: "questions" });
    return { result, brief, move: "questions" };
  }
  const findings = improveFindings(result.health.ready);
  const repo = await inspectProductRepo(paths.root);
  const config = repo.root ? await readReq0Config(repo.root) : null;
  const brief = emitImproveBrief({
    spec: result.spec,
    ready: result.health.ready,
    move,
    standards: await loadStandards(repo.root, config),
  });
  await writeFile(paths.improveBrief, brief, "utf8");
  await beginImproveReview(paths, { turn: "patch" });
  if (findings.length) await recordImprovePending(paths, findings);
  return { result, brief, move: "patch" };
}

export async function launchImprove(
  paths: PackPaths,
  options: { adapter?: AdapterId; extraPrompt?: string } = {},
): Promise<LaunchAdapterResult> {
  const repo = await inspectProductRepo(paths.root);
  const adapter = options.adapter ?? (repo.adapterRecorded && adapterLaunchesAgent(repo.adapter) ? repo.adapter : "manual");
  const name = adapterDisplayName(adapter);
  const prompt = options.extraPrompt
    ? `${improvePrompt(paths.improveBrief)}\n\n${options.extraPrompt}`
    : improvePrompt(paths.improveBrief);
  return launchAdapter(adapter, repo.root, paths.improveBrief, {
    prompt,
    openIde: false,
    successMessage:
      adapter === "manual"
        ? "Wrote derived/improve-brief.md. Open it in any coding agent."
        : `Started a ${name} agent. The cockpit will show a diff when the spec changes.`,
  });
}

export async function writeAuthorBrief(
  paths: PackPaths,
  compiled: CompileResult,
  run: AuthorRun,
): Promise<string> {
  const repo = await inspectProductRepo(paths.root);
  const brief = emitAuthorBrief({
    id: paths.id,
    description: run.description,
    qualityTarget: run.qualityTarget,
    round: run.round,
    markdown: compiled.markdown,
    compileFindings: compiled.health.spec.findings,
    spec: compiled.spec,
    ready: compiled.spec && compiled.health.spec.state === "valid" ? compiled.health.ready : null,
    siblings: await siblingSummaries(paths),
    product: productBriefBits(repo, await listProductLayout(repo.root)),
    contextFiles: await listContextFiles(paths),
    standards: await loadStandards(repo.root, repo.root ? await readReq0Config(repo.root) : null),
  });
  await mkdir(paths.derived, { recursive: true });
  await writeFile(paths.authorBrief, brief, "utf8");
  return brief;
}

export async function launchAuthor(
  paths: PackPaths,
  options: { adapter?: AdapterId; extraPrompt?: string; onLogLine?: (line: string) => void } = {},
): Promise<LaunchAdapterResult> {
  const repo = await inspectProductRepo(paths.root);
  const adapter = options.adapter ?? (repo.adapterRecorded && adapterLaunchesAgent(repo.adapter) ? repo.adapter : "manual");
  const name = adapterDisplayName(adapter);
  const prompt = options.extraPrompt
    ? `${authorPrompt(paths.authorBrief)}\n\n${options.extraPrompt}`
    : authorPrompt(paths.authorBrief);
  return launchAdapter(adapter, repo.root, paths.authorBrief, {
    prompt,
    openIde: false,
    logFile: AUTHOR_AGENT_LOG,
    heartbeatLabel: "Authoring",
    onLogLine: options.onLogLine,
    successMessage:
      adapter === "manual"
        ? "Wrote derived/author-brief.md. Open it in any coding agent."
        : `Started a ${name} agent to draft requirement.md.`,
  });
}

export async function startAuthor(
  paths: PackPaths,
  description: string,
  options: { adapter?: AdapterId; onLogLine?: (line: string) => void } = {},
): Promise<{
  result: CompileResult;
  run: AuthorRun;
  message: string;
  launch?: LaunchAdapterResult;
}> {
  const trimmed = description.trim();
  if (!trimmed) throw new AuthorLockedError("Describe the requirement first.");
  if (isAuthorActive(await readAuthorRun(paths))) {
    throw new AuthorLockedError();
  }
  const open = await readAgentQuestions(paths);
  if (isOpenQuestions(open) && open.channel !== "author") {
    throw new AgentAnswersError("Answer the agent's questions, or Stop, before authoring.");
  }
  await writeFile(paths.requirement, seedAuthorMarkdown(paths.id, trimmed, await readMarkdown(paths)), "utf8");
  const compiled = await compilePack(paths);
  const run: AuthorRun = {
    version: 1,
    status: "running",
    qualityTarget: authorQualityTarget(hasJevAccess()),
    description: trimmed,
    round: 1,
    at: new Date().toISOString(),
    message: "Authoring this requirement.",
  };
  await writeAuthorRun(paths, run);
  await writeAuthorBrief(paths, compiled, run);
  const launch = await launchAuthor(paths, { adapter: options.adapter, onLogLine: options.onLogLine });
  if (!launch.ok || !launch.finished) {
    const next: AuthorRun = {
      ...run,
      status: launch.ok ? "stopped" : "stopped",
      message: launch.message,
    };
    await writeAuthorRun(paths, next);
    return { result: await compilePack(paths), run: next, message: launch.message, launch };
  }
  return { result: compiled, run, message: launch.message, launch };
}

export async function resumeAuthor(
  paths: PackPaths,
  options: { adapter?: AdapterId; extraPrompt?: string; onLogLine?: (line: string) => void } = {},
): Promise<{
  result: CompileResult;
  run: AuthorRun;
  message: string;
  launch?: LaunchAdapterResult;
}> {
  const current = await readAuthorRun(paths);
  if (!current) throw new AuthorLockedError("No authoring run to continue.");
  const compiled = await compilePack(paths);
  const run: AuthorRun = {
    ...current,
    status: "running",
    at: new Date().toISOString(),
    message: `Authoring round ${current.round}.`,
  };
  await writeAuthorRun(paths, run);
  await writeAuthorBrief(paths, compiled, run);
  const launch = await launchAuthor(paths, options);
  if (!launch.ok || !launch.finished) {
    const next: AuthorRun = { ...run, status: "stopped", message: launch.message };
    await writeAuthorRun(paths, next);
    return { result: await compilePack(paths), run: next, message: launch.message, launch };
  }
  return { result: compiled, run, message: launch.message, launch };
}

export async function settleAuthor(
  paths: PackPaths,
  launch: LaunchAdapterResult,
): Promise<{ action: AuthorStep["action"]; run: AuthorRun; result: CompileResult; message: string }> {
  if (launch.finished) await launch.finished;
  const compiled = await compilePack(paths);
  const current = await readAuthorRun(paths);
  if (!current) {
    return {
      action: "done",
      run: {
        version: 1,
        status: "done",
        qualityTarget: authorQualityTarget(hasJevAccess()),
        description: "",
        round: 1,
        at: new Date().toISOString(),
        message: "Authoring is done.",
      },
      result: compiled,
      message: "Authoring is done.",
    };
  }
  const questions = await readAgentQuestions(paths);
  const openAuthor = isOpenQuestions(questions) && questions.channel === "author";
  let step = nextAuthorStep({
    run: current,
    specState: compiled.health.spec.state,
    readyState: compiled.health.ready.state,
    jevCurrent: compiled.health.ready.jevCurrent === true,
    openQuestions: openAuthor,
    hasApiKey: hasJevAccess(),
  });
  let result = compiled;
  if (step.action === "check") {
    await writeAuthorRun(paths, step.run);
    try {
      result = await checkPack(paths);
    } catch {
      result = await compilePack(paths);
    }
    step = nextAuthorStep({
      run: step.run,
      specState: result.health.spec.state,
      readyState: result.health.ready.state,
      jevCurrent: result.health.ready.jevCurrent === true,
      openQuestions: false,
      hasApiKey: hasJevAccess(),
      justChecked: true,
    });
  }
  await writeAuthorRun(paths, step.run);
  if (step.action === "relaunch") {
    result = await compilePack(paths);
    await writeAuthorBrief(paths, result, step.run);
  }
  return { action: step.action, run: step.run, result, message: step.message };
}

export async function stopAuthor(
  paths: PackPaths,
  launch: LaunchAdapterResult | null,
  reason = AUTHOR_STOPPED,
): Promise<{ result: CompileResult; message: string; run: AuthorRun | null }> {
  if (launch?.child || launch?.finished) {
    const stop = launch.stop ?? (launch.stop = {});
    requestImplementStop(launch.child, stop, reason);
  }
  await clearAgentQuestions(paths);
  const current = await readAuthorRun(paths);
  const run: AuthorRun | null = current
    ? { ...current, status: "stopped", at: new Date().toISOString(), message: reason }
    : null;
  if (run) await writeAuthorRun(paths, run);
  return { result: await compilePack(paths), message: reason, run };
}

export async function saveAuthorArtifact(
  paths: PackPaths,
  filename: string,
  mime: string,
  data: string,
): Promise<string> {
  return writeAuthorArtifact(paths, filename, mime, data);
}

async function siblingSummaries(paths: PackPaths): Promise<ReturnType<typeof summarizeRequirementMarkdown>[]> {
  const dir = await findRequirementsDir(paths.root);
  if (!dir) return [];
  const packs = await listPacks(dir);
  const summaries = [];
  for (const pack of packs) {
    if (pack.id === paths.id) continue;
    summaries.push(summarizeRequirementMarkdown(pack.id, await readMarkdown(pack)));
  }
  return summaries;
}

export { readAuthorRun, AuthorLockedError };

export async function answerAgentQuestions(
  paths: PackPaths,
  answers: Record<string, string>,
  options: { adapter?: AdapterId; onLogLine?: (line: string) => void; skipAll?: boolean } = {},
): Promise<{
  result: CompileResult;
  message: string;
  channel: "author" | "improve" | "implement" | "plan";
  launch?: LaunchAdapterResult;
}> {
  const open = await readAgentQuestions(paths);
  if (!isOpenQuestions(open)) {
    throw new AgentAnswersError("No open questions to answer.");
  }
  const answered = applyAnswers(open, answers, { skipAll: options.skipAll === true });
  await writeAgentQuestions(paths, answered);
  if (answered.channel === "plan") {
    await appendPlanDecisions(paths, answered);
  }
  const extraPrompt = withOwnerAnswers("", answered).trim();
  if (answered.channel === "author") {
    const launched = await resumeAuthor(paths, { adapter: options.adapter, extraPrompt, onLogLine: options.onLogLine });
    return {
      result: launched.result,
      message: launched.message,
      channel: "author",
      launch: launched.launch,
    };
  }
  if (answered.channel === "improve") {
    const snapshot = await readImproveSnapshot(paths);
    if (snapshot) await rejectImproveReview(paths);
    if (roundWasSkipped(answered)) {
      const previous = await readImproveConstraint(paths);
      await writeImproveConstraint(paths, skippedConstraint(previous));
      await appendSkippedOpenQuestions(paths, answered);
      return {
        result: await compilePack(paths),
        message: "Skipped. The gap is in Open questions. Improve did not start a patch.",
        channel: "improve",
      };
    }
    const previous = await readImproveConstraint(paths);
    await writeImproveConstraint(paths, constraintFromAnswers(answered, previous));
    const compiled = await compilePack(paths);
    if (compiled.spec && improveAllowed(compiled.health.ready, compiled.health.proof)) {
      const written = await writeImproveBrief(paths, compiled);
      const launch = await launchImprove(paths, { adapter: options.adapter, extraPrompt });
      return {
        result: written.result,
        message: launch.message,
        channel: "improve",
        launch: launch.ok && launch.finished ? launch : undefined,
      };
    }
    const launch = await launchImprove(paths, { adapter: options.adapter, extraPrompt });
    return {
      result: compiled,
      message: launch.message,
      channel: "improve",
      launch: launch.ok && launch.finished ? launch : undefined,
    };
  }
  const previous = await readBuildRun(paths);
  const launched = await implementPack(paths, {
    adapter: options.adapter ?? previous?.adapter,
    fromProof: previous?.fromProof === true,
    onLogLine: options.onLogLine,
    extraPrompt,
    resume: true,
    code: answered.channel === "implement",
  });
  return {
    result: launched.result,
    message: launched.message,
    channel: answered.channel,
    launch: launched.launch,
  };
}

export async function discardAgentQuestions(
  paths: PackPaths,
  launch: LaunchAdapterResult | null,
): Promise<{ result: CompileResult; message: string; channel: "author" | "improve" | "implement" | "plan" }> {
  const open = await readAgentQuestions(paths);
  if (!isOpenQuestions(open)) {
    throw new AgentAnswersError("No open questions to discard.");
  }
  if (open.channel === "implement" || open.channel === "plan") {
    const stopped = await stopImplement(paths, launch);
    return { result: stopped.result, message: stopped.message, channel: open.channel };
  }
  if (open.channel === "author") {
    const stopped = await stopAuthor(paths, launch);
    return { result: stopped.result, message: stopped.message, channel: "author" };
  }
  await clearAgentQuestions(paths);
  if (await readImproveSnapshot(paths)) {
    await rejectImproveReview(paths);
  }
  return {
    result: await compilePack(paths),
    message: "Discarded the agent's questions.",
    channel: "improve",
  };
}

export async function improvePack(
  paths: PackPaths,
  options: { adapter?: AdapterId } = {},
): Promise<{ result: CompileResult; message: string; brief: string; move?: "questions" | "patch" }> {
  const written = await writeImproveBrief(paths);
  if (written.move === "questions") {
    return {
      result: written.result,
      message: "Answer the scope question on Define. Improve will not patch until you choose.",
      brief: written.brief,
      move: "questions",
    };
  }
  const launch = await launchImprove(paths, options);
  return { result: written.result, message: launch.message, brief: written.brief, move: "patch" };
}

async function appendSkippedOpenQuestions(paths: PackPaths, round: { questions: { prompt: string }[] }): Promise<void> {
  const markdown = await readFile(paths.requirement, "utf8");
  const bullets = round.questions.map((question) => `- ${question.prompt.replace(/\s+/g, " ").trim()} (skipped)`);
  let next = markdown;
  if (/^## Open questions\b/m.test(markdown)) {
    next = markdown.replace(/^## Open questions[^\n]*\n*/m, (heading) => `${heading.trim()}\n\n${bullets.join("\n")}\n`);
  } else {
    next = `${markdown.trimEnd()}\n\n## Open questions\n\n${bullets.join("\n")}\n`;
  }
  await writeFile(paths.requirement, next, "utf8");
}

export async function writeRequirement(paths: PackPaths, markdown: string): Promise<CompileResult> {
  if (await readImproveSnapshot(paths)) {
    throw new ImproveReviewPendingError();
  }
  await mkdir(paths.root, { recursive: true });
  await writeFile(paths.requirement, markdown, "utf8");
  return compilePack(paths);
}

export async function loadRuntime(paths: PackPaths): Promise<RuntimeResult> {
  try {
    const text = await readFile(paths.runtime, "utf8");
    if (!text.trim()) return { ok: false, missing: true };
    return parseRuntimeYaml(text);
  } catch {
    return { ok: false, missing: true };
  }
}

async function readProofRun(paths: PackPaths): Promise<ProofRun | null> {
  try {
    const raw = JSON.parse(await readFile(paths.proofRun, "utf8")) as ProofRun;
    if (!raw.specHash || !Array.isArray(raw.cases) || !raw.boot) return null;
    const cycle = parseProofCycle(raw.cycle);
    const accepted = parseProofAccepted(raw.accepted, raw.specHash);
    return {
      ...raw,
      ...(cycle ? { cycle } : {}),
      ...(accepted ? { accepted } : {}),
    };
  } catch {
    return null;
  }
}

export async function provePack(
  paths: PackPaths,
  deps: {
    driver?: ProofDriver;
    client?: JevClient;
    waitForUrl?: (url: string) => Promise<boolean>;
    onProgress?: ProgressFn;
  } = {},
): Promise<{ result: CompileResult; message: string }> {
  const compiled = await compilePack(paths);
  assertProveAllowed(compiled);
  const runtime = await loadRuntime(paths);
  if (!runtime.ok || !compiled.spec || !compiled.qaPlan) {
    throw new ProveLockedError(
      "Prove is locked without fixtures/runtime.yaml (baseUrl and deterministic login).",
    );
  }
  await mkdir(paths.derived, { recursive: true });
  await writeFile(paths.proveLog, "");
  let writing = Promise.resolve();
  const onProgress: ProgressFn = (message, level = "info") => {
    const line = `${new Date().toISOString()} ${level} ${message}\n`;
    writing = writing.then(() => appendFile(paths.proveLog, line)).catch(() => {});
    deps.onProgress?.(message, level);
  };
  const personas = await loadPersonas(paths);
  const repo = await inspectProductRepo(paths.root);
  const buildRun = await readBuildRun(paths);
  const buildAt =
    compiled.health.build.owned !== false && compiled.health.build.state === "succeeded"
      ? buildRun?.at
      : undefined;
  const previous = await readProofRun(paths);
  const run = await provePlan(
    {
      spec: compiled.spec,
      plan: compiled.qaPlan,
      runtime: runtime.runtime,
      personas,
      productRoot: repo.root,
      buildAt,
    },
    { ...deps, onProgress },
  );
  const planText = await readImplementPlanMarkdown(paths);
  const productChanged = productChangedBetweenProves({
    planText,
    previousBuildAt: previous?.buildAt,
    currentBuildAt: run.buildAt,
  });
  const cycle = detectProofCycle({
    previous,
    current: run,
    evidence: {
      productChanged,
      planText,
      answersText: answersEvidence(await readAgentQuestions(paths)),
      cases: compiled.qaPlan.cases,
    },
  });
  const stamped = {
    ...run,
    ...(previous ? { previous: snapshotProofCases(previous) } : {}),
    ...(cycle ? { cycle } : {}),
  };
  await persistProofRun(
    paths,
    stamped,
    emitProofReport({
      spec: compiled.spec,
      plan: compiled.qaPlan,
      run: stamped,
      ready: compiled.health.ready,
      baseUrl: runtime.runtime.baseUrl,
    }),
  );
  onProgress("Wrote derived/proof-report.md.", "ok");
  const result = await compilePack(paths);
  const failed = run.cases.filter((item) => item.verdict === "fail").length;
  const review = run.cases.filter((item) => item.verdict === "review").length;
  const message = !run.boot.ok
    ? (run.boot.message ?? "Proof boot failed.")
    : failed
      ? `Proof failed (${failed} case${failed === 1 ? "" : "s"}).`
      : review
        ? `Proof needs review (${review} case${review === 1 ? "" : "s"}).`
        : `Proof passed (${run.cases.length} case${run.cases.length === 1 ? "" : "s"}).`;
  onProgress(message, !run.boot.ok || failed ? "error" : review ? "info" : "ok");
  await writing;
  return { result, message };
}
