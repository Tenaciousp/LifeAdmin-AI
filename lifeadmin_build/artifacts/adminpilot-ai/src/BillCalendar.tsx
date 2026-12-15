import { useState } from "react";
import { ChevronLeft, ChevronRight, CheckCircle2 } from "lucide-react";
import { monthGrid, datesByDay, shiftMonth } from "./lib/offline/bill-calendar.mjs";

const weekdays = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const tones: Record<string, string> = { Payment: "bg-violet-600", Renewal: "bg-teal-600", "Contract ends": "bg-amber-500", "Give notice by": "bg-red-600", "Follow-up": "bg-sky-600" };
const longDate = (date: string) => new Date(date + "T00:00:00").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric" });

export default function BillCalendar({ tasks, onMarkPaid, onEdit, today = new Date().toLocaleDateString("en-CA") }: { tasks: Record<string, any>[]; onMarkPaid: (task: Record<string, any>) => void; onEdit: (task: Record<string, any>) => void; today?: string }) {
  const [view, setView] = useState(() => ({ year: Number(today.slice(0, 4)), month: Number(today.slice(5, 7)) }));
  const [picked, setPicked] = useState(today);
  const byDay = datesByDay(tasks);
  const weeks = monthGrid(view.year, view.month);
  const title = new Date(Date.UTC(view.year, view.month - 1, 1)).toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const entries = byDay.get(picked) || [];
  const move = (by: number) => { const next = shiftMonth(view.year, view.month, by); setView(next); setPicked(`${next.year}-${String(next.month).padStart(2, "0")}-01`); };
  const nav = "flex h-11 w-11 items-center justify-center rounded-xl border border-slate-300 bg-white text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700";
  return <section aria-labelledby="bill-calendar-heading" className="rounded-2xl border border-violet-100 bg-white p-5 shadow-sm">
    <div className="flex items-center justify-between gap-2">
      <button type="button" className={nav} aria-label="Previous month" onClick={() => move(-1)}><ChevronLeft aria-hidden="true" size={22} /></button>
      <h2 id="bill-calendar-heading" className="text-xl font-bold" aria-live="polite">{title}</h2>
      <button type="button" className={nav} aria-label="Next month" onClick={() => move(1)}><ChevronRight aria-hidden="true" size={22} /></button>
    </div>
    <table className="mt-3 w-full table-fixed border-collapse text-center" aria-label={`Bill dates in ${title}`}>
      <thead><tr>{weekdays.map(day => <th key={day} scope="col" className="pb-1 text-sm font-semibold text-slate-600">{day}</th>)}</tr></thead>
      <tbody>{weeks.map((week, row) => <tr key={row}>{week.map((date, col) => {
        if (!date) return <td key={col} />;
        const items = byDay.get(date) || [];
        const label = `${longDate(date)}${items.length ? `, ${items.length} ${items.length === 1 ? "date" : "dates"}` : ""}`;
        return <td key={col} className="p-0.5"><button type="button" aria-label={label} aria-pressed={picked === date} onClick={() => setPicked(date)} className={"flex min-h-[44px] w-full flex-col items-center justify-center rounded-xl text-base focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700 " + (picked === date ? "bg-violet-700 font-bold text-white" : date === today ? "border-2 border-violet-700 font-bold text-violet-900" : "text-slate-900 hover:bg-slate-100")}>
          <span>{Number(date.slice(8))}</span>
          <span aria-hidden="true" className="flex h-2 gap-0.5">{items.slice(0, 3).map((item, i) => <span key={i} className={"h-1.5 w-1.5 rounded-full " + (picked === date ? "bg-white" : tones[item.kind] || "bg-slate-500")} />)}</span>
        </button></td>;
      })}</tr>)}</tbody>
    </table>
    <div className="mt-4 rounded-xl bg-slate-50 p-3" aria-live="polite">
      <h3 className="font-bold">{longDate(picked)}</h3>
      {!entries.length ? <p className="mt-1 text-slate-600">No bill dates on this day.</p> : <ul className="mt-2 space-y-2">{entries.map(entry => <li key={entry.task.id + entry.key} className="rounded-xl border border-slate-200 bg-white p-3">
        <p className="flex items-center gap-2 font-semibold"><span aria-hidden="true" className={"h-2.5 w-2.5 rounded-full " + (tones[entry.kind] || "bg-slate-500")} />{entry.kind}: {entry.task.title}</p>
        {entry.task.details?.amount && <p className="text-slate-600">{entry.task.details.amount}{entry.task.details.billing_frequency ? " · " + entry.task.details.billing_frequency : ""}</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {entry.kind === "Payment" && <button type="button" className="inline-flex min-h-[44px] items-center gap-2 rounded-xl bg-violet-700 px-4 py-2 font-semibold text-white" onClick={() => onMarkPaid(entry.task)}><CheckCircle2 aria-hidden="true" size={18} />Mark paid</button>}
          <button type="button" className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-800" onClick={() => onEdit(entry.task)}>Edit bill</button>
        </div>
      </li>)}</ul>}
    </div>
    <p className="mt-3 text-sm text-slate-600">Mark paid records today's date and moves the next payment on by the bill's frequency. Mark done is separate and closes the admin task.</p>
  </section>;
}
