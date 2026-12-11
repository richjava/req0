# Architecture

Req0 is a TypeScript CLI (`src/`) plus static cockpit files (`cockpit/`). Runtime: Node 22+. The published npm package is that CLI. This git repo also holds a sample Invoice Desk Next.js app used as a fixture — it is not part of the package.

```text
requirement.md  -->  compile (deterministic)  -->  spec.json + health.json + jev-pack.json
                                              -->  implement-brief.md
                                              -->  qa-plan.yaml
personas.yaml   -->  Ready persona blockers
runtime.yaml    -->  Proof gate (baseUrl + login)
                                              -->  cockpit (local HTTP)
```

Later / on **Check with Jev** / **Prove**:

```text
jev-pack.json  -->  TypeSafe POST /v1/systemone  -->  Ready findings
spec.json      -->  implement-brief              -->  coding-agent adapter
qa-plan.yaml   -->  Playwright + Jev noul        -->  Proof meter + proof-report.md
```

## Commands

| Command | Purpose |
| --- | --- |
| `req0 start` | Local cockpit at `http://127.0.0.1:4370` (or next free port) |
| `req0 compile` | Headless compile; exit 2 on grammar errors |
| `req0 create [id]` | Write template, personas stub, and a `runtime.yaml` stub if missing |
| `req0 check` | Run Jev on the frozen catalog. Exit 3 if no API key; exit 2 if Ready is blocked |
| `req0 implement` | Ready gate (exit 2). On Ready, starts the recorded adapter (Cursor, Copilot, Claude, or Codex CLI) with the implement brief. Activity shows tools and messages. Build stays running until the agent exits, the owner Stops, 3 sandbox deploys, or 20 minutes. `--adapter=cursor\|copilot\|claude\|codex\|manual` overrides `req0.json`. `--adapter=manual` skips launch. `--stack=` records `nextjs-default` or `amplify-gen2` in `req0.json`. Empty repo with no recorded stack refuses (exit 2). Off when `req0.json` has `"implement": false` |
| `req0 prove` | Ready + `fixtures/runtime.yaml` gate (exit 2). Also needs Build succeeded unless implement is off or the owner Ignored a failed Build. Runs compiled `derived/qa-plan.yaml` in a browser |

Pack resolution: current directory if it is `docs/requirements/<id>`, else the only pack under `docs/requirements/`, else the cockpit can create one.

## Compiler

- Implementation: [src/compile.ts](../src/compile.ts)
- Types: [src/types.ts](../src/types.ts)
- Pack I/O: [src/pack.ts](../src/pack.ts)
- HTTP: [src/server.ts](../src/server.ts), CLI: [src/cli.ts](../src/cli.ts)

Compile never calls a model. It writes `derived/jev-pack.json`, `derived/implement-brief.md`, and `derived/qa-plan.yaml` when the spec is valid, and applies persona blockers plus any cached `jev-run.json` and `proof-run.json`. `req0 check` and `POST /api/check-jev` call Jev; TypeSafe failures return a `JevRequestError` (cockpit 502) without dumping secrets. `req0 implement` and `POST /api/implement` launch an adapter only when Ready is Ready and `req0.json` does not set `"implement": false`. `--from-proof` / `{ fromProof: true }` is the same launch after a failed proof, using `derived/fix-from-proof-brief.md` and `derived/proof-report.md`. A review-only proof opens Review (`POST /api/proof-review`): accept those cases, or fix with an owner prompt. Empty repos also need a recorded stack (`req0.json`, `--stack=`, or `POST /api/stack`). `req0 prove` and `POST /api/prove` run the qa-plan when Ready, runtime.yaml parses, and either Build succeeded, implement is off, or the owner Ignored a failed Build (`POST /api/ignore-build`), then write `derived/proof-run.json` and `derived/proof-report.md`. Two Proves on the same spec hash with the same stuck cases is a cycle: Fix from proof is not the next action; Re-prove stays; Improve opens when the close is a spec or locked-seed edit. Tests: `npm test` (Vitest), including the golden pack and mock Jev / mock browser drivers.

Jev client: [src/jev.ts](../src/jev.ts). Live calls are `POST https://api.typesafe.ai/v1/systemone` with `Authorization: Bearer $TYPESAFE_API_KEY`. The body is one shared `state` (catalog, spec markdown, house standards, compact per-question items) plus named questions — TypeSafe’s default limit is 32k tokens per question, so Check must not copy the spec into every `std.*` item. TypeSafe 400/422 `detail` is the `JevRequestError` message (cockpit 502). Catalog emitter: [src/jev-pack.ts](../src/jev-pack.ts). Ready gate: [src/ready.ts](../src/ready.ts), thresholds in [src/gates.ts](../src/gates.ts). Ready opens from a named checklist (rules, mechanically confirmed contradictions, a rule or role with no use case), not the holistic `pack.agent-ready` noul. A Jev completeness score under 0.75 with no missing piece is a nit. Improve is one host-chosen move: a scope question when completeness is a Ready blocker and Out of scope gives named controls away, otherwise one grammar patch (or a hide-rule question when a Look-for already hides in the Outcome).

## Cockpit

Vanilla HTML/CSS/JS. Tokens: [cockpit/tokens.css](../cockpit/tokens.css). The requirement.md field is a bundled markdown editor (`cockpit/markdown-editor.js`, `npm run build:cockpit`): Preview by default, plus Edit and Split. Toolbar inserts markdown markers into the CodeMirror 6 source. The server serves `cockpit/` and `/api/state`, `/api/requirement` (PUT markdown), `/api/check-jev`, `/api/implement`, `/api/prove`, create endpoints, and polls `/api/state`.

File watch is best-effort and only on pack inputs (`requirement.md`, `fixtures/personas.yaml`, `fixtures/runtime.yaml`). Writes under `derived/` do not reschedule compile, and unchanged derived bytes are not rewritten (so Next/Vite/Tailwind mtimes stay still). Saves from the cockpit always recompile.

## Layers

- **Jev** — TypeSafe System One. Decision model: `noul`, `choice`, `score` on a `state`. Does not generate text. Authoring catalog frozen in [roadmap.md](roadmap.md). Live coaching needs `TYPESAFE_API_KEY`.
- **Coding agents** — portable `implement-brief.md` plus Cursor, GitHub Copilot CLI, Claude Code CLI, Codex CLI, and generic manual adapters ([src/implement.ts](../src/implement.ts), [src/stack.ts](../src/stack.ts)). The cockpit records the choice in `req0.json`. Default Implement starts `cursor agent`, `copilot -p`, `claude -p`, or `codex exec` with the brief. `--adapter=manual` does not start an agent. The brief lists pack files; Implement writes a `runtime.yaml` stub if missing. Recorded stacks: `nextjs-default` and `amplify-gen2`. Domain model must not require Cursor, Copilot, Claude, Codex, or AWS.
- **Proof** — compiled `qa-plan.yaml`, `fixtures/runtime.yaml`, Playwright driver, deterministic deny UI checks, Jev noul on allow outcomes. In-process observe/act using the existing TypeSafe client. Not a dependency on the `jev-browser` package. Screenshots are Milestone 5.

## Security baseline (when implementing product apps)

No production credentials in packs. Personas are test-only. Permission checks belong on the server, not only hidden buttons. Secrets via environment variables.
