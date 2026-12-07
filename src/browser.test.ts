import { describe, expect, it } from "vitest";
import {
  allowActions,
  controlPendingName,
  enterFromChooseStep,
  optionMatches,
  pickOpenTarget,
  selectWantedLabel,
} from "./browser.js";

const invoices = [
  { index: 0, name: "INV-FIN-001 Northwind Supplies · Finance Approver: Finance Manager" },
  { index: 1, name: "INV-FIN-002 Contoso Office · Finance No approver assigned" },
  { index: 2, name: "INV-OPS-001 Fabrikam Logistics · Operations Approver: Operations Manager" },
];

const tickets = [
  { index: 0, name: "TCK-1 Billing · Acme Assignee: Pat Lee" },
  { index: 1, name: "TCK-2 Billing · Acme No assignee" },
  { index: 2, name: "TCK-3 Support · North No assignee" },
];

describe("pickOpenTarget", () => {
  it("uses the invoice-named list as one pack fixture, not Req0 domain", () => {
    expect(
      pickOpenTarget(
        invoices,
        "Open the invoice",
        "The admin is logged in. An unpaid Finance invoice has no assignedApprover. A Finance manager and an Operations manager exist.",
      )?.name,
    ).toMatch(/INV-FIN-002/);
    expect(
      pickOpenTarget(
        invoices,
        "Open the Operations invoice",
        "The Manager persona (Finance) is logged in. An unpaid Operations invoice is visible.",
      )?.name,
    ).toMatch(/INV-OPS-001/);
    expect(
      pickOpenTarget(
        invoices,
        "Open the invoice",
        "The Manager persona (Finance) is logged in. An unpaid Finance invoice exists with this manager as assignedApprover.",
      )?.name,
    ).toMatch(/INV-FIN-001/);
  });

  it("picks by step + preconditions on a different domain list", () => {
    expect(
      pickOpenTarget(
        tickets,
        "Open the ticket",
        "The clerk is logged in. A billing ticket has no assignee. A support owner exists.",
      )?.name,
    ).toMatch(/TCK-2/);
    expect(
      pickOpenTarget(
        tickets,
        "Open the Support ticket",
        "The clerk is logged in. A support ticket is visible.",
      )?.name,
    ).toMatch(/TCK-3/);
  });

  it("does not treat a list Open as a record pick", () => {
    expect(pickOpenTarget(tickets, "Open the tickets list", "The clerk is logged in.")).toBeUndefined();
  });

  it("uses assigned-approver list text when invoice numbers are not in the spec", () => {
    const awsRows = [
      { index: 0, name: "FIN-001 Acme Supplies Finance Approver: Finance Manager" },
      { index: 1, name: "FIN-002 Northwind Paper Finance No approver assigned" },
      { index: 2, name: "OPS-001 Field Services Co Operations No approver assigned" },
    ];
    expect(
      pickOpenTarget(
        awsRows,
        "Open the invoice",
        "The Manager persona (Finance, manager@example.test) is logged in. An unpaid Finance invoice exists with this manager as assignedApprover.",
      )?.name,
    ).toMatch(/FIN-001/);
    expect(
      pickOpenTarget(
        awsRows,
        "Open the invoice",
        "The Admin persona is logged in. An unpaid Finance invoice has no assignedApprover.",
      )?.name,
    ).toMatch(/FIN-002/);
  });
});

describe("optionMatches", () => {
  it("matches Select labels by words, not a product field", () => {
    expect(optionMatches("Finance Manager (manager@example.test)", "Finance manager")).toBe(true);
    expect(optionMatches("Pat Lee (pat@example.test)", "Pat Lee")).toBe(true);
    expect(optionMatches("Operations Manager (ops-manager@example.test)", "Finance manager")).toBe(
      false,
    );
    expect(
      optionMatches(
        "Finance Manager (manager@example.test)",
        "Finance manager in the manager select",
      ),
    ).toBe(true);
  });
});

describe("selectWantedLabel", () => {
  it("strips the control location so the option can match", () => {
    expect(selectWantedLabel("Select the Finance manager in the manager select")).toBe(
      "Finance manager",
    );
    expect(selectWantedLabel("Select the Finance manager")).toBe("Finance manager");
  });
});

describe("allowActions enter-then-click", () => {
  it("fills the reason field, then clicks the full Choose button name", () => {
    const step = "Choose Dispute payment and enter a reason.";
    expect(enterFromChooseStep(step)).toEqual({ keys: ["reason"], value: "A reason" });
    expect(
      allowActions({
        kind: "allow",
        control: "Dispute payment and enter a reason.",
        steps: [step],
      }),
    ).toEqual([
      { type: "fill", keys: ["reason"], value: "A reason" },
      { type: "click", control: "Dispute payment and enter a reason." },
    ]);
  });

  it("fills the expiry field, then clicks the full Choose button name", () => {
    const step = "Choose Propose extension and enter a new expiry.";
    expect(enterFromChooseStep(step)).toMatchObject({
      keys: expect.arrayContaining(["expiry"]),
      value: "2027-06-01T09:00",
    });
    expect(
      allowActions({
        kind: "allow",
        control: "Propose extension and enter a new expiry.",
        steps: [step],
      }),
    ).toEqual([
      { type: "fill", keys: ["expiry"], value: "2027-06-01T09:00" },
      { type: "click", control: "Propose extension and enter a new expiry." },
    ]);
  });

  it("only clicks a Choose step with no enter clause", () => {
    expect(
      allowActions({
        kind: "allow",
        control: "Approve",
        steps: ["Open the invoice", "Choose Approve"],
      }),
    ).toEqual([{ type: "click", control: "Approve" }]);
  });

  it("does not type on a Look-for deny case", () => {
    expect(enterFromChooseStep("Look for Dispute payment and enter a reason.")).toBeNull();
    expect(
      allowActions({
        kind: "deny",
        control: "Dispute payment and enter a reason.",
        steps: ["Look for Dispute payment and enter a reason."],
      }),
    ).toEqual([]);
  });

  it("uses a named amount from the enter clause", () => {
    expect(enterFromChooseStep("Choose Record payment and enter NZD 400")).toEqual({
      keys: ["amount"],
      value: "NZD 400",
    });
  });
});

describe("controlPendingName", () => {
  it("derives the in-progress button from the control label", () => {
    expect(controlPendingName("Approve")).toBe("Approving");
    expect(controlPendingName("Assign approver")).toBe("Assigning");
  });
});
