# Cockpit

The Requirement Owner’s home. Launch with `npm start` or `req0 start` from the repo or a pack folder.

**One home, one scoreboard, one primary next action plus staged buttons on the selected stage.** Not a second IDE, not a cloud app. Spec and Ready stay separate checks: valid grammar is not ready to implement.

From the **product repo**, the cockpit opens on a **requirement list**: each row is an id, title, and the four meters. Click a row to enter that pack’s cockpit. Create a pack from the list. The logo and **All requirements** return to the list. Starting inside a pack folder opens that pack directly. This is a picker, not a portfolio: no merged pipelines.

## Layout (design system)

ClickUp-inspired product chrome — see [design-system.md](design-system.md).

- **Topbar** — pack name, how-this-is-going, primary next action (icon + label). The action hint is on hover, not beside the button. Favicons and `site.webmanifest` live with the other cockpit static files. The wordmark and **All requirements** go back to the list. The header CTA is hidden on the list.
- **Requirement list** — home when no pack is selected. Rows show Spec, Judgment, Implement (when owned), and QA meters. Create-pack lives here. Right-click a row for **Delete**; confirm, then the pack folder is removed.
- **Pipeline graph** — Start → Define → Implement → QA → End as labeled circles on a thin rail. Spec and Judgment hang under Define. Implement is omitted when `req0.json` sets `"implement": false`. Dots use existing status tokens (idle / draft / ok / bad / progress), not Jenkins green.
- **Stage workspace** — nested nav on the left (Define ▾ Spec, Judgment; Implement; QA) and content on the right. Define’s children start expanded. The chevron collapses Spec and Judgment; the Define row still opens the editor.

| Nav | Content |
| --- | --- |
| **Define** | `requirement.md` editor (Preview / Edit / Split). After **Create pack**, an in-stage description panel starts AI authoring. Authoring questions, Skip / Skip all, optional screenshot upload, and authoring Activity stay here. Improve patch review stays here. Agent questions for Improve also stay here: Continue / Stop in the workspace head, then the questionnaire. |
| **Spec** | Status bar (Valid / Drafting / Empty), required/optional `##` sections, purpose, present/missing/error, compile findings |
| **Judgment** | Status bar (Clear + noul / Blocked / Not yet), Check / Improve it, Ready findings. Clicking a finding opens Define and jumps in the editor. |
| **Implement** | Status bar, stage CTAs, then Activity. When the agent has questions, Questions / Activity tabs (Questions first and default). If there is no activity yet, the questionnaire is the main pane. Stop / Ignore / Reimplement. Stop uses the same secondary pill as Ignore, not status-bad red. No editor. |
| **QA** | Status bar, stage CTAs, then Activity. When a proof report exists, Activity / Report tabs (Activity first and default). Prove / Re-prove / Review (review-only) / Fix from proof (failed cases). No editor. |

Create-pack stays a Start gate. If the product repo has no coding choice yet, the cockpit asks whether the owner will write the code (Implement off) or use **Cursor**, **Copilot**, **Claude**, or **Codex**. Empty repos still need **Next.js default** or **Amplify Gen 2** when an agent will implement. That records `req0.json` (same as `--adapter=` and `--stack=`).

Display names are **Define / Implement / QA** and Judgment status **Clear**. File keys in `health.json` stay `spec` / `ready` / `build` / `proof`.

House standards live at the product repo (`docs/requirement-standards/pack.md` and `document.md`, or `req0.json` `"standards"`). Spec lists the extra optional headings those docs may use. After Check, most standards findings show on Judgment as nits. Pack completeness under 0.75 blocks Ready only when a rule or role still has no use case. They do not add a fifth meter.

## Health meters

A meter that is not born yet reads **Not yet**, never Fail. Graph badges use the same states with display labels.

| File key | Graph / nav | Meaning when set | Born in |
| --- | --- | --- | --- |
| `spec` | Spec (under Define) | Empty / Drafting / Valid (grammar only) | Milestone 1 |
| `ready` | Judgment (under Define) | Not yet / Blocked / **Clear**. After a current Jev run the badge shows pack noul when Clear (`Clear · 0.91`). When Blocked, the badge names the first failing check (`Blocked · BR-002`), not pack noul. Persona blockers do not need Jev. Jev scores need an API key. Saving `requirement.md` invalidates `jev-run` until Check. | Milestone 2 |
| `build` | Implement | Coding-agent run finished (not “app works”). Hidden when `implement` is false. | Milestone 3 |
| `proof` | QA | Browser QA vs the pack | Milestone 4 |

Never collapse these meanings. Never merge Spec and Ready into one meter.

Health is also a file: `derived/health.json` and `derived/status.md`. Git, CI (later), and the cockpit must agree.

## Pipeline

Start → Define → Implement → QA → End. Click a graph node to select that stage. The topbar repeats the **primary** action (leftmost forward action). Staged buttons live on the selected pane.

| Stage | Badge | Button | Enabled when |
| --- | --- | --- | --- |
| Spec | Empty / Drafting / Valid | none | compile is on save |
| Judgment | Not yet / Blocked / Clear + noul | **Check** if no current Jev; **Improve it** if Ready is blocked, a persona is missing, or a Prove cycle needs a spec/seed edit; hidden after Ready otherwise | Spec Valid; Check needs an API key (fail-closed) |
| Implement | Not yet / Planning / Implementing / Succeeded / Failed / Stale. The node is omitted when `req0.json` has `"implement": false` | **Implement** if never succeeded; **Reimplement** if succeeded or stale; **Ignore** if failed; **Stop** while Planning or Implementing | Ready is Ready (`ready.state === "ready"`), and a stack is recorded when the product repo is empty. Implement always **plans first** (Reads `docs/system.md`, writes `derived/implement-plan.md`). Schema questions use the same Continue / Skip as other agent questions. Coding starts after the plan is accepted. Stays running until the stream reports `result`, the process exits, the owner **Stop**s, 3 `ampx sandbox --once` deploys, or 20 minutes. A hung CLI after `result` is killed; that is still Build succeeded. **Ignore** asks whether implementation succeeded: Yes marks Build successful, No leaves it failed, and both unlock Prove |
| QA | Not yet until a run for this spec (and this build, when Implement is owned); else Passed / Failed / Needs review / Stale | **Prove** first time; **Re-prove** if a run exists or is stale | Ready, `runtime.yaml` parses, and either Build succeeded, implement is off, or the owner Ignored a failed Build |

Start lights when a pack exists (Create lives here if empty). End lights when QA passed.

Proof is stale if the spec hash changed, or — when Implement is owned — the latest succeeded build `at` differs from `proof-run.buildAt`. Same spec + new Reimplement ⇒ Re-prove. When implement is off, stale is spec-only. Each Prove also writes `derived/proof-report.md` — a human-readable case report for QA. `status.md` stays the scoreboard.

## Improve it vs Check vs Proof findings

- **Check** asks Jev to judge the spec. Jev does not write `requirement.md`.
- **Improve it** is one host-chosen move. Req0 decides the move; the agent does not. It walks the Judgment checklist in order: persona, then a scope question only when completeness is a Ready **blocker** and Out of scope gives named controls away, then one grammar repair, then an untestable rule, then a named coverage gap. A completeness noul with no missing piece does not start a questionnaire. The scope question writes `derived/agent-questions.json` (recommended option first) and does **not** launch a writer. A skip leaves that gap in Open questions and does not start a patch. After an answer, the next turn is one grammar patch that follows that constraint. If a Look-for of an allow cell already hides that control in the Outcome, Improve asks whether to keep the Look-for and state the hide in a business rule (recommended), change it to Choose, or deny the cell. The brief names one violation Req0 already found: a Choose of a denied action, a Look-for of an allowed action that no business rule hides for those preconditions, or an outcome screen for a different role. Choose phrases such as Forgot password map to the matrix action they name; they do not match on generic words like email. A verification rule that names a control absent for an unverified identity is a hide, not a contradiction. The agent may add the next `UC-NNN` only when the brief names a split or a coverage gap. Ready is the checklist, not `pack.agent-ready`: a rule under 0.75, a mechanically confirmed contradiction still above 0.15, or completeness under 0.75 **when a rule or role still has no use case**. A Jev completeness score around 0.49 with no missing piece in this pack is a nit, not a blocker. When those pass, Ready opens. A Jev contradiction around 0.53 on a mechanically clean use case is hidden from the writer and does not block. After **Accept**, Judgment is **Check** until the next Jev run. After Ready, Improve is hidden — leftover nits are not a second loop — except when two Proves in a row leave the same cases stuck and the close is a spec or locked-seed edit. Then Improve is the primary action, Re-prove stays available, and Fix from proof is not offered. Fix from proof cannot edit `requirement.md`. A locked seed vs empty-list close first writes `derived/agent-questions.json` (keep the empty-state and split the seed, recommended; keep the locked seed and drop the empty list; or custom). Empty-list includes "no … rows". A stuck empty-list case whose plan said not to change the product is Improve, not Wait. A plan that "does not edit `requirement.md`" is not a spec-edit. Skip leaves Open questions and does not start a writer. The patch brief quotes that case's preconditions, outcome, and the locked seed. A Fix from proof plan that said not to change the product is not a product-files change even if `buildAt` moved. Persona-missing may add `role@example.test` / `test-only-not-production`. On a question turn, **Accept** stays disabled while `requirement.md` differs from the snapshot; Reject restores it. On a patch turn the only write is `requirement.md`. If the writer exits and `requirement.md` still matches the snapshot, Req0 clears the snapshot and reports that the writer made no change — Accept does not wait. **Accept** is refused if the diff adds matrix talk. Then Check. Do not auto-Check. Product-app diffs stay out.
- **Proof findings** stay out of Improve it, except that stuck-cycle spec/seed close. If the harness missed a named enter or opened the wrong target, Req0 says so and does not suggest a product change.

## Reload contract

The cockpit **polls** `GET /api/state`. It must never open EventSource or any other request that does not finish. A browser refresh waits for in-flight requests; an unfinished stream hangs the tab forever. `GET /api/events` is retired and returns **410** immediately so leftover clients cannot pin a reload. Tests in `src/server.test.ts` enforce this.

## Interaction contract

1. Open the cockpit. If the product repo is empty and no stack is recorded, choose a stack first. From the product repo, pick a requirement from the list (or create one). From a pack folder, the graph + Define editor open for that pack.
2. Primary next action stays in the topbar.
3. Drill Spec / Judgment for structure vs Jev; Implement for the agent log; QA for Prove activity, and the report when one exists.
4. Confirm that action, or edit the spec on Define.
5. Compiler (or later Jev / agent / browser) updates health. The next action changes. The RO does not memorize CLI flags.

After Spec Valid, Judgment’s button is **Check**. Without `TYPESAFE_API_KEY` the click fails closed: Ready stays **Not yet**, and TypeSafe errors surface as a 502 with the server message (no secrets). A matrix role without a persona is a Ready blocker immediately; **Improve it** can add that persona without Jev. After a passing Jev run, primary becomes **Implement** — unless `req0.json` sets `"implement": false`, in which case primary is **Prove**. On an empty product repo with no stack, the cockpit does not open the graph until the owner picks **Next.js default** or **Amplify Gen 2** (same as writing `req0.json` or `req0 implement --stack=`). If Cursor (or Claude) is not logged in, Improve / Implement / Author **do not launch**. The cockpit shows a dialog with the terminal login command (`cursor agent login`, `claude auth login`). While the coding agent runs, Implement stays **Implementing**, primary is **Stop**, and Activity on Implement shows tools and messages from the agent stream. When the stream reports that the agent finished, Activity records that and Build succeeds even if the CLI process has not exited yet. If the agent writes `derived/agent-questions.json` and stops, primary becomes **Continue**, Implement (or Define, for Improve and authoring) opens automatically, and Build stays **Implementing** until the owner Continues or Stops. Answered Implement questions stay in that file and are included on later Implement and Fix from proof launches. Improve answers are only used for that resume; the next Improve it reads `requirement.md`. Authoring answers are used for that resume only; `requirement.md` is the memory after a writer pass. Prove writes a separate log on QA. The run also stops after 3 `ampx sandbox --once` deploys or 20 minutes. After the agent exits, Activity records that it finished. After Build succeeded, when implement is off, or after **Ignore** on a failed Build, primary is **Prove**. It stays disabled until `fixtures/runtime.yaml` parses; then it runs compiled `derived/qa-plan.yaml` in a browser. After Proof **failed**, primary is **Fix from proof** (Implement’s button stays **Reimplement**). That agent reads `derived/proof-report.md` plus the implement brief and must not edit `requirement.md`. After Proof **needs review** only, primary is **Review**: it explains why Jev is unsure (including when Prove scored page text for a downloaded file). The owner can **Accept and pass**, or **Fix it** with a prompt (prefilled when Req0 can see a close, such as an on-page confirmation). Re-prove stays available. **Improve it** stays Ready-only.

## Editing

The RO may edit in the cockpit or in the IDE. The editor lives only on **Define**. It defaults to **Preview** (rendered display), with **Edit** (source) and **Split**. A toolbar inserts markdown markers (bold, italic, heading H1–H6, lists, link) into the source — it does not rewrite the frozen grammar. Saving PUTs markdown and recompiles. A current Jev score becomes stale until Check. Spec section rows and Judgment findings switch to Define and jump to the matching heading, line, or spec ID. **Improve it** writes one host-chosen move (a scope question, or one named patch), then shows Accept/Reject on Define after a patch.

## Create

Empty pack folder: next action **Create this requirement** writes [requirement-template.md](requirement-template.md). From the requirement list: create bar asks for a kebab-case id only, writes the same template, then opens the new pack on Define.

The next step is **not** jumping into Business Rules. Define shows an in-stage **What should this requirement cover?** panel. **Start** launches AI authoring (`POST /api/author/start`). `req0 create` on the CLI stays template-only.

### AI authoring

The owner’s job is id + description + answers (and optional PNG/JPG/WebP in `context/`). Req0 compiles between writer turns, and auto-Checks with Jev when a TypeSafe key is set.

- **Quality bar:** with a TypeSafe key (or `REQ0_JEV=mock`), loop until Ready **Clear** (noul ≥ 0.75, zero blockers). Without a key, stop at Spec **Valid**. Ready may stay Not yet. Do not fake Jev.
- **File shape:** frozen grammar (`Overview`, `Business Rules`, `Use Cases`, `Roles & Permissions`, plus the optional headings in [grammar.md](grammar.md)). The starter template’s `## Description` headings are a human checklist, not compile input.
- **Questions:** in-stage on Define, not a chat and not a fifth meter. Recommended choice first (**Suggested**). **Something else** when the agent sets `allowCustom`. Per-question **Skip**, or **Skip all** for the round. Skip is not an answer — the agent must not assume.
- **Artifacts:** optional upload into the pack `context/` folder. The recorded agent **Read**s the file. No Req0 vision model, no M5 caption↔spec-ID linking.
- **Apply:** `requirement.md` updates live (no Accept/Reject). Improve it stays Ready-gated with Accept/Reject. It may add the next BR-/UC- ID only when the brief names a mixed-actor split. Authoring may assign the **first** IDs in the pack.
- **Stop** keeps the last `requirement.md`. Cap 8 rounds, then Judgment **Improve it** once Ready is blocked.
- Activity for authoring is `authorActivity` on Define. The cockpit still polls `GET /api/state`. `health.json` keys stay `spec` / `ready` / `build` / `proof`.
