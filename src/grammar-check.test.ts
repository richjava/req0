import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { compileMarkdown } from "./compile.js";
import { coverageGaps, foreignControls, grammarViolations } from "./grammar-check.js";
import type { SpecAst } from "./types.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const account: SpecAst = {
  requirementId: "01-account-and-roles",
  title: "Account and roles",
  optional: {
    "Out of scope":
      "Listings, applications, partnerships, statements, and payments belong to other packs.",
    Definitions: "Apply, Publish, Partnership, Revenue, Payments, and Statement are named controls.",
  },
  businessRules: [
    {
      id: "BR-002",
      title: "Unverified identity hides marketplace controls",
      statement: "An unverified identity must not see Apply.",
      observable: "Apply is absent or disabled for an unverified visitor.",
      line: 10,
    },
  ],
  useCases: [
    {
      id: "UC-001",
      title: "Visitor registers",
      actor: "Visitor",
      preconditions: "Not logged in",
      steps: ["Choose register-account"],
      outcome: "The email is confirmed.",
      line: 20,
    },
    {
      id: "UC-010",
      title: "Creator looks for marketplace",
      actor: "Creator",
      preconditions: "Logged in as a verified creator",
      steps: ["Look for Apply", "Look for Partnership", "Look for Revenue", "Look for Payments"],
      outcome: "Those controls are listed.",
      line: 30,
    },
    {
      id: "UC-011",
      title: "Visitor looks for Apply while unverified",
      actor: "Visitor",
      preconditions: "An unverified visitor is on the identity screen",
      steps: ["Look for Apply"],
      outcome: "Apply is absent or disabled.",
      line: 40,
    },
  ],
  matrix: {
    roles: ["Visitor", "Creator"],
    actions: [
      { id: "register-account", permissions: { Visitor: "allow", Creator: "deny" }, line: 50 },
      { id: "Apply", permissions: { Visitor: "deny", Creator: "allow" }, line: 51 },
      { id: "Publish", permissions: { Visitor: "deny", Creator: "allow" }, line: 52 },
      { id: "Partnership", permissions: { Visitor: "deny", Creator: "allow" }, line: 53 },
      { id: "Revenue", permissions: { Visitor: "deny", Creator: "allow" }, line: 54 },
      { id: "Payments", permissions: { Visitor: "deny", Creator: "allow" }, line: 55 },
      { id: "Statement", permissions: { Visitor: "deny", Creator: "allow" }, line: 56 },
    ],
  },
};

describe("grammarViolations", () => {
  it("does not treat a focused allow use case as a contradiction", () => {
    expect(grammarViolations(account).some((item) => item.specId === "UC-001")).toBe(false);
  });

  it("flags a Look-for of an allow cell with no hide rule", () => {
    const found = grammarViolations(account).find((item) => item.specId === "UC-010");
    expect(found?.kind).toBe("look-for-allow");
  });

  it("keeps a Look-for of allow when a hide rule matches the preconditions", () => {
    expect(grammarViolations(account).some((item) => item.specId === "UC-011")).toBe(false);
  });

  it("flags a Choose of a denied cell", () => {
    const spec: SpecAst = {
      ...account,
      useCases: [
        {
          id: "UC-020",
          title: "Visitor tries to publish",
          actor: "Visitor",
          preconditions: "Not logged in",
          steps: ["Choose Publish"],
          outcome: "Publish is not available.",
          line: 60,
        },
      ],
    };
    expect(grammarViolations(spec)[0]).toMatchObject({ specId: "UC-020", kind: "choose-denied" });
  });

  it("does not split a Creator opening the Developer profile on an allowed own-account screen", () => {
    const spec: SpecAst = {
      ...account,
      optional: {},
      useCases: [
        {
          id: "UC-003",
          title: "Creator opens Developer profile",
          actor: "Creator",
          preconditions: "Logged in as a verified creator",
          steps: ["Choose view-own-account"],
          outcome: "The Developer profile is shown.",
          line: 70,
        },
      ],
      matrix: {
        roles: ["Visitor", "Creator", "Developer"],
        actions: [
          {
            id: "view-own-account",
            permissions: { Visitor: "deny", Creator: "allow", Developer: "allow" },
            line: 80,
          },
        ],
      },
    };
    expect(grammarViolations(spec)).toEqual([]);
  });

  it("splits when the actor is denied opening the other role", () => {
    const spec: SpecAst = {
      ...account,
      optional: {},
      useCases: [
        {
          id: "UC-003",
          title: "Visitor opens Developer profile",
          actor: "Visitor",
          preconditions: "Not logged in",
          steps: ["Look for view-developer-profile"],
          outcome: "The Developer profile is shown.",
          line: 70,
        },
      ],
      matrix: {
        roles: ["Visitor", "Developer"],
        actions: [
          {
            id: "view-developer-profile",
            permissions: { Visitor: "deny", Developer: "allow" },
            line: 80,
          },
        ],
      },
    };
    expect(grammarViolations(spec)[0]).toMatchObject({ specId: "UC-003", kind: "outcome-role", split: true });
  });

  it("accepts the golden invoice hide use cases", async () => {
    const markdown = await readFile(
      path.join(repoRoot, "docs/requirements/invoice-approval/requirement.md"),
      "utf8",
    );
    const spec = compileMarkdown("invoice-approval", markdown).spec;
    expect(spec).not.toBeNull();
    expect(grammarViolations(spec!)).toEqual([]);
    expect(foreignControls(spec!)).toEqual([]);
  });
});

describe("coverageGaps", () => {
  it("names a business rule that has no use case", () => {
    const spec: SpecAst = {
      ...account,
      businessRules: [
        ...account.businessRules,
        {
          id: "BR-001",
          title: "Verified identity shows the developer profile",
          statement: "A verified creator must see the developer profile.",
          observable: "The developer profile is visible.",
          line: 12,
        },
      ],
    };
    expect(coverageGaps(spec).some((gap) => gap.specId === "BR-001")).toBe(true);
  });

  it("treats a matching approve rule and use case as covered", async () => {
    const markdown = await readFile(
      path.join(repoRoot, "docs/requirements/invoice-approval/requirement.md"),
      "utf8",
    );
    const spec = compileMarkdown("invoice-approval", markdown).spec;
    expect(coverageGaps(spec!)).toEqual([]);
  });
});

describe("foreignControls", () => {
  it("names controls this pack lists that Out of scope gives away", () => {
    const found = foreignControls(account).map((item) => item.label);
    expect(found).toEqual(expect.arrayContaining(["Apply", "Partnership", "Payments", "Statement"]));
  });
});
