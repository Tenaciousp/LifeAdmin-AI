import { validDiaryDate } from "./diary.mjs";

const kinds = [["next_payment_date", "Payment"], ["renewal_date", "Renewal"], ["contract_expiry", "Contract ends"], ["notice_deadline", "Give notice by"], ["follow_up_date", "Follow-up"]];
const pad = value => String(value).padStart(2, "0");
const iso = (year, month, day) => `${year}-${pad(month)}-${pad(day)}`;
const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();

// Monday-first weeks for one month. Days outside the month are null so the grid stays 7 wide.
export function monthGrid(year, month) {
  const first = (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
  const cells = [...Array(first).fill(null), ...Array.from({ length: daysIn(year, month) }, (_, i) => iso(year, month, i + 1))];
  while (cells.length % 7) cells.push(null);
  return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7));
}

// Every saved date on active bills, grouped by day. Done bills are left out, as on Home.
export function datesByDay(tasks) {
  const days = new Map();
  for (const task of tasks) {
    if (task.status === "Done") continue;
    for (const [key, kind] of kinds) {
      const date = task.details?.[key];
      if (!validDiaryDate(date)) continue;
      if (!days.has(date)) days.set(date, []);
      days.get(date).push({ task, key, kind, date });
    }
  }
  return days;
}

export function shiftMonth(year, month, by) {
  const index = year * 12 + (month - 1) + by;
  return { year: Math.floor(index / 12), month: (index % 12) + 1 };
}

const stepMonths = { Monthly: 1, Quarterly: 3, "Six-monthly": 6, Yearly: 12 };
const stepDays = { Weekly: 7, Fortnightly: 14, "Four-weekly": 28 };

// The payment after `date` for a bill frequency; month steps keep the day, clamped to month end.
export function nextPaymentAfter(date, frequency) {
  if (!validDiaryDate(date)) return null;
  const [year, month, day] = date.split("-").map(Number);
  if (stepDays[frequency]) return new Date(Date.UTC(year, month - 1, day + stepDays[frequency])).toISOString().slice(0, 10);
  if (stepMonths[frequency]) { const next = shiftMonth(year, month, stepMonths[frequency]); return iso(next.year, next.month, Math.min(day, daysIn(next.year, next.month))); }
  return null;
}

// Records a payment as text-only details (backup-compatible) and moves the due date on.
// Mark paid never changes the admin status; Mark done stays a separate choice.
export function markPaid(details, paidOn) {
  if (!validDiaryDate(paidOn)) throw new Error("Choose a valid payment date.");
  const history = String(details?.payment_history || "").split(",").filter(validDiaryDate);
  const next = { ...details, last_paid_date: paidOn, payment_history: [paidOn, ...history.filter(day => day !== paidOn)].slice(0, 24).join(",") };
  const due = details?.next_payment_date;
  if (validDiaryDate(due)) {
    let moved = nextPaymentAfter(due, details.billing_frequency);
    while (moved && moved <= paidOn && moved < "2199-01-01") moved = nextPaymentAfter(moved, details.billing_frequency);
    if (moved) next.next_payment_date = moved;
  }
  return next;
}
