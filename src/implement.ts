import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { adapterDisplayName } from "./adapter.js";
import type { AdapterId, CompileResult } from "./types.js";

export const IMPLEMENT_AGENT_LOG = "implement-agent.log";
/** Hard cap on `ampx sandbox --once` starts in one Implement / Fix from proof run. */
export const IMPLEMENT_SANDBOX_MAX = 3;
/** Wall-clock cap so a debug loop cannot run indefinitely. */
export const IMPLEMENT_MAX_MS = 20 * 60 * 1000;
export const IMPLEMENT_STOPPED = "Owner stopped Implement.";
export const IMPLEMENT_SANDBOX_CAP = `Stopped after ${IMPLEMENT_SANDBOX_MAX} sandbox deploys. Reimplement or Ignore, then Prove.`;
export const IMPLEMENT_TIME_CAP = `Stopped after ${IMPLEMENT_MAX_MS / 60_000} minutes. Reimplement or Ignore, then Prove.`;
/** Cursor `--print` can emit `result` and then hang. Kill the leftover process after this grace. */
export const IMPLEMENT_EXIT_GRACE_MS = 3_000;
const AGENT_LOG_LINE_MAX = 65_536;

export type ImplementStop = { reason?: string };

export class ImplementLockedError extends Error {
  readonly code = "ready_gate";

  constructor(message = "Implement is locked until Ready is Ready. Check this spec with Jev first.") {
    super(message);
    this.name = "ImplementLockedError";
  }
}

export class ImplementDisabledError extends Error {
  readonly code = "implement_off";

  constructor(
    message = "Implement is off in req0.json. Build this repo another way, then Prove with fixtures/runtime.yaml.",
  ) {
    super(message);
    this.name = "ImplementDisabledError";
  }
}

export type LaunchAdapterDeps = {
  spawn?: typeof spawn;
  resolveBin?: () => string | null;
  resolveCopilotBin?: () => string | null;
  resolveClaudeBin?: () => string | null;
  resolveCodexBin?: () => string | null;
  agentStatus?: (bin: string) => string;
  claudeAuthStatus?: (bin: string) => { ok: boolean };
  settleMs?: number;
  platform?: NodeJS.Platform;
  prompt?: string;
  successMessage?: string;
  openIde?: boolean;
  logFile?: string;
  onLogLine?: (line: string) => void;
  sandboxMax?: number;
  maxMs?: number;
  heartbeatLabel?: string;
  cliName?: string;
  /** After a stream `result` event, kill a hung CLI if it has not exited. Default 3s. */
  exitGraceMs?: number;
};

export type LaunchAdapterResult = {
  ok: boolean;
  message: string;
  child?: ChildProcess;
  logPath?: string;
  finished?: Promise<{ code: number | null }>;
  stop?: ImplementStop;
};

export function adapterInstructions(adapter: AdapterId, briefPath: string): string {
  if (adapter === "cursor") {
    return `Cursor adapter: agent starts in the product repo with ${briefPath} in the prompt. Do not invent spec IDs.`;
  }
  if (adapter === "copilot") {
    return `Copilot adapter: GitHub Copilot CLI starts in the product repo with ${briefPath} in the prompt. Do not invent spec IDs.`;
  }
  if (adapter === "claude") {
    return `Claude adapter: Claude Code CLI starts in the product repo with ${briefPath} in the prompt. Do not invent spec IDs.`;
  }
  if (adapter === "codex") {
    return `Codex adapter: Codex CLI starts in the product repo with ${briefPath} in the prompt. Do not invent spec IDs.`;
  }
  return `Manual adapter: open ${briefPath} in any coding agent and implement from that brief. This path does not start an agent.`;
}

export function implementPrompt(briefPath: string, stackId?: string): string {
  const amplify =
    stackId === "amplify-gen2"
      ? " If the stack is amplify-gen2: ampx does not read .env. If there is no AWS_PROFILE, inherited AWS_ACCESS_KEY_ID, or ~/.aws, stop and tell the owner to run npx ampx configure profile. Do not ask for keys. After scaffolding amplify/, run npx ampx sandbox --once (add --profile when using a profile) and wait until amplify_outputs.json has a real user_pool_id, not REPLACE_VIA_SANDBOX. Restart the app, then seed personas. npm install is not a sandbox deploy."
      : "";
  return [
    "Implement this requirement from the brief.",
    `Read ${briefPath}, derived/implement-plan.md, derived/spec.json, and docs/system.md if it exists.`,
    "Follow the accepted implement plan. Read the house standards listed in the brief. Satisfy them in substance. Do not rename spec IDs or headings.",
    "Do not invent spec IDs. Implement only the named BR- and UC- IDs.",
    "After the change lands, update docs/system.md to match what you built (Entities, Relationships, Notes). A failed run is not as-built.",
    "If a required decision is missing, write derived/agent-questions.json and stop. Do not guess stack, auth, storage, or owner-facing copy. Do not write product code in that same turn.",
    "If this product repo has no customer app, use the stack recorded in req0.json.",
    "Seed the app from existing fixtures/personas.yaml. Do not invent personas.",
    "Finish fixtures/runtime.yaml so baseUrl, startCommand, and resetCommand match the app. Keep login selectors unless you change /login to match.",
    "Write product .env.example with variable names only. No real keys.",
    "Write product README.md using the requirement title and pack fixture paths. Do not invent a product name.",
    "Do not treat this launch as proof the app boots.",
    `At most ${IMPLEMENT_SANDBOX_MAX} npx ampx sandbox --once deploys in this run. After the third, stop and tell the owner what is still failing. Do not start a fourth.`,
  ]
    .join(" ")
    .concat(amplify);
}

export function fixFromProofPrompt(briefPath: string, reportPath: string, implementBriefPath: string): string {
  return [
    "Fix the existing product from the last Prove.",
    `Read ${briefPath}, then ${reportPath}, then ${implementBriefPath}, then derived/implement-plan.md and docs/system.md if it exists.`,
    "Close only the Failed and Needs review cases. Do not invent spec IDs.",
    "If a required decision is missing, write derived/agent-questions.json and stop. Do not guess. Do not write product code in that same turn.",
    "Do not edit requirement.md. Do not scaffold a second application.",
    "After the change lands, update docs/system.md to match what you built. A failed run is not as-built.",
    "Boot or Sign-in observations may be fixtures or runtime.yaml, not a missing control.",
    "Do not treat this launch as proof the app boots.",
    `At most ${IMPLEMENT_SANDBOX_MAX} npx ampx sandbox --once deploys in this run. After the third, stop and tell the owner what is still failing. Do not start a fourth.`,
  ].join(" ");
}

export function improvePrompt(briefPath: string): string {
  return [
    "Improve this requirement pack from the brief.",
    `Read ${briefPath} and requirement.md.`,
    "Read the house standards listed in the brief. Satisfy them in substance; emit frozen grammar.",
    "Patch requirement.md only. If the brief asks for a persona, you may also edit fixtures/personas.yaml.",
    "Follow the Jev answers to move: contradiction noul must fall to 0.15 or below; do not raise it. Do not rewrite Observables that already pass.",
    "You may add the next BR-NNN or UC-NNN only when the brief names that split. Otherwise do not invent spec IDs.",
    "Do not implement the product app.",
    "If a required owner decision is missing, write derived/agent-questions.json with channel improve and stop. Do not guess. Do not patch requirement.md in that same turn.",
    "Stop after the patch so the owner can review the diff, then Check with Jev.",
  ].join(" ");
}

export function resolveCursorBin(): string | null {
  const override = process.env.CURSOR_BIN?.trim();
  if (override && existsSync(override)) return override;
  const exe = process.platform === "win32" ? "cursor.cmd" : "cursor";
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  const mac = "/Applications/Cursor.app/Contents/Resources/app/bin/cursor";
  if (process.platform === "darwin" && existsSync(mac)) return mac;
  return null;
}

export function resolveCopilotBin(): string | null {
  return resolvePathBin("COPILOT_BIN", "copilot");
}

export function resolveClaudeBin(): string | null {
  return resolvePathBin("CLAUDE_BIN", "claude");
}

export function resolveCodexBin(): string | null {
  return resolvePathBin("CODEX_BIN", "codex");
}

function resolvePathBin(envName: string, exeBase: string): string | null {
  const override = process.env[envName]?.trim();
  if (override && existsSync(override)) return override;
  const exe = process.platform === "win32" ? `${exeBase}.cmd` : exeBase;
  for (const dir of (process.env.PATH ?? "").split(path.delimiter)) {
    if (!dir) continue;
    const candidate = path.join(dir, exe);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export function cursorAgentStatus(bin: string): string {
  const result = spawnSync(bin, ["agent", "status"], { encoding: "utf8", timeout: 4_000 });
  return `${result.stdout ?? ""}${result.stderr ?? ""}`;
}

export function claudeAuthStatus(bin: string): { ok: boolean } {
  const result = spawnSync(bin, ["auth", "status"], { encoding: "utf8", timeout: 4_000 });
  return { ok: result.status === 0 };
}

export function cursorLooksLoggedOut(status: string): boolean {
  return /not logged in|unauthori[sz]ed|not authenticated|please (?:log|sign) ?in|login required/i.test(status);
}

export function adapterLoginCommand(adapter: AdapterId, bin: string): string {
  if (adapter === "copilot") return `"${bin}" /login`;
  if (adapter === "claude") return `"${bin}" auth login`;
  if (adapter === "codex") return `"${bin}" login`;
  return `"${bin}" agent login`;
}

/** Missing binary or logged-out agent. Call before writing an Improve review snapshot. */
export function adapterAuthError(
  adapter: AdapterId,
  repoRoot: string | null,
  deps: LaunchAdapterDeps = {},
): string | undefined {
  if (adapter === "manual") return undefined;
  const name = adapterDisplayName(adapter);
  if (!repoRoot) {
    return `${name} cannot be launched without a product repo root. Use --adapter=manual.`;
  }
  if (adapter === "cursor") {
    const bin = (deps.resolveBin ?? resolveCursorBin)();
    if (!bin) {
      return "Cursor was not found. Install Cursor, or set CURSOR_BIN, or retry with --adapter=manual.";
    }
    if (!process.env.CURSOR_API_KEY) {
      const status = (deps.agentStatus ?? cursorAgentStatus)(bin);
      if (cursorLooksLoggedOut(status)) {
        return `${name} is not logged in, so nothing was generated. In a terminal run: ${adapterLoginCommand("cursor", bin)}   then try again.`;
      }
    }
    return undefined;
  }
  if (adapter === "copilot") {
    const bin = (deps.resolveCopilotBin ?? resolveCopilotBin)();
    if (!bin) {
      return "GitHub Copilot CLI was not found. Install it, set COPILOT_BIN, or retry with --adapter=manual.";
    }
    return undefined;
  }
  if (adapter === "claude") {
    const bin = (deps.resolveClaudeBin ?? resolveClaudeBin)();
    if (!bin) {
      return "Claude Code CLI was not found. Install it, set CLAUDE_BIN, or retry with --adapter=manual.";
    }
    if (!process.env.ANTHROPIC_API_KEY) {
      const status = (deps.claudeAuthStatus ?? claudeAuthStatus)(bin);
      if (!status.ok) {
        return `Claude Code is not logged in, so nothing was generated. In a terminal run: ${adapterLoginCommand("claude", bin)}   then try again.`;
      }
    }
    return undefined;
  }
  if (adapter === "codex") {
    const bin = (deps.resolveCodexBin ?? resolveCodexBin)();
    if (!bin) {
      return "Codex CLI was not found. Install it, set CODEX_BIN, or retry with --adapter=manual.";
    }
  }
  return undefined;
}

export function assertImplementAllowed(result: CompileResult): void {
  if (result.health.ready.state !== "ready") {
    throw new ImplementLockedError();
  }
}

export function implementLogPath(briefPath: string, logFile = IMPLEMENT_AGENT_LOG): string {
  return path.join(path.dirname(briefPath), logFile);
}

export function launchAdapter(
  adapter: AdapterId,
  repoRoot: string | null,
  briefPath: string,
  deps: LaunchAdapterDeps = {},
): Promise<LaunchAdapterResult> {
  if (adapter === "manual") {
    return Promise.resolve({
      ok: true,
      message:
        deps.successMessage ??
        "Manual adapter does not start an agent. Open the brief, or run implement without --adapter=manual to launch Cursor. Build Succeeded is not proof the app boots.",
    });
  }
  const blocked = adapterAuthError(adapter, repoRoot, deps);
  if (blocked) {
    return Promise.resolve({ ok: false, message: blocked });
  }
  if (!repoRoot) {
    return Promise.resolve({
      ok: false,
      message: `${adapterDisplayName(adapter)} cannot be launched without a product repo root. Use --adapter=manual.`,
    });
  }
  if (adapter === "copilot") {
    return spawnCopilotAgent(repoRoot, briefPath, deps);
  }
  if (adapter === "claude") {
    return spawnClaudeAgent(repoRoot, briefPath, deps);
  }
  if (adapter === "codex") {
    return spawnCodexAgent(repoRoot, briefPath, deps);
  }
  const bin = (deps.resolveBin ?? resolveCursorBin)();
  if (!bin) {
    return Promise.resolve({
      ok: false,
      message:
        "Cursor was not found. Install Cursor, or set CURSOR_BIN, or retry with --adapter=manual.",
    });
  }
  const run = deps.spawn ?? spawn;
  return spawnCursorAgent(run, bin, repoRoot, briefPath, deps);
}

async function spawnCursorAgent(
  run: typeof spawn,
  bin: string,
  repoRoot: string,
  briefPath: string,
  deps: LaunchAdapterDeps,
): Promise<LaunchAdapterResult> {
  const platform = deps.platform ?? process.platform;
  const ide =
    deps.openIde === false
      ? Promise.resolve({ ok: true, message: "skipped" })
      : platform === "darwin"
        ? launchDetached(run, "open", ["-a", "Cursor", repoRoot], repoRoot)
        : launchDetached(run, bin, [repoRoot], repoRoot);

  const logPath = implementLogPath(briefPath, deps.logFile);
  const agent = launchLogged(run, bin, agentArgs(repoRoot, briefPath, deps), repoRoot, logPath, deps);

  const [, agentLaunch] = await Promise.all([ide, agent]);
  if (!agentLaunch.ok) {
    return { ok: false, message: agentLaunch.message, logPath, stop: agentLaunch.stop };
  }

  const settled = await waitForAgent(agentLaunch.child, deps.settleMs ?? 1500, logPath, bin, "Cursor");
  if (!settled.ok) {
    return {
      ...settled,
      logPath,
      child: agentLaunch.child,
      finished: agentLaunch.finished,
      stop: agentLaunch.stop,
    };
  }

  return {
    ok: true,
    message:
      deps.successMessage ??
      "Started a Cursor agent with the implement brief. Activity shows tools and messages as they happen. Build stays running until the agent exits.",
    child: agentLaunch.child,
    logPath,
    finished: agentLaunch.finished,
    stop: agentLaunch.stop,
  };
}

async function spawnCopilotAgent(
  repoRoot: string,
  briefPath: string,
  deps: LaunchAdapterDeps,
): Promise<LaunchAdapterResult> {
  const bin = (deps.resolveCopilotBin ?? resolveCopilotBin)();
  if (!bin) {
    return {
      ok: false,
      message:
        "GitHub Copilot CLI was not found. Install it, set COPILOT_BIN, or retry with --adapter=manual.",
    };
  }
  return spawnCliAgent(repoRoot, briefPath, deps, {
    bin,
    args: copilotArgs(briefPath, deps),
    cliName: "Copilot",
    successMessage:
      "Started GitHub Copilot CLI with the implement brief. Activity shows tools and messages as they happen. Build stays running until the agent exits.",
  });
}

async function spawnClaudeAgent(
  repoRoot: string,
  briefPath: string,
  deps: LaunchAdapterDeps,
): Promise<LaunchAdapterResult> {
  const bin = (deps.resolveClaudeBin ?? resolveClaudeBin)();
  if (!bin) {
    return {
      ok: false,
      message: "Claude Code CLI was not found. Install it, set CLAUDE_BIN, or retry with --adapter=manual.",
    };
  }
  return spawnCliAgent(repoRoot, briefPath, deps, {
    bin,
    args: claudeArgs(briefPath, deps),
    cliName: "Claude",
    successMessage:
      "Started Claude Code CLI with the implement brief. Activity shows tools and messages as they happen. Build stays running until the agent exits.",
  });
}

async function spawnCodexAgent(
  repoRoot: string,
  briefPath: string,
  deps: LaunchAdapterDeps,
): Promise<LaunchAdapterResult> {
  const bin = (deps.resolveCodexBin ?? resolveCodexBin)();
  if (!bin) {
    return {
      ok: false,
      message: "Codex CLI was not found. Install it, set CODEX_BIN, or retry with --adapter=manual.",
    };
  }
  return spawnCliAgent(repoRoot, briefPath, deps, {
    bin,
    args: codexArgs(briefPath, deps),
    cliName: "Codex",
    successMessage:
      "Started Codex CLI with the implement brief. Activity shows tools and messages as they happen. Build stays running until the agent exits.",
  });
}

async function spawnCliAgent(
  repoRoot: string,
  briefPath: string,
  deps: LaunchAdapterDeps,
  options: { bin: string; args: string[]; cliName: string; successMessage: string },
): Promise<LaunchAdapterResult> {
  const run = deps.spawn ?? spawn;
  const logPath = implementLogPath(briefPath, deps.logFile);
  const agentLaunch = await launchLogged(run, options.bin, options.args, repoRoot, logPath, {
    ...deps,
    heartbeatLabel: deps.heartbeatLabel ?? `${options.cliName} agent still running.`,
    cliName: options.cliName,
  });
  if (!agentLaunch.ok) {
    return { ok: false, message: agentLaunch.message, logPath, stop: agentLaunch.stop };
  }
  const settled = await waitForAgent(agentLaunch.child, deps.settleMs ?? 1500, logPath, options.bin, options.cliName);
  if (!settled.ok) {
    return {
      ...settled,
      logPath,
      child: agentLaunch.child,
      finished: agentLaunch.finished,
      stop: agentLaunch.stop,
    };
  }
  return {
    ok: true,
    message: deps.successMessage ?? options.successMessage,
    child: agentLaunch.child,
    logPath,
    finished: agentLaunch.finished,
    stop: agentLaunch.stop,
  };
}

function agentArgs(repoRoot: string, briefPath: string, deps: LaunchAdapterDeps): string[] {
  const prompt = deps.prompt ?? implementPrompt(briefPath);
  const args = [
    "agent",
    "--workspace",
    repoRoot,
    "--trust",
    "--force",
    "--print",
    "--output-format",
    "stream-json",
    prompt,
  ];
  const key = process.env.CURSOR_API_KEY?.trim();
  if (key) args.splice(1, 0, "--api-key", key);
  return args;
}

function copilotArgs(briefPath: string, deps: LaunchAdapterDeps): string[] {
  const prompt = deps.prompt ?? implementPrompt(briefPath);
  return ["-p", prompt, "--no-ask-user", "--allow-all", "--output-format", "json"];
}

function claudeArgs(briefPath: string, deps: LaunchAdapterDeps): string[] {
  const prompt = deps.prompt ?? implementPrompt(briefPath);
  return [
    "-p",
    prompt,
    "--output-format",
    "stream-json",
    "--verbose",
    "--dangerously-skip-permissions",
    "--disallowedTools",
    "AskUserQuestion",
  ];
}

function codexArgs(briefPath: string, deps: LaunchAdapterDeps): string[] {
  const prompt = deps.prompt ?? implementPrompt(briefPath);
  return ["exec", "--json", "--sandbox", "workspace-write", prompt];
}

function launchDetached(
  run: typeof spawn,
  bin: string,
  args: string[],
  cwd: string,
): Promise<{ ok: boolean; message: string; child?: ChildProcess }> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      child = run(bin, args, { cwd, detached: true, stdio: "ignore", env: process.env });
    } catch (err) {
      resolve({
        ok: false,
        message: err instanceof Error ? err.message : "Cursor launch failed.",
      });
      return;
    }
    child.once("error", (err) => {
      resolve({
        ok: false,
        message: err.message.includes("ENOENT")
          ? "Cursor CLI was not found. Install it, set CURSOR_BIN, or retry with --adapter=manual."
          : err.message,
      });
    });
    child.once("spawn", () => {
      child.unref();
      resolve({ ok: true, message: "started", child });
    });
  });
}

function launchLogged(
  run: typeof spawn,
  bin: string,
  args: string[],
  cwd: string,
  logPath: string,
  deps: LaunchAdapterDeps,
): Promise<{
  ok: boolean;
  message: string;
  child?: ChildProcess;
  finished?: Promise<{ code: number | null }>;
  stop?: ImplementStop;
}> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      mkdirSync(path.dirname(logPath), { recursive: true });
      child = run(bin, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    } catch (err) {
      resolve({
        ok: false,
        message: err instanceof Error ? err.message : `${deps.cliName ?? "Cursor"} launch failed.`,
      });
      return;
    }
    const stop: ImplementStop = {};
    const finished = attachAgentLog(child, logPath, deps.onLogLine, {
      stop,
      sandboxMax: deps.sandboxMax ?? IMPLEMENT_SANDBOX_MAX,
      maxMs: deps.maxMs ?? IMPLEMENT_MAX_MS,
      heartbeatLabel: deps.heartbeatLabel ?? `${deps.cliName ?? "Cursor"} agent still running.`,
      exitGraceMs: deps.exitGraceMs ?? IMPLEMENT_EXIT_GRACE_MS,
    });
    child.once("error", (err) => {
      resolve({
        ok: false,
        message: err.message.includes("ENOENT")
          ? `${deps.cliName ?? "Cursor"} CLI was not found. Install it, or retry with --adapter=manual.`
          : err.message,
        finished,
        stop,
      });
    });
    child.once("spawn", () => {
      resolve({ ok: true, message: "started", child, finished, stop });
    });
  });
}

export function attachAgentLog(
  child: ChildProcess,
  logPath: string,
  onLogLine?: (line: string) => void,
  control: {
    stop?: ImplementStop;
    sandboxMax?: number;
    maxMs?: number;
    heartbeatLabel?: string;
    exitGraceMs?: number;
  } = {},
): Promise<{ code: number | null }> {
  const stream = createWriteStream(logPath, { flags: "w" });
  const stop = control.stop ?? {};
  const sandboxMax = control.sandboxMax ?? IMPLEMENT_SANDBOX_MAX;
  const maxMs = control.maxMs ?? IMPLEMENT_MAX_MS;
  const heartbeatLabel = control.heartbeatLabel ?? "Agent still running.";
  const exitGraceMs = control.exitGraceMs ?? IMPLEMENT_EXIT_GRACE_MS;
  let lastEmit = Date.now();
  let lastShown = "";
  let sandboxStarts = 0;
  let settled = false;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let deadline: ReturnType<typeof setTimeout> | undefined;
  let hangKill: ReturnType<typeof setTimeout> | undefined;
  let settle: (done: { code: number | null }) => void = () => undefined;
  const finish = (code: number | null) => {
    if (settled) return;
    settled = true;
    if (heartbeat) clearInterval(heartbeat);
    if (deadline) clearTimeout(deadline);
    settle({ code });
  };
  const feed = makeLineFeeder((line) => {
    if (isSandboxOnceStart(line)) {
      sandboxStarts += 1;
      if (sandboxStarts > sandboxMax) {
        requestImplementStop(child, stop, IMPLEMENT_SANDBOX_CAP);
        if (IMPLEMENT_SANDBOX_CAP !== lastShown) {
          lastShown = IMPLEMENT_SANDBOX_CAP;
          lastEmit = Date.now();
          onLogLine?.(IMPLEMENT_SANDBOX_CAP);
        }
        return;
      }
    }
    const raw = redactSecrets(line);
    const outcome = agentStreamOutcome(raw);
    const text = summarizeAgentLine(raw);
    if (text && text !== lastShown) {
      lastShown = text;
      lastEmit = Date.now();
      onLogLine?.(text);
    }
    if (!outcome || settled) return;
    finish(outcome === "success" ? 0 : 1);
    hangKill = setTimeout(() => {
      if (child.exitCode === null || child.exitCode === undefined) killImplementTree(child);
    }, Math.max(0, exitGraceMs));
    hangKill.unref?.();
  });
  heartbeat = onLogLine
    ? setInterval(() => {
        if (settled || Date.now() - lastEmit < 20_000) return;
        lastEmit = Date.now();
        lastShown = heartbeatLabel;
        onLogLine(lastShown);
      }, 5_000)
    : undefined;
  heartbeat?.unref?.();
  deadline =
    maxMs > 0
      ? setTimeout(() => {
          requestImplementStop(child, stop, IMPLEMENT_TIME_CAP);
          if (IMPLEMENT_TIME_CAP !== lastShown) {
            lastShown = IMPLEMENT_TIME_CAP;
            lastEmit = Date.now();
            onLogLine?.(IMPLEMENT_TIME_CAP);
          }
        }, maxMs)
      : undefined;
  deadline?.unref?.();
  child.stdout?.on("data", (chunk: Buffer | string) => {
    stream.write(chunk);
    feed(chunk);
  });
  child.stderr?.on("data", (chunk: Buffer | string) => {
    stream.write(chunk);
    feed(chunk);
  });
  return new Promise((resolve) => {
    settle = resolve;
    child.once("close", (code) => {
      if (hangKill) clearTimeout(hangKill);
      if (heartbeat) clearInterval(heartbeat);
      if (deadline) clearTimeout(deadline);
      feed("\n");
      stream.end();
      finish(code);
    });
  });
}

export function requestImplementStop(
  child: ChildProcess | undefined,
  stop: ImplementStop,
  reason: string,
): void {
  if (stop.reason) return;
  stop.reason = reason;
  killImplementTree(child);
}

export function killImplementTree(child?: ChildProcess): void {
  const pid = child?.pid;
  try {
    child?.kill("SIGTERM");
  } catch {
    // already gone
  }
  if (typeof pid !== "number" || pid <= 0) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // already gone
  }
  try {
    spawnSync("pkill", ["-TERM", "-P", String(pid)], { timeout: 2_000 });
  } catch {
    // no pkill, or no children
  }
}

export function isSandboxOnceStart(line: string): boolean {
  const text = line.trim();
  if (!text.includes("sandbox") || !text.includes("--once")) return false;
  if (!text.startsWith("{")) return /ampx sandbox --once/.test(text);
  try {
    const event = JSON.parse(text) as Record<string, unknown>;
    if (event.type === "tool_call" && event.subtype !== "started") return false;
    if (event.type === "tool.execution_complete" || event.type === "tool_result") return false;
    return text.includes("ampx sandbox") && text.includes("--once");
  } catch {
    return false;
  }
}

export function agentStreamOutcome(line: string): "success" | "error" | null {
  const text = line.trim();
  if (!text.startsWith("{")) return null;
  try {
    const event = JSON.parse(text) as Record<string, unknown>;
    if (event.type !== "result") return null;
    return event.is_error === true || event.subtype === "error" ? "error" : "success";
  } catch {
    return null;
  }
}

export function summarizeAgentLine(line: string): string | null {
  const text = line.trim();
  if (!text) return null;
  if (!text.startsWith("{")) return text.slice(0, 280);
  let event: Record<string, unknown>;
  try {
    event = JSON.parse(text) as Record<string, unknown>;
  } catch {
    return text.slice(0, 280);
  }
  const codex = summarizeCodexLine(event);
  if (codex !== undefined) return codex;
  const copilot = summarizeCopilotLine(event);
  if (copilot !== undefined) return copilot;
  if (event.type === "system" && event.subtype === "init") {
    const model = typeof event.model === "string" && event.model.trim() ? event.model.trim() : "Cursor";
    return `Cursor agent connected (${model}).`;
  }
  if (event.type === "user") return null;
  if (event.type === "assistant") {
    const body = assistantText(event);
    return body ? clip(`Agent: ${body}`, 280) : null;
  }
  if (event.type === "tool_call") {
    if (event.subtype !== "started") return null;
    return summarizeToolStart(event.tool_call);
  }
  if (event.type === "result") {
    const ms = typeof event.duration_ms === "number" ? event.duration_ms : 0;
    const failed = event.is_error === true || event.subtype === "error";
    return failed
      ? `Cursor agent reported an error after ${formatDuration(ms)}.`
      : `Cursor agent finished in ${formatDuration(ms)}.`;
  }
  return null;
}

function summarizeCodexLine(event: Record<string, unknown>): string | null | undefined {
  const type = typeof event.type === "string" ? event.type : "";
  const isCodex =
    type.startsWith("item.") ||
    type.startsWith("turn.") ||
    type.startsWith("thread.") ||
    type === "event_msg";
  if (!isCodex) return undefined;
  if (type === "turn.started" || type === "thread.started" || type === "turn.completed") return null;
  const item =
    event.item && typeof event.item === "object" ? (event.item as Record<string, unknown>) : undefined;
  if (item) {
    const kind = typeof item.type === "string" ? item.type : "";
    if (kind === "command_execution" || kind === "command") {
      if (type.endsWith(".completed")) return null;
      const command = String(item.command ?? item.cmd ?? item.aggregated_output ?? "").trim();
      return command ? clip(`Running ${command}`, 280) : clip("Running a command", 280);
    }
    if (kind === "file_change" || kind === "file_change_item") {
      if (type.endsWith(".completed")) return null;
      const changes = Array.isArray(item.changes) ? item.changes : [];
      const first = changes[0] && typeof changes[0] === "object" ? (changes[0] as Record<string, unknown>) : undefined;
      const file = String(first?.path ?? item.path ?? "").trim();
      return file ? clip(`Writing ${file}`, 280) : clip("Writing files", 280);
    }
    if (kind === "agent_message" || kind === "message") {
      const body = String(item.text ?? item.content ?? "").trim();
      return body ? clip(`Agent: ${body}`, 280) : null;
    }
    if (kind.includes("mcp") || kind.includes("tool")) {
      const name = String(item.name ?? item.tool ?? kind);
      return clip(`Using ${name}`, 280);
    }
  }
  if (type === "error" || type.endsWith(".failed")) {
    const message = event.message ?? event.error ?? item?.error;
    return clip(`Codex error: ${String(message ?? "unknown")}`, 280);
  }
  return null;
}

function summarizeCopilotLine(event: Record<string, unknown>): string | null | undefined {
  const type = typeof event.type === "string" ? event.type : "";
  const isCopilot =
    type === "tool.execution_start" ||
    type === "tool.execution_complete" ||
    type === "tool_use" ||
    type === "tool_result" ||
    type === "user.message" ||
    type === "assistant.message" ||
    type === "session.error" ||
    type === "message";
  if (!isCopilot) return undefined;
  const data =
    event.data && typeof event.data === "object" ? (event.data as Record<string, unknown>) : event;
  if (type === "user.message") return null;
  if (type === "tool.execution_complete" || type === "tool_result") return null;
  if (type === "tool.execution_start" || type === "tool_use") {
    const name = String(data.toolName ?? data.name ?? event.name ?? "a tool");
    const args = (data.arguments ?? data.input ?? event.input) as Record<string, unknown> | undefined;
    return summarizeCopilotTool(name, args);
  }
  if (type === "assistant.message" || type === "message") {
    const requests = data.toolRequests;
    if (Array.isArray(requests) && requests[0] && typeof requests[0] === "object") {
      const req = requests[0] as { name?: string; arguments?: Record<string, unknown> };
      return summarizeCopilotTool(String(req.name ?? "a tool"), req.arguments);
    }
    const content = data.content ?? event.content;
    const body = typeof content === "string" ? content.trim() : "";
    return body ? clip(`Agent: ${body}`, 280) : null;
  }
  if (type === "session.error") {
    const message = data.message ?? data.error ?? event.message;
    return clip(`Copilot error: ${String(message ?? "unknown")}`, 280);
  }
  return null;
}

function summarizeCopilotTool(name: string, args?: Record<string, unknown>): string {
  const kind = name.toLowerCase();
  const file = toolArg(args, "path") !== "…" ? toolArg(args, "path") : toolArg(args, "file_path");
  const command = toolArg(args, "command") !== "…" ? toolArg(args, "command") : toolArg(args, "cmd");
  if (kind.includes("bash") || kind.includes("shell") || command !== "…") return clip(`Running ${command}`, 280);
  if (kind.includes("edit") || kind.includes("write") || kind.includes("create")) return clip(`Writing ${file}`, 280);
  if (kind.includes("read")) return clip(`Reading ${file}`, 280);
  if (kind.includes("grep") || kind.includes("search")) {
    const pattern = toolArg(args, "pattern") !== "…" ? toolArg(args, "pattern") : toolArg(args, "query");
    return clip(`Searching ${pattern}`, 280);
  }
  return clip(`Using ${name}`, 280);
}

function assistantText(event: Record<string, unknown>): string {
  const message = event.message as { content?: unknown } | undefined;
  const content = message?.content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && "text" in part ? String(part.text ?? "") : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
}

function summarizeToolStart(toolCall: unknown): string | null {
  if (!toolCall || typeof toolCall !== "object") return null;
  const record = toolCall as Record<string, { args?: Record<string, unknown> }>;
  if (record.readToolCall) return clip(`Reading ${toolArg(record.readToolCall.args, "path")}`, 280);
  if (record.writeToolCall) return clip(`Writing ${toolArg(record.writeToolCall.args, "path")}`, 280);
  if (record.editToolCall) return clip(`Editing ${toolArg(record.editToolCall.args, "path")}`, 280);
  if (record.deleteToolCall) return clip(`Deleting ${toolArg(record.deleteToolCall.args, "path")}`, 280);
  if (record.shellToolCall) return clip(`Running ${toolArg(record.shellToolCall.args, "command")}`, 280);
  if (record.grepToolCall) return clip(`Searching ${toolArg(record.grepToolCall.args, "pattern")}`, 280);
  if (record.lsToolCall) return clip(`Listing ${toolArg(record.lsToolCall.args, "path")}`, 280);
  if (record.globToolCall) return clip(`Finding ${toolArg(record.globToolCall.args, "glob_pattern") || toolArg(record.globToolCall.args, "pattern")}`, 280);
  const fn = record.function;
  if (fn?.args && typeof fn.args.name === "string") return clip(`Using ${fn.args.name}`, 280);
  const key = Object.keys(record).find((name) => name.endsWith("ToolCall"));
  return key ? clip(`Using ${key.replace(/ToolCall$/, "")}`, 280) : "Using a tool.";
}

function toolArg(args: Record<string, unknown> | undefined, key: string): string {
  const value = args?.[key];
  if (typeof value !== "string" || !value.trim()) return "…";
  return value.replace(/\s+/g, " ").trim();
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  const seconds = Math.round(ms / 1000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

function clip(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function makeLineFeeder(onLine: (line: string) => void): (chunk: Buffer | string) => void {
  let pending = "";
  return (chunk) => {
    pending += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    const lines = pending.split(/\r?\n/);
    pending = lines.pop() ?? "";
    for (const line of lines) {
      const text = line.trim();
      if (text) onLine(text.length > AGENT_LOG_LINE_MAX ? text.slice(0, AGENT_LOG_LINE_MAX) : text);
    }
  };
}

function redactSecrets(line: string): string {
  let out = line;
  for (const name of ["CURSOR_API_KEY", "COPILOT_GITHUB_TOKEN", "GH_TOKEN", "GITHUB_TOKEN"] as const) {
    const key = process.env[name]?.trim();
    if (key && out.includes(key)) out = out.split(key).join("…");
  }
  return out;
}

async function waitForAgent(
  child: ChildProcess | undefined,
  settleMs: number,
  logPath: string,
  bin: string,
  agentName = "Cursor",
): Promise<{ ok: boolean; message: string }> {
  if (settleMs > 0) {
    await new Promise((resolve) => setTimeout(resolve, settleMs));
  }
  if (!child || child.exitCode === null || child.exitCode === undefined || child.exitCode === 0) {
    return { ok: true, message: "started" };
  }
  const tail = tailLog(logPath);
  const loginHint =
    agentName === "Copilot"
      ? `If you are not logged in, run: "${bin}" /login`
      : agentName === "Claude"
        ? `If you are not logged in, run: "${bin}" auth login`
        : agentName === "Codex"
          ? `If you are not logged in, run: "${bin}" login`
          : `If you are not logged in, run: "${bin}" agent login`;
  return {
    ok: false,
    message: tail
      ? `${agentName} agent exited immediately (${child.exitCode}). ${tail}`
      : `${agentName} agent exited immediately (${child.exitCode}). ${loginHint}`,
  };
}

function tailLog(logPath: string): string {
  try {
    const text = readFileSync(logPath, "utf8").trim().split(/\r?\n/).slice(-4).join(" ");
    return text.slice(0, 280);
  } catch {
    return "";
  }
}
