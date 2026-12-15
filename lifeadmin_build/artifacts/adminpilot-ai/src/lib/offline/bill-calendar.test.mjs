import { test } from "node:test";
import assert from "node:assert/strict";
import { monthGrid, datesByDay, shiftMonth, nextPaymentAfter, markPaid } from "./bill-calendar.mjs";

test("month grids start on Monday and pad to whole weeks", () => {
  const dec = monthGrid(2026, 12);
  assert.deepEqual(dec[0], ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06", "2026-12-07"].map((d, i) => i < 1 ? null : d).slice(0, 1).concat(["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-05", "2026-12-06"]));
  assert.equal(dec.flat().filter(Boolean).length, 31);
  assert.ok(dec.every(week => week.length === 7));
  assert.equal(monthGrid(2027, 2).flat().filter(Boolean).length, 28);
  assert.deepEqual(shiftMonth(2026, 12, 1), { year: 2027, month: 1 });
  assert.deepEqual(shiftMonth(2027, 1, -1), { year: 2026, month: 12 });
});

test("calendar days list dates of active bills only", () => {
  const days = datesByDay([
    { id: "a", title: "A", status: "Open", details: { next_payment_date: "2026-12-18", renewal_date: "2026-12-18", follow_up_date: "bad" } },
    { id: "b", title: "B", status: "Done", details: { next_payment_date: "2026-12-18" } },
  ]);
  assert.deepEqual(days.get("2026-12-18").map(entry => entry.kind), ["Payment", "Renewal"]);
  assert.equal(days.size, 1);
});

test("next payment steps by frequency and clamps month ends", () => {
  assert.equal(nextPaymentAfter("2027-01-31", "Monthly"), "2027-02-28");
  assert.equal(nextPaymentAfter("2026-12-28", "Weekly"), "2027-01-04");
  assert.equal(nextPaymentAfter("2026-11-30", "Quarterly"), "2027-02-28");
  assert.equal(nextPaymentAfter("2026-12-01", "Yearly"), "2027-12-01");
  assert.equal(nextPaymentAfter("2026-12-01", "Not sure"), null);
});

test("mark paid records history as text and moves the due date past the paid day", () => {
  const paid = markPaid({ next_payment_date: "2026-11-05", billing_frequency: "Monthly", amount: "10", payment_history: "2026-10-05" }, "2026-12-15");
  assert.equal(paid.last_paid_date, "2026-12-15");
  assert.equal(paid.payment_history, "2026-12-15,2026-10-05");
  assert.equal(paid.next_payment_date, "2027-01-05");
  assert.ok(Object.values(paid).every(value => typeof value === "string"));
  const unknown = markPaid({ next_payment_date: "2026-12-20", billing_frequency: "Not sure" }, "2026-12-15");
  assert.equal(unknown.next_payment_date, "2026-12-20");
  assert.throws(() => markPaid({}, "15/12/2026"));
});
