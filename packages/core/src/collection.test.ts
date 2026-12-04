import { describe, expect, it } from "vitest";
import { parseAmountCents, parseCollectionCsv, COLLECTION_CSV_COLUMNS } from "./collection";
import { collectionRulesSchema, collectionStep, suspensionOf, type CollectionDebtState } from "./collection-rules";

const now = new Date("2026-12-04T15:00:00Z");
const today = "2026-12-04";
const rules = collectionRulesSchema.parse({});
const debt = (over: Partial<CollectionDebtState> = {}): CollectionDebtState => ({ status: "open", dueOn: today, sourceUpdatedAt: now, divergent: false, disputed: false, agreementPending: false, promisedOn: null, excluded: false, ...over });
const step = (over: Partial<CollectionDebtState>, attempts = 0) => collectionStep(debt(over), rules, now, today, attempts);

describe("collection schedule", () => {
  it("suspends paid, disputed, divergent, stale and excluded debts before any contact", () => {
    const cases: [Partial<CollectionDebtState>, string][] = [
      [{ status: "paid" }, "paid"], [{ status: "contested" }, "contested"], [{ disputed: true }, "contested"], [{ divergent: true }, "divergent"],
      [{ sourceUpdatedAt: new Date("2026-12-02T14:59:00Z") }, "stale"], [{ agreementPending: true }, "agreement"], [{ excluded: true }, "excluded"],
    ];
    for (const [over, reason] of cases) {
      expect(suspensionOf(debt(over), rules, now, today)).toBe(reason);
      expect(["message_preview", "voice_preview"]).not.toContain(step({ ...over, dueOn: "2026-11-01" })?.action);
    }
    expect(suspensionOf(debt({ sourceUpdatedAt: new Date("2026-12-02T15:00:00Z") }), rules, now, today)).toBeNull();
  });
  it("maps the six events", () => {
    expect(step({ dueOn: "2026-12-07" })).toMatchObject({ event: "before_due", action: "message_preview" });
    expect(step({ dueOn: "2026-12-08" })).toBeNull();
    expect(step({ dueOn: "2026-12-02" })).toBeNull();
    expect(step({ dueOn: "2026-12-01" })).toMatchObject({ event: "early_overdue" });
    expect(step({ dueOn: "2026-11-19" })).toMatchObject({ event: "persistent_overdue", action: "message_preview" });
    expect(step({ dueOn: "2026-11-19" }, 3)).toMatchObject({ event: "persistent_overdue", action: "human_task" });
    expect(step({ agreementPending: true })).toMatchObject({ event: "agreement_request", action: "consult_terms" });
    expect(step({ promisedOn: "2026-12-10" })).toMatchObject({ event: "payment_promise", action: "schedule_followup", scheduledOn: "2026-12-11" });
    expect(step({ status: "paid" })).toMatchObject({ event: "payment_or_dispute", action: "human_task" });
    expect(step({ promisedOn: "2026-12-03", dueOn: "2026-11-30" })).toMatchObject({ event: "early_overdue" });
  });
  it("honours parameters", () => {
    const voice = collectionRulesSchema.parse({ persistentOverdue: { channel: "voice", days: 10 }, beforeDue: { enabled: false } });
    expect(collectionStep(debt({ dueOn: "2026-11-20" }), voice, now, today, 0)).toMatchObject({ action: "voice_preview" });
    expect(collectionStep(debt({ dueOn: "2026-12-05" }), voice, now, today, 0)).toBeNull();
    expect(collectionRulesSchema.safeParse({ earlyOverdue: { days: 20 } }).success).toBe(false);
  });
});

describe("collection csv", () => {
  const header = COLLECTION_CSV_COLUMNS.join(",");
  const row = (ref: string, amount = "100.00", updated = "2026-12-04T10:00:00Z", link = "https://pay.example.com/a") => `${ref},Pessoa fictícia,+5531999990000,10/12/2026,${amount},aberto,${link},${updated}`;
  it("reads amounts without guessing", () => {
    expect(["100", "100,50", "1.234,56", "1234.56"].map(parseAmountCents)).toEqual([10000, 10050, 123456, 123456]);
    expect(["0", "-1", "1,2", "1.234", "R$ 1", ""].map(parseAmountCents)).toEqual([null, null, null, null, null, null]);
  });
  it("rejects invalid, duplicated and conflicting rows", () => {
    const rows = parseCollectionCsv([header, row("A"), row("A"), row("B"), row("B", "200.00"), row("C", "100.00", "2027-01-01T00:00:00Z"), row("D", "100.00", "2026-12-04T10:00:00Z", "http://pay.example.com")].join("\n"), now);
    expect(rows.map((r) => r.status)).toEqual(["new", "duplicate_file", "divergent", "divergent", "invalid", "invalid"]);
    expect(rows[0]?.data).toMatchObject({ dueOn: "2026-12-10", amountCents: 10000, status: "open" });
  });
});
