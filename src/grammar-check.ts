import type { BusinessRule, SpecAst, UseCase } from "./types.js";

export const CONTRADICTION_TRUE =
  "A step Chooses an action that actor's cell denies, or Looks for a control whose cell is allow and no business rule in this pack states that the control is absent under this use case's preconditions.";

export const CONTRADICTION_FALSE =
  "Every Choose is an allow, every Look-for is a deny or a hide that rule states, and the outcome is that actor's screen. A use case that does not mention the actor's other allow cells is false.";

export type GrammarViolationKind = "choose-denied" | "look-for-allow" | "outcome-role";

export type GrammarViolation = {
  specId: string;
  kind: GrammarViolationKind;
  message: string;
  control?: string;
  split?: boolean;
};

export type NamedControl = {
  id: string;
  label: string;
};

export type CoverageGap = {
  specId: string;
  kind: "rule-without-use-case" | "role-without-use-case";
  message: string;
};

const STEP_CHOOSE = /^Choose\s+(.+)$/i;
const STEP_LOOK = /^Look for\s+(.+)$/i;
const HIDE_LANGUAGE = /\b(absent|disabled|not available|hidden|must not|cannot|may not)\b/i;
const TOKEN_STOP = new Set([
  "the",
  "a",
  "an",
  "is",
  "in",
  "of",
  "for",
  "and",
  "or",
  "to",
  "as",
  "on",
  "at",
  "by",
  "be",
  "this",
  "that",
  "their",
  "they",
  "them",
  "with",
  "from",
  "not",
  "must",
  "may",
  "only",
  "when",
  "whose",
  "which",
  "while",
  "using",
  "logged",
  "persona",
  "exists",
  "visible",
  "unpaid",
  "present",
  "available",
  "control",
  "cannot",
  "tries",
  "other",
  "pack",
  "packs",
  "scope",
  "related",
  "identity",
  "identities",
  "shows",
  "shown",
  "visible",
  "see",
  "sees",
]);
const GLOSSARY_STOP = new Set([
  "Tests",
  "Each",
  "This",
  "When",
  "While",
  "After",
  "Before",
  "Role",
  "Status",
  "None",
  "True",
  "False",
  "Overview",
  "Entities",
  "Definitions",
]);

export function coverageGaps(spec: SpecAst): CoverageGap[] {
  const gaps: CoverageGap[] = [];
  for (const rule of spec.businessRules) {
    if (spec.useCases.some((useCase) => coversRule(spec, rule, useCase))) continue;
    gaps.push({
      specId: rule.id,
      kind: "rule-without-use-case",
      message: `${rule.id} has no use case.`,
    });
  }
  for (const role of spec.matrix.roles) {
    if (spec.useCases.some((useCase) => useCase.actor === role)) continue;
    gaps.push({
      specId: role,
      kind: "role-without-use-case",
      message: `Role ${role} has no use case.`,
    });
  }
  return gaps;
}

export function grammarViolations(spec: SpecAst): GrammarViolation[] {
  const found: GrammarViolation[] = [];
  for (const useCase of spec.useCases) {
    const violation = useCaseViolation(spec, useCase);
    if (violation) found.push(violation);
  }
  return found;
}

export function useCaseViolation(spec: SpecAst, useCase: UseCase): GrammarViolation | null {
  for (const step of controlSteps(useCase)) {
    const action = bestAction(spec, step.control);
    if (!action) continue;
    const cell = action.permissions[useCase.actor];
    if (step.kind === "choose" && cell === "deny") {
      return {
        specId: useCase.id,
        kind: "choose-denied",
        control: action.id,
        message: `${useCase.id} Chooses ${action.id}, which ${useCase.actor}'s matrix cell denies.`,
      };
    }
    if (step.kind === "look-for" && cell === "allow" && !ruleHidesControl(spec, useCase, step.control, action.id)) {
      return {
        specId: useCase.id,
        kind: "look-for-allow",
        control: action.id,
        message: `${useCase.id} Looks for ${action.id}, which ${useCase.actor}'s matrix cell allows, and no business rule states that control is absent under these preconditions.`,
      };
    }
  }
  const otherRole = outcomeOtherRole(spec, useCase);
  if (otherRole) {
    return {
      specId: useCase.id,
      kind: "outcome-role",
      split: true,
      message: `${useCase.id} is a ${useCase.actor} use case whose outcome is a ${otherRole} screen.`,
    };
  }
  return null;
}

export function foreignControls(spec: SpecAst): NamedControl[] {
  const hay = `${spec.optional["Out of scope"] ?? ""}\n${spec.optional["Related Requirements"] ?? ""}`.trim();
  if (!hay) return [];
  const hayTokens = tokens(hay);
  const packTokens = new Set(tokens(`${spec.requirementId} ${spec.title}`));
  const found: NamedControl[] = [];
  const seen = new Set<string>();
  for (const named of namedControls(spec)) {
    const key = named.label.toLowerCase();
    if (seen.has(key)) continue;
    const labelTokens = tokens(named.label).filter((token) => !packTokens.has(token));
    if (labelTokens.length === 0) continue;
    if (!labelTokens.some((token) => hayTokens.some((other) => relatedToken(token, other)))) continue;
    seen.add(key);
    found.push(named);
  }
  return found;
}

export function namedControls(spec: SpecAst): NamedControl[] {
  const items: NamedControl[] = spec.matrix.actions.map((action) => ({
    id: action.id,
    label: displayAction(action.id),
  }));
  const glossary = `${spec.optional.Definitions ?? ""}\n${spec.optional.Entities ?? ""}`;
  const caps = glossary.match(/\b[A-Z][A-Za-z]{3,}\b/g) ?? [];
  for (const label of caps) {
    if (GLOSSARY_STOP.has(label)) continue;
    if (spec.matrix.roles.includes(label)) continue;
    if (items.some((item) => item.label.toLowerCase() === label.toLowerCase())) continue;
    items.push({ id: label.toLowerCase(), label });
  }
  return items;
}

export function scopeGiveaway(spec: SpecAst, controls: NamedControl[]): string {
  const hay = `${spec.optional["Out of scope"] ?? ""}\n${spec.optional["Related Requirements"] ?? ""}`;
  const matched = tokens(hay).filter((token) =>
    controls.some((control) => tokens(control.label).some((label) => relatedToken(token, label))),
  );
  const unique = [...new Set(matched)];
  if (unique.length === 0) return "those behaviours";
  return unique.join(", ");
}

function controlSteps(useCase: UseCase): { kind: "choose" | "look-for"; control: string }[] {
  const steps: { kind: "choose" | "look-for"; control: string }[] = [];
  for (const step of useCase.steps) {
    const look = step.match(STEP_LOOK);
    if (look?.[1]) {
      steps.push({ kind: "look-for", control: look[1].trim() });
      continue;
    }
    const choose = step.match(STEP_CHOOSE);
    if (choose?.[1]) steps.push({ kind: "choose", control: choose[1].trim() });
  }
  return steps;
}

function bestAction(spec: SpecAst, control: string): SpecAst["matrix"]["actions"][number] | null {
  let best: SpecAst["matrix"]["actions"][number] | null = null;
  let score = 0;
  for (const action of spec.matrix.actions) {
    const next = actionScore(control, action.id);
    if (next > score) {
      score = next;
      best = action;
    }
  }
  return score > 0 ? best : null;
}

function actionScore(control: string, actionId: string): number {
  const stepTokens = normalize(control).split(" ").filter(Boolean);
  const idTokens = normalize(actionId).split(" ").filter(Boolean);
  if (stepTokens.length === 0 || idTokens.length === 0) return 0;
  if (stepTokens.join(" ") === idTokens.join(" ")) return 3;
  if (idTokens.every((token) => stepTokens.includes(token)) || stepTokens.every((token) => idTokens.includes(token))) {
    return 2;
  }
  if (
    idTokens.some((token) => token.length >= 4 && stepTokens.includes(token)) ||
    stepTokens.some((token) => token.length >= 4 && idTokens.includes(token))
  ) {
    return 1;
  }
  return 0;
}

function ruleHidesControl(spec: SpecAst, useCase: UseCase, control: string, actionId: string): boolean {
  return spec.businessRules.some((rule) => {
    if (!mentionsControl(rule, control, actionId)) return false;
    if (!HIDE_LANGUAGE.test(`${rule.statement} ${rule.observable}`)) return false;
    const situation = distinctiveTokens(`${useCase.title} ${useCase.preconditions}`, spec);
    const ruleTokens = distinctiveTokens(`${rule.title} ${rule.statement}`, spec);
    return overlapCount(situation, ruleTokens) >= 2;
  });
}

function mentionsControl(rule: BusinessRule, control: string, actionId: string): boolean {
  const hay = normalize(`${rule.title} ${rule.statement} ${rule.observable}`);
  const names = [control, actionId, displayAction(actionId)];
  return names.some((name) => {
    const needle = normalize(name);
    if (!needle) return false;
    if (hay.includes(needle)) return true;
    const first = needle.split(" ").find((token) => token.length >= 4);
    return Boolean(first && hay.includes(first));
  });
}

function outcomeOtherRole(spec: SpecAst, useCase: UseCase): string | null {
  const outcome = useCase.outcome;
  if (!/\b(profile|dashboard|home|screen)\b/i.test(outcome)) return null;
  for (const role of spec.matrix.roles) {
    if (role === useCase.actor) continue;
    const pattern = new RegExp(`\\b${escapeRegExp(role)}\\b`);
    if (!pattern.test(outcome)) continue;
    if (!actorDeniedOpeningRole(spec, useCase.actor, role)) continue;
    return role;
  }
  return null;
}

function actorDeniedOpeningRole(spec: SpecAst, actor: string, role: string): boolean {
  const roleNorm = normalize(role);
  return spec.matrix.actions.some((action) => {
    if (action.permissions[actor] !== "deny") return false;
    const id = normalize(action.id);
    return id.includes(roleNorm);
  });
}

function coversRule(spec: SpecAst, rule: BusinessRule, useCase: UseCase): boolean {
  if (normalize(rule.title) && normalize(rule.title) === normalize(useCase.title)) return true;
  const observableTokens = distinctiveTokens(rule.observable, spec);
  const stepTokens = distinctiveTokens(useCase.steps.join(" "), spec);
  if (tokenSetsRelated(observableTokens, stepTokens)) return true;
  const ruleTokens = distinctiveTokens(`${rule.title} ${rule.statement} ${rule.observable}`, spec);
  const useCaseTokens = distinctiveTokens(
    `${useCase.title} ${useCase.preconditions} ${useCase.steps.join(" ")} ${useCase.outcome}`,
    spec,
  );
  let related = 0;
  for (const token of ruleTokens) {
    if ([...useCaseTokens].some((other) => token === other || relatedToken(token, other))) related += 1;
  }
  return related >= 2;
}

function tokenSetsRelated(left: Set<string>, right: Set<string>): boolean {
  for (const token of left) {
    if ([...right].some((other) => token === other || relatedToken(token, other))) return true;
  }
  return false;
}

function distinctiveTokens(text: string, spec: SpecAst): Set<string> {
  const roles = new Set(spec.matrix.roles.map((role) => role.toLowerCase()));
  return new Set(
    tokens(text).filter((token) => !TOKEN_STOP.has(token) && !roles.has(token)),
  );
}

function overlapCount(left: Set<string>, right: Set<string>): number {
  let count = 0;
  for (const token of left) {
    if (right.has(token)) count += 1;
  }
  return count;
}

function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token.length >= 4);
}

function relatedToken(left: string, right: string): boolean {
  if (left === right) return true;
  if (left.length >= 4 && right.includes(left)) return true;
  if (right.length >= 4 && left.includes(right)) return true;
  const a = canonicalToken(left);
  const b = canonicalToken(right);
  return a.length >= 4 && a === b;
}

function canonicalToken(token: string): string {
  const aliases: Record<string, string> = {
    apply: "applic",
    application: "applic",
    applications: "applic",
    publish: "publish",
    publishing: "publish",
  };
  if (aliases[token]) return aliases[token];
  return token.replace(/s$/, "");
}

function displayAction(id: string): string {
  return id
    .split(/[-_]/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
