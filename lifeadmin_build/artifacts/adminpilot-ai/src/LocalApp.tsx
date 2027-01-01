import BillPhotoReview from "./BillPhotoReview";
import BillPhotoIntake from "./BillPhotoIntake";
import type { IntakeFields } from "./lib/offline/bill-intake.mjs";
import { applyReviewedBill, preserveReviewedFieldsOnInitialClassification } from "./lib/offline/bill-intake.mjs";
import { savedPlanEmail } from "./lib/offline/plan-email.mjs";
import { useEffect, useRef, useState } from "react";
import { Copy, Sparkles, Car, CalendarDays, CircleHelp, CreditCard, Droplets, FileText, Home, MoreHorizontal, ReceiptText, Shield, Tv, Users, Wifi, Zap } from "lucide-react";
import { ukProviderPresets } from "./lib/offline/uk-providers.mjs";
import { groupIcons, groupTones, groupForTask } from "./lib/categoryStyle";
import { showTabFor, TAB_EVENT, tabs } from "./lib/tabs";
import type { Tab } from "./lib/tabs";
import { billCategory, fieldsFor, goalsFor } from "./lib/offline/bill-types.mjs";
import { billGroups, billTypeForSuggestion, groupForCategory, resolveBillType } from "./lib/offline/bill-picker.mjs";
import { catalog, suggest } from "./lib/offline/domain.mjs";
import { exportDeviceBackup, chooseDeviceBackup, isNativeDevice, copyDeviceText } from "./lib/offline/device-files.mjs";
import { openDeviceStore } from "./lib/offline/device-store.mjs";
import { generateAndSaveLocalPlan, missingDetails, planTextForCopy } from "./lib/offline/plans.mjs";
import AiHandoff from "./AiHandoff";
import { EmptyState, LoadingSpinner } from "./Feedback";
import BillOverview from "./BillOverview";
import BillHelp from "./BillHelp";
import SavedResults from "./SavedResults";
import PlanResultSummary from "./PlanResultSummary";
import LinkifiedText from "./LinkifiedText";
import EmailDraftButton from "./EmailDraftButton";
import LiveComparisonResult from "./LiveComparisonResult";
import { initialWorkflow, workflowResult } from "./lib/offline/bill-workflow.mjs";
import type { WorkflowDraft } from "./lib/offline/bill-workflow.mjs";
import { recurringCost, money, sortBills, nextBillDate } from "./lib/offline/bill-overview.mjs";
import DiaryPanel from "./DiaryPanel";
import BillCalendar from "./BillCalendar";
import { markPaid } from "./lib/offline/bill-calendar.mjs";
import { diaryDates, validDiaryDate } from "./lib/offline/diary.mjs";
import type { MessageDraft } from "./lib/offline/storage.mjs";

type RecordData = { id: string; title: string; [key: string]: any };
type Snapshot = { tasks: RecordData[]; plans: RecordData[] };
const catalogue = catalog();
const button = "max-w-full min-h-[44px] rounded-xl bg-violet-700 px-[16px] py-2 font-semibold text-white hover:bg-violet-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 disabled:opacity-50";
// Date controls also disable native appearance: iOS otherwise forces content-box sizing.
const input = "box-border min-w-0 max-w-full min-h-[44px] w-full rounded-xl border border-slate-300 bg-white px-[12px] py-2 text-slate-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700";

export default function LocalApp() {
  const store = useRef<any>(null);
  const running = useRef(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>({ tasks: [], plans: [] });
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [retry, setRetry] = useState(0);
  const [search, setSearch] = useState("");
  const [match, setMatch] = useState<any>(null);
  const [category, setCategory] = useState("");
  const [goal, setGoal] = useState("");
  const [details, setDetails] = useState<Record<string, string>>({});
  const [title, setTitle] = useState("");
  const [notes, setNotes] = useState("");
  const [editing, setEditing] = useState<string | null>(null);
  const [returnToHelp, setReturnToHelp] = useState<string | null>(null);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [intakeReviewOpen, setIntakeReviewOpen] = useState(false);
  const [photoCandidates, setPhotoCandidates] = useState<IntakeFields | null>(null);
  // One-shot provenance for a confirmed photo review on a new, untyped bill.
  const reviewedUnclassifiedDraft = useRef<Record<string, string> | null>(null);
  const [entryOpen, setEntryOpen] = useState(true);
  const [entryDirty, setEntryDirty] = useState(false);
  const [entryFocus, setEntryFocus] = useState(0);
  useEffect(() => {
    if (entryFocus > 0 && entryOpen) {
      showTabFor("bill-entry");
      document.getElementById("bill-entry-heading")?.focus();
      document.getElementById("bill-entry")?.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }, [entryFocus]);
  const [selected, setSelected] = useState<RecordData | null>(null);
  const [draftEdit, setDraftEdit] = useState<{ subject: string; body: string; expected: MessageDraft } | null>(null);
  const [messageEditError, setMessageEditError] = useState<{ subject?: string; body?: string }>({});
  const [aiPrompt, setAiPrompt] = useState<string | null>(null);
  const [mode, setMode] = useState("full");
  const [backups, setBackups] = useState(false);
  const [billFilter, setBillFilter] = useState("active");
  const [billSearch, setBillSearch] = useState("");
  const [billSort, setBillSort] = useState("next_date");
  const [resultQuery, setResultQuery] = useState("");
  const [resultBill, setResultBill] = useState("");
  const [resultKind, setResultKind] = useState("");
  const [helpId, setHelpId] = useState<string | null>(null);
  const [helpSession, setHelpSession] = useState(0);
  const helpDirty = useRef(false);
  const helpTask = snapshot.tasks.find(task => task.id === helpId);
  const resultTask = snapshot.tasks.find(task => task.id === selected?.task_id);
  const selectedEmail = savedPlanEmail(selected);
  const structuredAiPlan = selected?.workflow_output === "plan" && selected?.source !== "local" && String(selected?.content || "").trim();
  useEffect(() => { if (selected) { showTabFor("local-plan-heading"); document.getElementById("local-plan-heading")?.focus(); } }, [selected?.id]);
  useEffect(() => { setDraftEdit(null); }, [selected?.id]);
  useEffect(() => { setAiPrompt(null); }, [selected?.id]);
  const handoffOpen = aiPrompt !== null;
  useEffect(() => { if (handoffOpen) { showTabFor("local-ai-heading"); document.getElementById("local-ai-heading")?.focus(); } }, [handoffOpen]);

  useEffect(() => {
    let active = true;
    let connection: any;
    setReady(false);
    setError("");
    (async () => {
      try {
        connection = await openDeviceStore();
        const data = await connection.read();
        if (!active) { connection.close(); return; }
        store.current = connection;
        setSnapshot(data);
        setEntryOpen(data.tasks.length === 0);
        setReady(true);
      } catch (failure) {
        connection?.close();
        if (active) setError(failure instanceof Error ? failure.message : "Device storage is unavailable.");
      }
    })();
    return () => { active = false; connection?.close(); store.current = null; };
  }, [retry]);

  async function run(action: () => Promise<void>): Promise<boolean> {
    if (running.current || !ready) return false;
    running.current = true;
    setBusy(true);
    setError("");
    setMessage("");
    try { await action(); setSnapshot(await store.current.read()); return true; }
    catch (failure) {
      if ((failure as { code?: string })?.code === "cancelled") setMessage("Backup action cancelled. Existing records are unchanged.");
      else setError(failure instanceof Error ? failure.message : "Unable to save changes. Please retry.");
      return false;
    }
    finally { running.current = false; setBusy(false); }
  }

  const categoryObj = catalogue.categories.find((item: any) => item.id === category);
  const availableGoals = goalsFor(category);
  const goalObj = availableGoals.find((item: any) => item.id === goal);
  const fields: any[] = fieldsFor(category, goal, details);
  const selectedBillGroup = billGroups.find((item: any) => item.id === details.bill_group_id) || groupForCategory(category);
  const selectedBillType = selectedBillGroup?.types.find((item: any) => item.id === details.bill_type_id) || resolveBillType({ category_id: category, details })?.type;

  function chooseBillGroup(groupId: string) {
    setEntryDirty(true);
    const group = billGroups.find((item: any) => item.id === groupId);
    const reviewedDraft = !category && !editing ? reviewedUnclassifiedDraft.current : null;
    const next: Record<string, string> = group ? { bill_group_id: group.id } : {};
    setFieldErrors({}); setError(""); setCategory(""); setGoal("");
    setDetails(preserveReviewedFieldsOnInitialClassification(next, reviewedDraft));
  }
  function chooseBillType(typeId: string) {
    setEntryDirty(true);
    const group = selectedBillGroup;
    setFieldErrors(previous => ({ ...previous, bill_type_id: "", goal_id: "" })); setError("");
    const type = group?.types.find((item: any) => item.id === typeId);
    if (!type || !group) { setCategory(""); setGoal(""); return; }
    const next: Record<string, string> = { bill_group_id: group.id, bill_type_id: type.id, bill_type: type.label, [type.detail_key]: type.detail_value };
    if (type.id === "water_sewerage") next.water_services = "Water and sewerage";
    const reviewedDraft = !category && !editing ? reviewedUnclassifiedDraft.current : null;
    setCategory(type.category_id); setGoal("");
    setDetails(preserveReviewedFieldsOnInitialClassification(next, reviewedDraft));
    if (reviewedDraft) reviewedUnclassifiedDraft.current = null;
  }
  function applyReviewedValues(values: Parameters<typeof applyReviewedBill>[1]) {
    const reviewed: Record<string, string> = { contract_expiry: values.contract_end_date, one_off_fee: values.one_off_fee, ...applyReviewedBill({}, values, true) };
    setEntryDirty(true); setIntakeReviewOpen(false); setPhotoCandidates(null);
    // The fuel printed on an energy bill already answers the category and bill type questions.
    const group = billGroups.find((item: any) => item.id === "energy");
    const type = !category && !editing ? group?.types.find((item: any) => item.detail_value === values.fuel) : null;
    if (group && type) {
      reviewedUnclassifiedDraft.current = null;
      setCategory(type.category_id); setGoal(""); setFieldErrors({});
      setDetails(preserveReviewedFieldsOnInitialClassification({ bill_group_id: group.id, bill_type_id: type.id, bill_type: type.label, [type.detail_key]: type.detail_value }, reviewed));
      setMessage("Reviewed values applied to your unsaved energy bill. Check the form and save when ready.");
      return;
    }
    reviewedUnclassifiedDraft.current = !category && !editing ? reviewed : null;
    setDetails(previous => applyReviewedBill(previous, values, true));
    setMessage("Reviewed values applied to your unsaved bill. Choose the bill type, check the form and save when ready.");
  }
  function quickAddBill(typeId: string) {
    const group = billGroups.find((item: any) => item.types.some((type: any) => type.id === typeId));
    const type = group?.types.find((item: any) => item.id === typeId);
    if (!group || !type || !replaceEntry()) return;
    resetForm(); setEntryDirty(true); setDetails({ bill_group_id: group.id, bill_type_id: type.id, bill_type: type.label, [type.detail_key]: type.detail_value });
    setCategory(type.category_id); openEntry();
  }

  function changeDetail(id: string, value: string) {
    setEntryDirty(true);
    setFieldErrors(previous => ({ ...previous, [id]: "" })); setError("");
    setDetails(previous => {
      const next = { ...previous, [id]: value };
      if (id === "billing_basis" && ["Unmetered / rateable value", "Assessed charge", "Included in council tax / rates", "Flat / assessed charge", "Included in rent / local taxes"].includes(value)) {
        for (const key of ["meter_reading", "reading_basis", "water_usage"]) delete next[key];
      }
      return next;
    });
  }
  const primaryIds = new Set(["provider", "amount", "currency", "country", "billing_frequency", "next_payment_date", "service_type", "policy_type", "finance_type", "water_region", "billing_basis", "what_happened", "utility_type", "tariff", "bill_charge", "annual_estimate", "rate_change"]);
  if (goal === "water_meter") primaryIds.add("household_size");
  for (const id of ["country_name", "local_area"]) primaryIds.add(id);
  if (goal === "water_usage") for (const id of ["reading_basis", "meter_reading", "water_usage", "bill_period"]) primaryIds.add(id);
  const primaryFields = fields.filter(field => field.recommended || primaryIds.has(field.id));
  const additionalFields = fields.filter(field => !primaryFields.includes(field));
  const providerPresets = ukProviderPresets(selectedBillType?.id, details.country);
  const renderField = (field: any) => field.id === "provider" && providerPresets.length ? <div key={field.id} className="min-w-0">{renderFieldControl(field)}<div role="group" aria-label="Common UK providers" className="mt-2 flex flex-wrap gap-2">{providerPresets.map((name: string) => <button key={name} type="button" aria-pressed={details.provider === name} onClick={() => changeDetail("provider", name)} className={"min-h-[44px] rounded-full border px-3 py-1 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700 " + (details.provider === name ? "border-violet-700 bg-violet-700 text-white" : "border-violet-200 bg-white text-violet-900 hover:bg-violet-50")}>{name}</button>)}</div></div> : renderFieldControl(field);
  const renderFieldControl = (field: any) => <label key={field.id} className="block min-w-0">{field.label}{field.recommended && <span aria-hidden="true" className="text-base text-slate-500"> (useful)</span>}
    {field.type === "select" ? <select id={field.id} aria-invalid={!!fieldErrors[field.id]} aria-describedby={fieldErrors[field.id] ? field.id + "-error" : undefined} className={input + " mt-1"} value={details[field.id] || ""} onChange={event => changeDetail(field.id, event.target.value)}><option value="">Choose if known</option>{field.options?.map((option: string) => <option key={option}>{option}</option>)}</select>
      : field.type === "textarea" ? <textarea id={field.id} aria-invalid={!!fieldErrors[field.id]} aria-describedby={fieldErrors[field.id] ? field.id + "-error" : undefined} className={input + " mt-1"} maxLength={500} rows={3} value={details[field.id] || ""} placeholder={field.placeholder} onChange={event => changeDetail(field.id, event.target.value)} />
      : <input id={field.id} aria-invalid={!!fieldErrors[field.id]} aria-describedby={fieldErrors[field.id] ? field.id + "-error" : undefined} className={input + " mt-1" + (field.type === "date" ? " appearance-none" : "")} type={field.type === "date" ? "date" : "text"} maxLength={500} value={details[field.id] || ""} placeholder={field.placeholder} onChange={event => changeDetail(field.id, event.target.value)} />}
    {fieldErrors[field.id] && <span id={field.id + "-error"} role="alert" className="mt-1 block text-sm font-semibold text-red-800">{fieldErrors[field.id]}</span>}
  </label>;

  function openEntry() { setEntryOpen(true); setEntryFocus(value => value + 1); }
  function addEntry() {
    if (editing) { if (!replaceEntry()) return; resetForm(); }
    openEntry();
  }
  function replaceEntry() {
    const enteredDetails = title.trim() || notes.trim() || Object.entries(details).some(([key, value]) => !["bill_group_id", "bill_type_id", "bill_type", selectedBillType?.detail_key].includes(key) && String(value).trim());
    return !entryDirty || !enteredDetails || window.confirm("Replace unsaved bill details? Choose Cancel to keep your current entry.");
  }
  function resetForm() { reviewedUnclassifiedDraft.current = null; setIntakeReviewOpen(false); setPhotoCandidates(null); setEntryDirty(false); setFieldErrors({}); setError(""); setEditing(null); setCategory(""); setGoal(""); setDetails({}); setTitle(""); setNotes(""); }
  function closeHelp() {
    if (helpDirty.current && !window.confirm("Close unfinished bill help? Save progress first to keep your entered text.")) return false;
    setHelpId(null); helpDirty.current = false; return true;
  }
  function showHelp(task: RecordData) {
    if (draftEdit && !window.confirm("Discard unsaved message edits and open bill help?")) return;
    if (!closeHelp()) return;
    setMessage("");
    setDraftEdit(null);
    setHelpSession(value => value + 1); setHelpId(task.id);
  }
  async function saveHelpProgress(task: RecordData, draft: WorkflowDraft) {
    const safe = initialWorkflow({ ...task, workflow_draft: draft });
    await store.current.saveWorkflowProgress(task.id, safe, task.workflow_draft ?? null);
    setSnapshot(await store.current.read());
  }
  async function saveHelpResult(task: RecordData, draft: WorkflowDraft, service: string) {
    const note = workflowResult(task, draft, service);
    await store.current.saveWorkflowResult(note, task.workflow_draft ?? null);
    setSnapshot(await store.current.read());
    helpDirty.current = false; setHelpId(null); setSelected(note);
    setMessage("Reviewed result saved on this device. Nothing was sent. Copy the message for your provider or keep the plan for your next steps.");
  }
  function recordPayment(task: RecordData) {
    const paidOn = new Date().toLocaleDateString("en-CA");
    void run(async () => {
      const details = markPaid(task.details || {}, paidOn);
      await store.current.updateTask(task.id, { details });
      const next = details.next_payment_date && details.next_payment_date !== task.details?.next_payment_date ? ` Next payment ${new Date(details.next_payment_date + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}.` : "";
      setMessage(`Payment recorded for ${task.title}.${next}`);
    });
  }
  function edit(task: RecordData) {
    setIntakeReviewOpen(false); setPhotoCandidates(null);
    if (!replaceEntry() || !closeHelp()) return;
    setEntryDirty(false);
    const type = billCategory(task);
    setFieldErrors({}); setError(""); setEditing(task.id); setCategory(type); setGoal(goalsFor(type).some(item => item.id === task.goal_id) ? task.goal_id : "check_bill");
    const resolved = resolveBillType(task);
    setDetails({ ...task.details, ...(resolved ? { bill_group_id: resolved.group.id, bill_type_id: resolved.type.id, bill_type: resolved.type.label } : {}) }); setTitle(task.title); setNotes(task.notes || "");
    openEntry();
  }
  async function editFromHelp(task: RecordData, draft: WorkflowDraft) {
    if (!replaceEntry()) return;
    const saved = await run(async () => saveHelpProgress(task, draft));
    if (!saved) return;
    helpDirty.current = false;
    setReturnToHelp(task.id);
    edit(task);
  }
  async function save() {
    const invalid: Record<string, string> = {};
    if (!selectedBillGroup) invalid.bill_group_id = "Choose a bill category.";
    else if (!selectedBillType) invalid.bill_type_id = "Choose a specific bill.";
    else if (!goalObj) invalid.goal_id = "Choose what you need help with.";
    for (const field of [...diaryDates, { id: "next_payment_date" }]) {
      if (details[field.id] && !validDiaryDate(details[field.id])) invalid[field.id] = "Enter a valid date.";
    }
    setFieldErrors(invalid);
    if (Object.keys(invalid).length) {
      setError("Check the highlighted fields before saving.");
      showTabFor(Object.keys(invalid)[0]);
      document.getElementById(Object.keys(invalid)[0])?.focus();
      return;
    }
    if (!closeHelp()) return;
    const wasEditing = editing;
    const shouldReturnToHelp = !wasEditing || returnToHelp === wasEditing;
    const task = { title: title.trim() || goalObj.label + ": " + categoryObj.label, category_id: category, category: categoryObj.label, goal_id: goal, details, notes, status: wasEditing ? snapshot.tasks.find(item => item.id === wasEditing)?.status || "Open" : "Open", updated_at: new Date().toISOString() };
    await run(async () => {
      const id = wasEditing || crypto.randomUUID();
      if (wasEditing) await store.current.updateTask(wasEditing, task);
      else await store.current.createTask({ ...task, id, created_at: new Date().toISOString() });
      resetForm(); setEntryOpen(false); setBillFilter("active"); setBillSearch(""); setMessage(wasEditing ? "Bill updated on this device." : "Bill saved on this device. Your AI help is ready below.");
      setReturnToHelp(null);
      if (shouldReturnToHelp) { helpDirty.current = false; setHelpSession(value => value + 1); setHelpId(id); }
    });
  }
  async function generate(task: RecordData) {
    if (!closeHelp()) return;
    if (draftEdit && !window.confirm("Discard unsaved message edits and create a plan?")) return;
    const gaps = missingDetails(task);
    if (gaps.length && !window.confirm("Useful details are missing:\n\n" + gaps.join("\n") + "\n\nGenerate a plan using the supplied details?")) return;
    await run(async () => { const plan = await generateAndSaveLocalPlan(store.current, task.id, mode); setSelected(plan); setMessage("Plan saved on this device."); });
  }
  function openPlan(plan: RecordData) {
    if (!closeHelp()) return;
    if (draftEdit && !window.confirm("Discard unsaved message edits and open this plan?")) return;
    setDraftEdit(null); setAiPrompt(null); setSelected(plan);
  }
  async function saveMessage() {
    if (!selected || !draftEdit) return;
    const validation = { subject: draftEdit.subject.trim() ? undefined : "Enter a message subject.", body: draftEdit.body.trim() ? undefined : "Enter the message body." };
    setMessageEditError(validation);
    if (validation.subject || validation.body) return;
    await run(async () => {
      const updated = await store.current.updatePlanMessage(selected.id, {
        subject: draftEdit.subject, body: draftEdit.body,
      }, draftEdit.expected);
      setSelected(updated); setDraftEdit(null); setMessageEditError({}); setAiPrompt(null); setMessage("Message saved on this device. Nothing was sent.");
    });
  }
  async function exportBackup() {
    if (!window.confirm("The backup contains personal bill and plan details as a readable file. Choose a private destination and keep the file secure. Export now?")) return;
    await run(async () => {
      const data = await store.current.exportBackup();
      const outcome = await exportDeviceBackup(data);
      setMessage(outcome === "saved" ? "Backup export completed. Check the chosen file before relying on this copy." : "Backup download requested. Check the chosen destination before relying on this copy.");
    });
  }
  async function importBackup(file?: File) {
    if (!file) return;
    if (file.size > 5 * 1024 * 1024) { setError("Backup exceeds the 5 MB limit."); return; }
    if (!window.confirm("Restore replaces every bill and plan on this device. Export your current records first if needed. Replace the current records?")) return;
    await run(async () => {
      await store.current.importBackup(await file.text(), { replace: true });
      resetForm(); setSelected(null); setHelpId(null); helpDirty.current = false; setMessage("Backup restored on this device.");
    });
  }

  async function chooseRestore() {
    if (!isNativeDevice()) { fileInput.current?.click(); return; }
    await run(async () => {
      const text = await chooseDeviceBackup();
      if (!text || !window.confirm("Restore replaces every bill and plan on this device. Export your current records first if needed. Replace the current records?")) return;
      await store.current.importBackup(text, { replace: true });
      resetForm(); setSelected(null); setHelpId(null); helpDirty.current = false; setMessage("Backup restored on this device.");
    });
  }

  const [tab, setTab] = useState<Tab>("home");
  useEffect(() => {
    const onTab = (event: Event) => setTab((event as CustomEvent<Tab>).detail);
    // In-page links (for example "Add my first bill") open the screen that holds their target.
    const onClick = (event: MouseEvent) => {
      const link = (event.target as Element | null)?.closest?.('a[href^="#"]');
      const id = link?.getAttribute("href")?.slice(1);
      if (id) showTabFor(id);
    };
    window.addEventListener(TAB_EVENT, onTab);
    document.addEventListener("click", onClick, true);
    return () => { window.removeEventListener(TAB_EVENT, onTab); document.removeEventListener("click", onClick, true); };
  }, []);
  function chooseTab(next: Tab) {
    setTab(next);
    window.scrollTo({ top: 0, behavior: "instant" });
  }
  const tabIcons = { home: Home, bills: ReceiptText, plans: FileText, diary: CalendarDays, more: MoreHorizontal };

  const visibleBills = sortBills(snapshot.tasks, billSort).filter(task => (billFilter === "all" || (billFilter === "done" ? task.status === "Done" : task.status !== "Done")) && [task.title, task.category, task.details?.provider, task.details?.bill_type, task.details?.service_type].join(" ").toLowerCase().includes(billSearch.trim().toLowerCase()));
  function viewBillResults(task: RecordData) {
    setResultBill(task.id); setResultQuery(""); setResultKind("");
    showTabFor("saved-results-heading");
    document.getElementById("saved-results-heading")?.focus();
  }

  return <div style={{ overflowWrap: "anywhere", paddingTop: "env(safe-area-inset-top)", paddingBottom: "env(safe-area-inset-bottom)" }} className="homeadmin-shell min-h-screen bg-slate-50 text-slate-900">
    <header className="border-b border-violet-100 bg-white px-[20px] py-5"><div className="mx-auto max-w-6xl flex flex-wrap items-center justify-between gap-3"><div className="flex min-w-0 items-center gap-2 sm:gap-3"><img src="/homeadmin-logo.png" width="56" height="56" alt="HomeAdmin logo" className="h-[40px] w-[40px] shrink-0 rounded-xl sm:h-14 sm:w-14" /><div className="min-w-0"><p className="font-extrabold text-lg text-violet-800 sm:text-2xl">HomeAdmin</p><p className="text-base text-slate-600">List, plan and save.</p></div></div><a className="min-h-[44px] inline-flex items-center underline font-semibold text-violet-800" href="https://tenaciouspl.co.uk" target="_blank" rel="noopener noreferrer">Examples & support</a></div></header>
    <main className={"mx-auto max-w-6xl px-[20px] pt-8 space-y-6 " + (tab === "more" ? "pb-8" : "pb-28")}>
      <h1 className="sr-only">HomeAdmin dashboard</h1>
      {error && <div role="alert" className="rounded-xl border border-red-300 bg-red-50 p-4 text-red-900">{error}{!ready && <button className={button + " ml-3"} onClick={() => setRetry(value => value + 1)}>Retry storage</button>}</div>}
      {message && <p role="status" className="rounded-xl bg-teal-100 p-4 text-teal-950">{message}</p>}
      {!ready && !error && <p role="status" aria-busy="true" className="flex items-center gap-3 rounded-2xl border border-violet-100 bg-white p-5 text-violet-900"><LoadingSpinner />Opening your device records…</p>}
      {busy && <p role="status" aria-busy="true" className="flex items-center gap-2 text-sm font-semibold text-violet-900"><LoadingSpinner />Saving on this device…</p>}
      {ready && <>
      <fieldset disabled={busy || photoBusy} className="min-w-0 space-y-6 border-0 p-0" aria-busy={busy}>
        <div data-tab="home" hidden={tab !== "home"} className="space-y-6">
        {snapshot.tasks.length === 0 && <section aria-labelledby="start-here-heading" className="rounded-2xl border-2 border-violet-200 bg-white p-5 shadow-sm">
          <p className="font-semibold text-violet-800">{snapshot.tasks.length ? "Your next step" : "Start here"}</p>
          <h2 id="start-here-heading" className="mt-1 text-2xl font-bold text-slate-950">Get help with a household bill</h2>
          <p className="mt-2 text-slate-700">{snapshot.tasks.length ? "Choose a saved bill to get AI assistance, or add another. All your bills and previous results remain available." : "First time here? Save one household bill, then HomeAdmin will help you ask AI for guidance and save a useful result. Nothing is sent to a provider without your action."}</p>
          <details className="mt-4 rounded-xl border border-violet-100 p-3" open={snapshot.tasks.length === 0 ? true : undefined}><summary className="min-h-[44px] cursor-pointer py-2 font-semibold text-violet-900">How HomeAdmin works: three simple steps</summary><ol className="mt-3 grid gap-3 sm:grid-cols-3">
            <li className="rounded-xl bg-violet-50 p-3"><strong className="block text-violet-950">1. Save a bill</strong><span className="mt-1 block text-slate-700">Choose electricity, gas, TV, broadband or another bill. Add the details you know.</span></li>
            <li className="rounded-xl bg-violet-50 p-3"><strong className="block text-violet-950">2. Ask for help</strong><span className="mt-1 block text-slate-700">Choose to save money, understand a charge or prepare a message. Follow the prompts.</span></li>
            <li className="rounded-xl bg-violet-50 p-3"><strong className="block text-violet-950">3. Keep your answer</strong><span className="mt-1 block text-slate-700">Review suggestions and any prices, edit your letter, save the result and set a reminder.</span></li>
          </ol></details>
          <div className="mt-4 flex flex-wrap gap-3">
            <a className={button + " inline-flex items-center"} href="#bill-entry" onClick={addEntry}>{snapshot.tasks.length ? "Add another bill" : "Add my first bill"}</a>
            {snapshot.tasks.length > 0 && <a className="inline-flex min-h-[44px] items-center rounded-xl border border-violet-300 bg-white px-4 py-2 font-semibold text-violet-900" href="#saved-bills">Choose a saved bill</a>}
          </div>
          {snapshot.tasks.length > 0 && <div className="mt-4 rounded-xl border border-violet-100 bg-violet-50 p-3"><p className="font-semibold text-violet-950">Get help with a saved bill</p><h3 className="mt-1 flex min-h-[44px] items-center text-base font-semibold text-slate-800">Select a bill below to continue with AI help</h3><div className="mt-3 flex flex-wrap gap-2">{snapshot.tasks.filter(task => task.status !== "Done").slice(0, 3).map(task => <button type="button" key={task.id} className="min-h-[44px] rounded-xl border border-violet-300 bg-white px-3 py-2 text-left font-semibold text-violet-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700" onClick={() => showHelp(task)}>Help with {task.title}</button>)}</div>{snapshot.tasks.filter(task => task.status !== "Done").length > 3 && <a className="mt-3 inline-block font-semibold text-violet-800 underline" href="#saved-bills">See all saved bills</a>}{snapshot.tasks.every(task => task.status === "Done") && <a className="mt-3 inline-block font-semibold text-violet-800 underline" href="#saved-bills">See completed bills</a>}</div>}
          <p className="mt-3 text-sm text-slate-600">Using Copilot or another AI? HomeAdmin explains how to copy your question and bring the reply back. An in-app AI answer is offered only when the service is available.</p>
        </section>}
        <BillOverview tasks={snapshot.tasks} plans={snapshot.plans} onHelp={showHelp} onEdit={edit} onAdd={addEntry} />
        <section className="rounded-2xl border border-violet-100 bg-white p-[20px] shadow-sm">
          <h2 className="text-xl font-bold">Find a bill or provider</h2>
          <form className="mt-3 flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); setMatch(suggest(search)); }}><label className="sr-only" htmlFor="bill-search">Bill or provider</label><input id="bill-search" className={input} value={search} maxLength={500} placeholder="e.g. Cancel Netflix or review energy" onChange={event => setSearch(event.target.value)} /><button className={button}>Search</button></form>
          {match && <div className="mt-4"><p>{match.category_id ? catalogue.categories.find((item: any) => item.id === match.category_id)?.label : "Choose the closest bill type below."}</p>{match.category_id && <button className={button + " mt-2"} onClick={() => { if (!replaceEntry()) return; resetForm(); setEntryDirty(true); setCategory(match.category_id); setGoal(match.goal_id || ""); const suggestedDetails = { ...(match.prefill_details || {}) }; const resolved = billTypeForSuggestion(match.category_id, search, suggestedDetails); const suggestedGroup = resolved?.group || groupForCategory(match.category_id); if (suggestedGroup) suggestedDetails.bill_group_id = suggestedGroup.id; if (resolved) Object.assign(suggestedDetails, { bill_type_id: resolved.type.id, bill_type: resolved.type.label, [resolved.type.detail_key]: resolved.type.detail_value }); setDetails(suggestedDetails); setMatch(null); openEntry(); }}>Use suggestion</button>}</div>}
          <div className="mt-4 flex flex-wrap gap-2" aria-label="Popular bill types">{[["electricity", "Electricity"], ["gas", "Gas"], ["water", "Water"], ["broadband", "Broadband"], ["mobile", "Mobile"], ["rent", "Rent"], ["mortgage", "Mortgage"]].map(([id, label]) => <button key={id} className="min-h-[44px] rounded-xl border border-violet-200 px-4 font-semibold text-violet-800 hover:bg-violet-50" onClick={() => quickAddBill(id)}>{label}</button>)}</div>
        </section>
        </div>
        <div data-tab="bills" hidden={tab !== "bills"} className="space-y-6">
        <section id="bill-entry" aria-label="Bill entry" className="rounded-2xl border border-violet-100 bg-white p-[20px] shadow-sm">
          <h2 id="bill-entry-heading" tabIndex={-1} className="text-2xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700">{editing ? "Edit bill" : "Add a bill"}</h2>
          {!editing && !intakeReviewOpen && <BillPhotoIntake hero onBusy={setPhotoBusy} onReview={fields => { setPhotoBusy(false); setPhotoCandidates(fields); setIntakeReviewOpen(true); setEntryOpen(true); }} />}
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3"><h3 className="text-lg font-bold">{editing ? "Bill details" : "No photo to hand?"}</h3><button id="bill-entry-toggle" className={button} aria-expanded={entryOpen} aria-controls="bill-form" onClick={() => entryOpen ? setEntryOpen(false) : openEntry()}>{entryOpen ? "Hide bill details" : entryDirty ? "Continue unsaved bill" : editing ? "Continue editing bill" : "Type the details yourself"}</button></div>
          {!entryOpen && <p className="mt-3 text-slate-600">{entryDirty ? "Your unsaved entry is kept while you use this screen. Save before closing or reloading HomeAdmin." : "Pick a category and type what you know. Your saved bills are below."}</p>}
          <div id="bill-form" hidden={!entryOpen}>
          {editing && !intakeReviewOpen && <BillPhotoIntake onBusy={setPhotoBusy} onReview={fields => { setPhotoBusy(false); setPhotoCandidates(fields); setIntakeReviewOpen(true); }} />}
          {!intakeReviewOpen && <button type="button" className={button + " mt-3"} onClick={() => { setPhotoCandidates(null); setIntakeReviewOpen(true); }}>Review copied bill values</button>}
          {intakeReviewOpen && <BillPhotoReview onBusy={setPhotoBusy} candidates={photoCandidates ?? { provider: details.provider || "", amount: details.amount || "", contract_end_date: details.contract_expiry || "", one_off_fee: details.one_off_fee || "", ...(details.bill_charge ? { bill_charge: details.bill_charge } : {}), ...(details.annual_estimate ? { annual_estimate: details.annual_estimate } : {}) }} onCancel={() => { setIntakeReviewOpen(false); setPhotoCandidates(null); setMessage("Review cancelled. Your bill form is unchanged."); }} onApply={applyReviewedValues} />}
          <div hidden={intakeReviewOpen}>
          <form noValidate className="mt-4 space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
            <div id="bill_group_id" role="radiogroup" tabIndex={-1} aria-labelledby="bill_group_id-label" aria-invalid={!!fieldErrors.bill_group_id} aria-describedby={fieldErrors.bill_group_id ? "bill_group_id-error" : undefined} className="focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700"><p id="bill_group_id-label">Bill category</p><div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">{billGroups.map((item: any) => { const Icon = groupIcons[item.id] || CircleHelp; const chosen = selectedBillGroup?.id === item.id; return <button key={item.id} type="button" role="radio" aria-checked={chosen} onClick={() => chooseBillGroup(item.id)} className={"flex min-h-[76px] min-w-0 flex-col items-start justify-between gap-2 rounded-xl border-2 p-3 text-left font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 " + (chosen ? "border-violet-700 bg-violet-50 text-violet-950" : "border-slate-200 bg-white text-slate-800 hover:border-violet-300")}><span aria-hidden="true" className={"rounded-lg p-1.5 " + (groupTones[item.id] || groupTones.other)}><Icon size={20} /></span><span>{item.label}</span></button>; })}</div>{fieldErrors.bill_group_id && <span id="bill_group_id-error" role="alert" className="mt-1 block text-sm font-semibold text-red-800">{fieldErrors.bill_group_id}</span>}</div><div className="grid gap-4 sm:grid-cols-2"><label>Which bill is it?<select id="bill_type_id" disabled={!selectedBillGroup} required aria-invalid={!!fieldErrors.bill_type_id} aria-describedby={fieldErrors.bill_type_id ? "bill_type_id-error" : undefined} className={input + " mt-1"} value={selectedBillType?.id || ""} onChange={event => chooseBillType(event.target.value)}><option value="">{selectedBillGroup ? "Choose a bill" : "Choose a category first"}</option>{selectedBillGroup?.types.map((item: any) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{fieldErrors.bill_type_id && <span id="bill_type_id-error" role="alert" className="mt-1 block text-sm font-semibold text-red-800">{fieldErrors.bill_type_id}</span>}</label></div><div className="grid gap-4 sm:grid-cols-2"><label>What would you like help with?<select id="goal_id" disabled={!category} required aria-invalid={!!fieldErrors.goal_id} aria-describedby={fieldErrors.goal_id ? "goal_id-error" : undefined} className={input + " mt-1"} value={goal} onChange={event => { setEntryDirty(true); setGoal(event.target.value); setFieldErrors(previous => ({ ...previous, goal_id: "" })); setError(""); }}><option value="">{category ? "Choose what you need" : "Choose a bill first"}</option>{availableGoals.map((item: any) => <option key={item.id} value={item.id}>{item.label}</option>)}</select>{fieldErrors.goal_id && <span id="goal_id-error" role="alert" className="mt-1 block text-sm font-semibold text-red-800">{fieldErrors.goal_id}</span>}</label></div>
            <label className="block">Bill name<input className={input + " mt-1"} value={title} maxLength={160} placeholder={category === "water" ? "e.g. United Utilities water bill" : category === "energy_water" ? "e.g. Electricity at home" : "Optional name for your bill"} onChange={event => { setEntryDirty(true); setTitle(event.target.value); }} /></label>
            {category && <p className="text-sm text-slate-600">{selectedBillType?.label ? `${selectedBillType.label}. ` : ""}Set the country and currency for this bill. English-language guidance is currently available; local provider rules require verification. Existing records retain their original amounts.</p>}{category === "water" && <p className="rounded-xl bg-violet-50 p-3 text-violet-950">Water bills have their own charging rules. Start with your company, region and charging basis; choose Not sure wherever needed.</p>}
            <p className="text-base text-slate-600">Add the details you know. Leave the rest blank. Avoid passwords, full card numbers and security codes.</p>
            <div className="grid gap-4 sm:grid-cols-2">{primaryFields.filter((field: any) => field.id !== selectedBillType?.detail_key).map(renderField)}</div>
            {additionalFields.filter((field: any) => field.id !== selectedBillType?.detail_key).length > 0 && <details className="rounded-xl border border-violet-100 p-4"><summary className="min-h-[44px] cursor-pointer font-semibold">More bill details (optional)</summary><div className="grid gap-4 sm:grid-cols-2">{additionalFields.filter((field: any) => field.id !== selectedBillType?.detail_key).map(renderField)}</div></details>}
            <details className="min-w-0 rounded-xl border border-violet-100 p-4"><summary className="min-h-[44px] cursor-pointer font-semibold">{category === "water" ? "Follow-up reminder" : "Contract dates and diary"}</summary><div className="grid gap-4 sm:grid-cols-2">{diaryDates.filter(field => category !== "water" || field.id === "follow_up_date").map(field => <label key={field.id} className="block min-w-0">{field.label}<input id={field.id} type="date" aria-invalid={!!fieldErrors[field.id]} aria-describedby={fieldErrors[field.id] ? field.id + "-error" : undefined} className={input + " mt-1 appearance-none"} value={details[field.id] || ""} onChange={event => { setEntryDirty(true); setDetails(value => ({ ...value, [field.id]: event.target.value })); setFieldErrors(previous => ({ ...previous, [field.id]: "" })); setError(""); }} />{fieldErrors[field.id] && <span id={field.id + "-error"} role="alert" className="mt-1 block text-sm font-semibold text-red-800">{fieldErrors[field.id]}</span>}</label>)}</div><label className="mt-3 flex min-h-[44px] items-center gap-3"><input type="checkbox" className="h-5 w-5" checked={details.diary_enabled === "yes"} onChange={event => { setEntryDirty(true); setDetails(value => ({ ...value, diary_enabled: event.target.checked ? "yes" : "no" })); }} />Create diary entries for this bill after connecting a calendar</label><label className="mt-3 block">Reminder before each diary date<select className={input + " mt-1"} value={details.diary_lead_days || "14"} onChange={event => { setEntryDirty(true); setDetails(value => ({ ...value, diary_lead_days: event.target.value })); }}>{[["0", "On the day"], ["7", "7 days before"], ["14", "14 days before"], ["30", "30 days before"]].map(([value,label]) => <option key={value} value={value}>{label}</option>)}</select></label><p className="mt-3 text-slate-600">Save dates here, then use Contract diary below to enable calendar access. Calendar alerts depend on device settings.</p></details>
            {details.one_off_fee !== undefined && <label className="block">Separate one-off fee ({details.currency || "GBP"})<input className={input + " mt-1"} inputMode="decimal" value={details.one_off_fee} onChange={event => changeDetail("one_off_fee", event.target.value)} /></label>}
            <label className="block">Additional notes<textarea className={input + " mt-1"} rows={3} maxLength={10000} value={notes} onChange={event => { setEntryDirty(true); setNotes(event.target.value); }} /></label>
            <div className="flex flex-wrap gap-3"><button className={button}>{busy ? <span className="inline-flex items-center gap-2"><LoadingSpinner />Saving…</span> : editing ? returnToHelp === editing ? "Save and return to AI help" : "Save bill changes" : "Save bill and continue to AI help"}</button>{!editing && entryDirty && <button type="button" className={button} onClick={() => { if (replaceEntry()) { resetForm(); openEntry(); } }}>Clear unsaved entry</button>}{editing && <button type="button" className={button} onClick={() => { if (replaceEntry()) { const resumeId = returnToHelp; resetForm(); setEntryOpen(false); setReturnToHelp(null); if (resumeId) { setHelpSession(value => value + 1); setHelpId(resumeId); } document.getElementById("bill-entry-toggle")?.focus(); } }}>Cancel edit</button>}</div>
          </form>
          </div>
          </div>
        </section>
        {helpTask && <BillHelp key={helpTask.id + ":" + helpSession} task={helpTask} onDirty={value => { helpDirty.current = value; }} onClose={() => { if (closeHelp()) document.getElementById("saved-bills")?.scrollIntoView({ behavior: "smooth" }); }} onEdit={draft => editFromHelp(helpTask, draft)} onProgress={draft => saveHelpProgress(helpTask, draft)} onSave={(draft, service) => saveHelpResult(helpTask, draft, service)} />}
        <section id="saved-bills" className="rounded-2xl border border-violet-100 bg-white p-[20px] shadow-sm"><h2 className="text-xl font-bold">{`Your bills (${snapshot.tasks.length})`}</h2><p className="mt-2 text-slate-700">Tap Create a plan or message on a bill for step-by-step AI help.</p>{snapshot.tasks.length > 0 && <><div className="mt-4 grid gap-3 sm:grid-cols-2"><label>Search saved bills<input className={input + " mt-1"} value={billSearch} onChange={event => setBillSearch(event.target.value)} placeholder="Bill name, provider or category" /></label><label>Show bills<select className={input + " mt-1"} value={billFilter} onChange={event => setBillFilter(event.target.value)}><option value="active">Active</option><option value="done">Completed</option><option value="all">All bills</option></select></label></div><label className="mt-3 block max-w-sm">Sort bills<select className={input + " mt-1"} value={billSort} onChange={event => setBillSort(event.target.value)}><option value="next_date">Next date first</option><option value="name">Bill name</option><option value="cost">Highest monthly cost within each currency</option></select></label>{billSort === "cost" && <p className="mt-2 text-slate-600">Each currency is grouped separately. Bills without a recurring-cost estimate appear last.</p>}<p className="mt-3 text-sm text-slate-600">Mark paid records a payment. Mark done closes the admin task.</p><details className="mt-4"><summary className="cursor-pointer py-3 font-semibold">Optional offline plan settings</summary><p className="mt-2 text-slate-600">Recommended plan works for most bills. Change the template only for a specific need. These settings do not change your AI choice.</p><label className="mt-4 block max-w-sm">Plan focus<select className={input + " mt-1"} value={mode} onChange={event => setMode(event.target.value)}><optgroup label="Everyday bill planning"><option value="full">Recommended plan</option><option value="more_options">Compare approaches</option><option value="renewal_pro">Renew or switch</option><option value="refund_pro">Resolve a problem</option></optgroup><optgroup label="Specialist planning"><option value="document_pro">Review a document</option><option value="travel_pro">Travel admin</option><option value="family_board">Family admin</option><option value="small_landlord">Property admin</option></optgroup></select><span className="mt-1 block text-sm text-slate-600">Choose the focus; HomeAdmin keeps the matching guidance in your plan.</span></label></details></>}{!snapshot.tasks.length && <EmptyState title="No bills yet" description="Add your first bill to keep its cost, dates and next steps together." action="Add a bill" onAction={addEntry} />}{snapshot.tasks.length > 0 && !visibleBills.length && <div className="mt-4 rounded-xl bg-slate-50 p-4"><p>No bills match your search and status filter.</p><button className={button + " mt-3"} onClick={() => { setBillSearch(""); setBillFilter("all"); }}>Show all bills</button></div>}<ul className="mt-4 space-y-3">{visibleBills.map(task => { const group = groupForTask(task); const CardIcon = groupIcons[group?.id || "other"] || CircleHelp; const cost = recurringCost(task); const due = nextBillDate(task); return <li key={task.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm"><div className="flex items-start gap-3"><span aria-hidden="true" className={"flex h-11 w-11 shrink-0 items-center justify-center rounded-xl " + (groupTones[group?.id || "other"] || groupTones.other)}><CardIcon size={22} /></span><div className="min-w-0 flex-1"><div className="flex flex-wrap items-start justify-between gap-2"><h3 className="min-w-0 flex-1 text-lg font-bold text-slate-950">{task.title}</h3><span role="img" aria-label={task.status === "Done" ? "Admin task done" : "Needs review"} className={task.status === "Done" ? "inline-flex min-h-[32px] items-center rounded-full bg-teal-100 px-3 py-1 text-sm font-semibold text-teal-950" : "inline-flex min-h-[32px] items-center rounded-full bg-violet-100 px-3 py-1 text-sm font-semibold text-violet-950"}>{task.status === "Done" ? "Done" : "To review"}</span></div><p className="text-base text-slate-600">{task.details?.bill_type || catalogue.categories.find((item: any) => item.id === billCategory(task))?.label || task.category}{task.details?.provider ? " · " + task.details.provider : ""}</p></div></div><div className="mt-3 flex flex-wrap items-end justify-between gap-2">{cost?.estimate ? <p className="text-slate-600"><span className="text-2xl font-bold text-slate-950">{money(cost.yearly, cost.currency)}</span> a year, supplier's estimate</p> : cost ? <p className="text-slate-600"><span className="text-2xl font-bold text-slate-950">{money(cost.amount, task.details.currency)}</span> {task.details.billing_frequency.toLowerCase()}</p> : task.details?.amount ? <p className="text-2xl font-bold text-slate-950">{task.details.amount}</p> : task.details?.bill_charge ? <p className="text-slate-600"><span className="text-2xl font-bold text-slate-950">{task.details.bill_charge}</span> on this bill</p> : <p className="font-semibold text-slate-600">Cost not recorded</p>}{due && <p className={"inline-flex min-h-[32px] items-center rounded-full px-3 py-1 text-sm font-semibold " + (due.overdue ? "bg-red-100 text-red-900" : due.days <= 14 ? "bg-amber-100 text-amber-950" : "bg-slate-100 text-slate-800")}>{due.overdue ? `${due.kind}: ${Math.abs(due.days)} ${Math.abs(due.days) === 1 ? "day" : "days"} late` : due.days === 0 ? `${due.kind} today` : due.days <= 14 ? `${due.kind} in ${due.days} ${due.days === 1 ? "day" : "days"}` : `${due.kind} ${new Date(due.date + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}`}</p>}</div>{validDiaryDate(task.details?.last_paid_date) && <p className="mt-2 text-sm text-slate-600">Last paid {new Date(task.details.last_paid_date + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</p>}{!task.details?.bill_type && task.details?.service_type && <p className="text-sm text-slate-600">{task.details.service_type}</p>}<div className="mt-3 flex flex-wrap gap-2"><button className={button} onClick={() => showHelp(task)}>{task.workflow_draft ? "Resume bill help" : "Create a plan or message"}</button><button className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700" onClick={() => void generate(task)}>Create offline template</button></div>{snapshot.plans.some(plan => plan.task_id === task.id) && <button className="mt-3 min-h-[44px] rounded-xl border border-violet-200 px-4 py-2 font-semibold text-violet-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700" onClick={() => viewBillResults(task)}>View saved results ({snapshot.plans.filter(plan => plan.task_id === task.id).length})</button>}<div className="mt-3" aria-label={`Actions for ${task.title}`}><h3 className="sr-only">Bill options</h3><div className="flex flex-wrap gap-2"><button className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-800" onClick={() => edit(task)}>Edit</button>{task.status !== "Done" && validDiaryDate(task.details?.next_payment_date) && <button className="min-h-[44px] rounded-xl border border-violet-300 bg-violet-50 px-4 py-2 font-semibold text-violet-900" onClick={() => recordPayment(task)}>Mark paid</button>}<button className="min-h-[44px] rounded-xl border border-slate-300 bg-white px-4 py-2 font-semibold text-slate-800" onClick={() => void run(async () => { await store.current.updateTask(task.id, { status: task.status === "Done" ? "Open" : "Done" }); setMessage("Bill status saved."); })}>{task.status === "Done" ? "Reopen" : "Mark done"}</button><button className="min-h-[44px] rounded-xl border border-red-200 bg-white px-4 py-2 font-semibold text-red-800" onClick={() => { if (window.confirm("Delete this bill and every associated plan?")) void run(async () => { await store.current.deleteTask(task.id); if (selected?.task_id === task.id) setSelected(null); if (editing === task.id) resetForm(); setMessage("Bill and associated plans deleted."); }); }}>Delete bill</button></div></div></li>; })}</ul></section>
        </div>
        <div data-tab="plans" hidden={tab !== "plans"} className="space-y-6">
        <SavedResults plans={snapshot.plans} tasks={snapshot.tasks} query={resultQuery} billId={resultBill} kind={resultKind} onQuery={setResultQuery} onBill={setResultBill} onKind={setResultKind} onOpen={openPlan} onDelete={plan => { if (window.confirm("Delete this saved result?")) void run(async () => { await store.current.deletePlan(plan.id); if (selected?.id === plan.id) setSelected(null); setMessage("Saved result deleted."); }); }} />
        {selected && <section className="rounded-2xl border border-teal-200 bg-white p-[20px] shadow-sm"><div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><p className="mb-2 min-h-[44px] inline-flex items-center text-base font-semibold uppercase tracking-wide text-teal-900">Saved result · {selected.workflow_output === "reply" ? "Reply" : selected.workflow_output === "letter" ? "Letter" : "Plan"}</p><h2 id="local-plan-heading" tabIndex={-1} className="text-2xl font-bold text-slate-950 focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700">{selected.title}</h2></div><span className="inline-flex min-h-[44px] items-center rounded-full bg-teal-100 px-3 py-2 text-base font-semibold text-teal-950">Saved on this device</span></div><div role="group" aria-label="Use this result" className="mt-4 flex flex-wrap gap-2 rounded-2xl border border-violet-200 bg-violet-50 p-3"><button disabled={draftEdit !== null} className={button + " inline-flex items-center justify-center gap-2"} onClick={() => void run(async () => { await copyDeviceText(planTextForCopy(selected)); setMessage("Plan copied. Review before sharing."); })}><Copy aria-hidden="true" size={18} />Copy plan</button>{selectedEmail && <button disabled={draftEdit !== null} className={button + " inline-flex items-center justify-center gap-2"} onClick={() => void run(async () => { await copyDeviceText("Subject: " + selectedEmail.subject + "\n\n" + selectedEmail.body); setMessage("Message copied. Review before sending."); })}><Copy aria-hidden="true" size={18} />Copy message</button>}{selectedEmail && <EmailDraftButton className={button + " inline-flex items-center justify-center gap-2"} subject={selectedEmail.subject} body={selectedEmail.body} disabled={draftEdit !== null} onStatus={setMessage} />}<button disabled={draftEdit !== null} className={button + " inline-flex items-center justify-center gap-2"} onClick={() => void run(async () => { setAiPrompt(""); })}><Sparkles aria-hidden="true" size={18} />Prepare AI prompt</button></div><p className="mt-3 text-slate-700">Read the result, check the facts and decide what to do next. Nothing has been sent to your provider.</p><p className="mt-3 rounded-xl bg-slate-100 p-3">{selected.source === "external_ai_manual" ? "AI-service answer supplied and reviewed by you. HomeAdmin has not independently verified the answer." : selected.source === "external_ai_api" ? `Draft generated by ${selected.ai_service || "the selected AI provider"} after your approval. HomeAdmin has not independently verified the answer.` : selected.source === "external_ai_grounded" ? `${selected.live_comparison?.provider || "The selected AI provider"} web-search comparison generated after your approval. Review the linked sources; HomeAdmin has not confirmed provider offers.` : selected.source === "local" ? "Offline draft using local templates, not an AI-generated response." : "Saved draft. Preparation source was not recorded; review before use."}</p>{selected.missing_details?.length > 0 && <p className="mt-3 text-amber-900">Useful missing details: {selected.missing_details.join(", ")}</p>}<p className="mt-3 text-base text-slate-600">General guidance only. Confirm current provider terms and official information before acting. Nothing is sent automatically.</p>{selected.live_comparison && <LiveComparisonResult body={String(selected.content || "")} grounding={selected.live_comparison} />}{structuredAiPlan && !selected.live_comparison && <><PlanResultSummary plan={selected.content} savedCost={resultTask ? recurringCost(resultTask) : null} /><details className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4"><summary className="min-h-[44px] cursor-pointer py-2 font-semibold text-violet-950">Read full AI plan</summary><PlanText text={String(selected.content)} /></details>{String(selected.sections?.approval_checklist || "").trim() && <section aria-label="approval checklist" className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5"><h3 className="text-lg font-bold text-slate-950">Safety checks</h3><PlanText text={String(selected.sections.approval_checklist)} /></section>}</>}{!structuredAiPlan && Object.entries(selected.sections || {}).filter(([key, value]) => String(value).trim() && !(key === "provider_message" && selectedEmail)).sort(([a], [b]) => { const priority = (key: string) => /^(next_steps|action_plan|actions|recommended_actions)$/.test(key) ? 0 : /^(things_to_check|facts_to_confirm|missing_details|approval_checklist)$/.test(key) ? 1 : /^(alternatives|options|other_options)$/.test(key) ? 2 : /^(provider_message|email|letter|reply)$/.test(key) ? 4 : 3; return priority(a) - priority(b); }).map(([key, value]) => <section key={key} aria-label={key.replaceAll("_", " ")} className="mt-5 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5"><h3 className="text-lg font-bold capitalize text-slate-950">{key.replaceAll("_", " ")}</h3><PlanText text={String(value)} /></section>)}{!structuredAiPlan && !Object.values(selected.sections || {}).some(value => String(value).trim()) && selected.content && <PlanText text={String(selected.content)} />}{selectedEmail && <section className="mt-5"><h3 className="font-bold">{selectedEmail.kind === "bank_query" ? "Bank-query draft" : selected.workflow_output === "reply" ? "Reply draft" : "Provider-message draft"}</h3>{draftEdit ? <form noValidate className="mt-3 space-y-3" onSubmit={event => { event.preventDefault(); void saveMessage(); }}><p className="text-base text-slate-600">Edits stay here until saved. Nothing is sent automatically.</p><label className="block">Message subject<input className={input + " mt-1"} required aria-invalid={Boolean(messageEditError.subject)} aria-describedby={messageEditError.subject ? "message-subject-error" : undefined} maxLength={200} value={draftEdit.subject} onChange={event => { setDraftEdit(value => value && ({ ...value, subject: event.target.value })); setMessageEditError(value => ({ ...value, subject: undefined })); }} />{messageEditError.subject && <span id="message-subject-error" role="alert" className="mt-1 block text-sm font-semibold text-red-800">{messageEditError.subject}</span>}</label><label className="block">Message body<textarea id="message-body-editor" aria-label="Message body" className={input + " mt-1"} required aria-invalid={Boolean(messageEditError.body)} aria-describedby={messageEditError.body ? "message-body-error" : undefined} rows={10} maxLength={20000} value={draftEdit.body} onChange={event => { setDraftEdit(value => value && ({ ...value, body: event.target.value })); setMessageEditError(value => ({ ...value, body: undefined })); }} />{messageEditError.body && <span id="message-body-error" role="alert" className="mt-1 block text-sm font-semibold text-red-800">{messageEditError.body}</span>}</label><div className="flex flex-wrap gap-3"><button className={button}>Save message</button><button type="button" className={button} onClick={() => { setDraftEdit(null); setMessageEditError({}); }}>Cancel message edit</button></div></form> : <><p className="mt-2 font-semibold">{selectedEmail.subject}</p><p className="mt-2 whitespace-pre-wrap">{selectedEmail.body}</p><button className={button + " mt-3"} onClick={() => { setAiPrompt(null); setMessageEditError({}); setDraftEdit({ subject: selectedEmail.subject, body: selectedEmail.body, expected: { ...selectedEmail } }); }}>Edit message</button></>}</section>}{resultTask && <section className="mt-5 rounded-xl border border-teal-200 bg-teal-50 p-4" aria-label="Next actions for this bill"><h3 className="font-bold">What happens next?</h3><p className="mt-2">Keep working with this bill. Add a follow-up date while editing the bill, or prepare another plan, letter or reply. Saving a draft does not mean a message was sent or the issue was resolved.</p><div className="mt-3 flex flex-wrap gap-3"><button disabled={draftEdit !== null} className={button} onClick={() => edit(resultTask)}>Update bill or follow-up date</button><button disabled={draftEdit !== null} className={button} onClick={() => { setAiPrompt(null); showHelp(resultTask); }}>Create another plan or message</button></div></section>}{aiPrompt !== null && <AiHandoff key={selected.id} plan={selected} onMessage={setMessage} onError={setError} onClose={() => { setAiPrompt(null); document.getElementById("local-plan-heading")?.focus(); }} />}</section>}
        </div>
        <div data-tab="diary" hidden={tab !== "diary"} id="household-diary" className="space-y-4"><BillCalendar tasks={snapshot.tasks} onMarkPaid={recordPayment} onEdit={edit} /><DiaryPanel tasks={snapshot.tasks} onEdit={edit} /></div>
        <div data-tab="more" hidden={tab !== "more"}>
        <section id="device-data" className="rounded-2xl border border-violet-100 bg-white p-[20px] shadow-sm"><h2 className="text-xl font-bold">Your data and backups</h2><p className="mt-3 text-slate-600">TenaciousPL holds no recovery copy of your household records. Device cloud backups depend on your settings and the final app package. Export a private copy before deleting the app or changing devices.</p><button className={button + " mt-4"} onClick={() => setBackups(value => !value)}>{backups ? "Hide backup controls" : "Manage backups"}</button>{backups && <div className="mt-4 space-y-3"><p>Backup files contain readable personal information. Keep your chosen copy private. Restore replaces existing bills and plans.</p><div className="flex flex-wrap gap-3"><button className={button} onClick={() => void exportBackup()}>Export backup</button><button className={button} onClick={() => void chooseRestore()}>Restore backup</button><input ref={fileInput} className="sr-only" tabIndex={-1} type="file" accept=".json,application/json" onChange={event => { const file = event.target.files?.[0]; event.target.value = ""; void importBackup(file); }} /><button className={button} onClick={() => { if (window.confirm("Delete every bill and plan on this device? Export a backup first if needed.")) void run(async () => { await store.current.clear(); resetForm(); setSelected(null); setMessage("All device records deleted."); }); }}>Delete all records</button></div></div>}</section>
        </div>
      </fieldset>
      </>}
    </main>
    <nav aria-label="Household sections" style={{ paddingBottom: "env(safe-area-inset-bottom)" }} className="fixed inset-x-0 bottom-0 z-40 border-t border-violet-100 bg-white/95 shadow-[0_-2px_12px_rgba(76,29,149,0.08)] backdrop-blur">
      <ul className="mx-auto grid max-w-3xl grid-cols-5">{tabs.map(item => { const Icon = tabIcons[item.id]; const active = tab === item.id; return <li key={item.id}><button type="button" aria-current={active ? "page" : undefined} onClick={() => chooseTab(item.id)} className={"flex min-h-[60px] w-full flex-col items-center justify-center gap-1 px-1 text-sm font-semibold focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-violet-700 " + (active ? "text-violet-800" : "text-slate-600 hover:text-violet-800")}><Icon aria-hidden="true" size={22} strokeWidth={active ? 2.5 : 2} /><span>{item.label}</span></button></li>; })}</ul>
    </nav>
    <footer data-tab="more" hidden={tab !== "more"} className="mx-auto max-w-6xl px-[20px] pb-28 text-base text-slate-600"><p>TenaciousPL support</p><div className="mt-3 flex flex-wrap gap-3"><a className={button + " inline-flex items-center"} href="mailto:tenaciouspl@icloud.com" aria-label="Email TenaciousPL support">Email support</a><a className={button + " inline-flex items-center"} href="https://tenaciouspl.co.uk/app-privacy.html" target="_blank" rel="noopener noreferrer">App privacy policy</a></div></footer>
  </div>;
}

function PlanText({ text }: { text: string }) {
  return <div role="group" aria-label="Saved plan text" className="mt-2 leading-relaxed">{text.replace(/^##\s+(Next steps|Provider message|Things to check|Approval checklist)\s*\n/i, "").split(/\r?\n/).map((line, index) => {
    const heading = line.match(/^#{1,3}\s+(.+)$/);
    if (heading) return <h4 key={index} className="mt-4 mb-2 font-semibold">{heading[1]}</h4>;
    return line.trim() ? <p key={index} className="my-2 whitespace-pre-wrap break-words"><LinkifiedText text={line} /></p> : null;
  })}</div>;
}

undefined



