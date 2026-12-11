import { mkdtemp, readFile, rm } from "node:fs/promises";
import os from "node:os";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createPack, packPaths } from "./pack.js";
import { writeAgentQuestions } from "./agent-questions.js";
import { createAppState, createCockpitServer } from "./server.js";
import { readReq0Config } from "./stack.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const cockpitDir = path.join(root, "cockpit");

let server: Server | undefined;

afterEach(async () => {
  if (!server) return;
  const closing = server;
  server = undefined;
  await new Promise<void>((resolve, reject) => {
    closing.close((err) => (err ? reject(err) : resolve()));
  });
});

describe("cockpit reload contract", () => {
  it("does not open EventSource or load blocking third-party fonts", async () => {
    const js = await readFile(path.join(cockpitDir, "app.js"), "utf8");
    const html = await readFile(path.join(cockpitDir, "index.html"), "utf8");
    expect(js).not.toMatch(/\bnew\s+EventSource\b|EventSource\s*\(/);
    expect(html).not.toMatch(/\bnew\s+EventSource\b|EventSource\s*\(/);
    expect(html).not.toMatch(/fonts\.googleapis|fonts\.gstatic/);
    expect(js).toMatch(/\/api\/state/);
    expect(js).toMatch(/\/api\/select/);
    expect(js).toMatch(/\/api\/home/);
    expect(js).toMatch(/\/api\/delete/);
    expect(js).toMatch(/implementActivity/);
    expect(js).toMatch(/proveActivity/);
    expect(js).toMatch(/qaTab = "activity"/);
    expect(js).toMatch(/implementTab = "questions"/);
    expect(js).toMatch(/authorActivity/);
    expect(js).toMatch(/\/api\/author\/start/);
    expect(js).toMatch(/agent-login-dialog/);
    expect(js).toMatch(/not logged in/);
    expect(js).toMatch(/\/api\/agent-answers/);
    expect(js).not.toMatch(/\bactivityLines\b/);
    expect(js).toMatch(/from\s+["']\.\/markdown-editor\.js["']/);
    const bundle = await readFile(path.join(cockpitDir, "markdown-editor.js"), "utf8");
    expect(bundle).toMatch(/createMarkdownEditor/);
    expect(bundle).toMatch(/@codemirror|EditorView|markdown/);
  });

  it("finishes /api/events immediately so leftover EventSource cannot pin refresh", async () => {
    const { url } = await listen();
    const started = Date.now();
    const res = await fetch(`${url}/api/events`);
    const elapsed = Date.now() - started;
    expect(res.status).toBe(410);
    expect(res.headers.get("content-type")).not.toMatch(/event-stream/);
    expect(elapsed).toBeLessThan(500);
    await expect(res.text()).resolves.toMatch(/polls GET \/api\/state/);
  });

  it("finishes / and /api/state so a reload can complete", async () => {
    const { url } = await listen();
    const started = Date.now();
    const [page, state] = await Promise.all([fetch(`${url}/`), fetch(`${url}/api/state`)]);
    const elapsed = Date.now() - started;
    expect(page.status).toBe(200);
    expect(state.status).toBe(200);
    expect(elapsed).toBeLessThan(2000);
    const html = await page.text();
    expect(html).toMatch(/app\.js\?v=\d+/);
    expect(html).toMatch(/no-store/);
    expect(html).toContain("req0-logo-horiz.png");
    expect(html).toContain("favicon.ico");
    expect(html).toContain("apple-touch-icon.png");
    expect(html).toContain("stack-gate");
    expect(html).toContain("coding-bar");
    expect(html).toContain("pipeline-graph");
    const logo = await fetch(`${url}/req0-logo-horiz.png`);
    expect(logo.status).toBe(200);
    expect(logo.headers.get("content-type")).toMatch(/image\/png/);
    const favicon = await fetch(`${url}/favicon.ico`);
    expect(favicon.status).toBe(200);
    expect(favicon.headers.get("content-type")).toMatch(/image\/(x-icon|vnd\.microsoft\.icon|png)/);
    expect(html).toContain("pack-home");
    expect(html).toContain('placeholder="001"');
    expect(html).toContain("pack-list");
    expect(html).toContain("pack-menu");
    expect(html).toContain("delete-pack-dialog");
    expect(html).toContain("all-requirements");
    expect(html).toContain("stage-nav");
    expect(html).toContain("view-define");
    expect(html).toContain("view-spec");
    expect(html).toContain("status-bar");
    expect(html).toContain("view-judgment");
    expect(html).toContain("view-implement");
    expect(html).toContain("view-qa");
    expect(html).toContain("qa-tab-activity");
    expect(html).toContain("qa-tab-report");
    expect(html).toContain('id="implement-activity"');
    expect(html).toContain('id="qa-activity"');
    expect(html).toContain('id="qa-tabs"');
    expect(html).toContain("define-questions");
    expect(html).toContain("implement-questions");
    expect(html).toContain("question-continue");
    expect(html).toContain("implement-tab-questions");
    expect(html).toContain("discard-questions-dialog");
    expect(html).toContain("action-build-ignore");
    expect(html).toContain("action-build-stop");
    expect(html).toContain("markdown-editor");
    expect(html).toContain("Was implementation successful?");
    expect(html).toContain("proof-review-dialog");
    expect(html).toContain("Accept and pass");
    expect(html).toContain("action-review-proof");
    expect(html).not.toContain("meter-spec");
    expect(html).not.toMatch(/\bnew\s+EventSource\b|EventSource\s*\(/);
    const editor = await fetch(`${url}/markdown-editor.js`);
    expect(editor.status).toBe(200);
    expect(await editor.text()).toMatch(/createMarkdownEditor/);
    const snap = await state.json();
    expect(snap).toMatchObject({ busy: null, packId: null });
    expect(snap.implementActivity).toEqual([]);
    expect(snap.proveActivity).toEqual([]);
    expect(snap).not.toHaveProperty("activity");
    expect(snap.packList).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "invoice-approval",
          meters: expect.arrayContaining([
            expect.objectContaining({ key: "spec", label: "Spec" }),
            expect.objectContaining({ key: "ready", label: "Judgment" }),
            expect.objectContaining({ key: "proof", label: "QA" }),
          ]),
        }),
      ]),
    );
    expect(snap.productRepo?.root).toBe(root);
    expect(snap.pipeline.nodes.map((node) => node.id)).toEqual(["start", "define", "implement", "qa", "end"]);
    expect(snap.sections[0]).toMatchObject({ name: "Business Rules", required: true });
  });

  it("records a stack on POST /api/stack", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "req0-api-stack-"));
    const pack = packPaths(path.join(parent, "docs/requirements/demo-pack"));
    try {
      await createPack(pack.root);
      const { url } = await listen(createAppState(parent, pack));
      const before = await (await fetch(`${url}/api/state`)).json();
      expect(before.productRepo.empty).toBe(true);
      expect(before.productRepo.recorded).toBe(false);
      const html = await (await fetch(`${url}/`)).text();
      expect(html).toContain("stack-gate");
      expect(html).toContain("stack-bar");
      expect(html).toContain("coding-bar");
      expect(html).toContain("coding-claude");
      expect(html).toContain("coding-codex");
      const setup = await fetch(`${url}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coding: "copilot", stack: "amplify-gen2" }),
      });
      expect(setup.status).toBe(200);
      const after = await setup.json();
      expect(after.productRepo.recorded).toBe(true);
      expect(after.productRepo.stack.id).toBe("amplify-gen2");
      expect(after.productRepo.adapter).toBe("copilot");
      expect(after.productRepo.adapterRecorded).toBe(true);
      expect(after.productRepo.empty).toBe(true);
      expect((await readReq0Config(parent))?.adapter).toBe("copilot");
      expect((await readReq0Config(parent))?.stack?.id).toBe("amplify-gen2");
      expect(await readFile(path.join(parent, ".env.example"), "utf8")).toContain("AWS_REGION=");
      expect(await readFile(path.join(parent, ".env.example"), "utf8")).not.toContain("AKIA");
      const claude = await fetch(`${url}/api/setup`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ coding: "claude" }),
      });
      expect(claude.status).toBe(200);
      expect((await claude.json()).productRepo.adapter).toBe("claude");
      expect((await readReq0Config(parent))?.adapter).toBe("claude");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("lists packs on home and opens one with POST /api/select", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "req0-pack-list-"));
    try {
      await createPack(path.join(parent, "docs/requirements/alpha-pack"));
      await createPack(path.join(parent, "docs/requirements/beta-pack"));
      const { url } = await listen(createAppState(parent, null));
      const home = await (await fetch(`${url}/api/state`)).json();
      expect(home.packId).toBeNull();
      expect(home.packList.map((row: { id: string }) => row.id)).toEqual(["alpha-pack", "beta-pack"]);
      expect(home.packList[0].title).toBe("Untitled Requirement");
      expect(home.packList[0].meters.map((meter: { key: string }) => meter.key)).toEqual([
        "spec",
        "ready",
        "build",
        "proof",
      ]);
      expect(home.productRepo.root).toBe(parent);

      const selected = await fetch(`${url}/api/select`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "beta-pack" }),
      });
      expect(selected.status).toBe(200);
      const open = await selected.json();
      expect(open.packId).toBe("beta-pack");
      expect(open.markdown).toContain("Untitled Requirement");
      expect(open.markdown).not.toContain("**Id:** `beta-pack`");
      expect(open.markdown).toContain("## Description [Required]");

      const back = await fetch(`${url}/api/home`, { method: "POST" });
      expect(back.status).toBe(200);
      const listed = await back.json();
      expect(listed.packId).toBeNull();
      expect(listed.packList).toHaveLength(2);

      const deleted = await fetch(`${url}/api/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "alpha-pack" }),
      });
      expect(deleted.status).toBe(200);
      const remaining = await deleted.json();
      expect(remaining.packId).toBeNull();
      expect(remaining.packList.map((row: { id: string }) => row.id)).toEqual(["beta-pack"]);

      const missing = await fetch(`${url}/api/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "alpha-pack" }),
      });
      expect(missing.status).toBe(404);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("refuses delete while that pack is busy", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "req0-pack-busy-"));
    try {
      const pack = await createPack(path.join(parent, "docs/requirements/busy-pack"));
      const app = createAppState(parent, pack);
      app.busy = "implement";
      const { url } = await listen(app);
      const blocked = await fetch(`${url}/api/delete`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "busy-pack" }),
      });
      expect(blocked.status).toBe(409);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("overlays Continue for open questions and resumes after POST /api/agent-answers", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "req0-questions-api-"));
    try {
      const pack = await createPack(path.join(parent, "docs/requirements/ask-pack"));
      await writeAgentQuestions(pack, {
        version: 1,
        channel: "improve",
        status: "open",
        at: "2026-09-29T10:00:00.000Z",
        questions: [
          {
            id: "q1",
            prompt: "Which option should we take?",
            kind: "choice",
            options: [
              { id: "a", label: "Option A" },
              { id: "b", label: "Option B" },
            ],
            required: true,
          },
        ],
      });
      const { url } = await listen(createAppState(parent, pack));
      const snap = await (await fetch(`${url}/api/state`)).json();
      expect(snap.health.nextAction).toMatchObject({ id: "answer-questions", label: "Continue" });
      expect(snap.agentQuestions.status).toBe("open");
      expect(snap.health).not.toHaveProperty("questions");
      const healthFile = JSON.parse(await readFile(pack.health, "utf8"));
      expect(healthFile).toMatchObject({ spec: expect.anything(), ready: expect.anything(), build: expect.anything(), proof: expect.anything() });
      expect(healthFile).not.toHaveProperty("questions");
      const missing = await fetch(`${url}/api/agent-answers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: {}, adapter: "manual" }),
      });
      expect(missing.status).toBe(400);
      const answered = await fetch(`${url}/api/agent-answers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { q1: "b" }, adapter: "manual" }),
      });
      expect(answered.status).toBe(200);
      const body = await answered.json();
      expect(body.health.nextAction.id).not.toBe("answer-questions");
      expect(JSON.parse(await readFile(pack.agentQuestions, "utf8")).status).toBe("answered");
      const again = await fetch(`${url}/api/agent-answers`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ answers: { q1: "a" }, adapter: "manual" }),
      });
      expect(again.status).toBe(400);
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });

  it("keeps create as id-only, then authors from a description", async () => {
    const parent = await mkdtemp(path.join(os.tmpdir(), "req0-author-api-"));
    try {
      const { url } = await listen(createAppState(parent, null));
      const created = await fetch(`${url}/api/create`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: "new-pack" }),
      });
      expect(created.status).toBe(200);
      const snap = await created.json();
      expect(snap.packId).toBe("new-pack");
      expect(snap.health.nextAction).toMatchObject({ id: "author-start", label: "Start" });
      expect(snap.markdown).toContain("## Description [Required]");
      expect(snap.health).not.toHaveProperty("author");
      const empty = await fetch(`${url}/api/author/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "   ", adapter: "manual" }),
      });
      expect(empty.status).toBe(409);
      const started = await fetch(`${url}/api/author/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ description: "Viewers can list unpaid invoices.", adapter: "manual" }),
      });
      expect(started.status).toBe(200);
      const body = await started.json();
      expect(body.markdown).toContain("## Overview");
      expect(body.markdown).toContain("Viewers can list unpaid invoices.");
      expect(body.markdown).not.toContain("## Description [Required]");
      expect(body.authorRun.description).toBe("Viewers can list unpaid invoices.");
      expect(body.authorActivity.some((line: { message: string }) => line.message.includes("author-brief"))).toBe(true);
      const upload = await fetch(`${url}/api/author/artifact`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          filename: "board.png",
          mime: "image/png",
          data: Buffer.from("png").toString("base64"),
        }),
      });
      expect(upload.status).toBe(200);
      expect((await upload.json()).filename).toBe("board.png");
    } finally {
      await rm(parent, { recursive: true, force: true });
    }
  });
});

async function listen(appState = createAppState(root, null)): Promise<{ url: string }> {
  const state = appState;
  server = createCockpitServer(state);
  await new Promise<void>((resolve, reject) => {
    server!.once("error", reject);
    server!.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("cockpit test server has no port");
  return { url: `http://127.0.0.1:${addr.port}` };
}
