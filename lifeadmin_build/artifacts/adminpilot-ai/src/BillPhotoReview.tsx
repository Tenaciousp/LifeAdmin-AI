import {useEffect,useState} from 'react';
import BillPhotoIntake from './BillPhotoIntake';
import {confirmBillReview,mergeBillPage} from './lib/offline/bill-intake.mjs';
import type {IntakeFields} from './lib/offline/bill-intake.mjs';

// Receives allowlisted candidates only. The capture/recognition caller must discard raw inputs.
export default function BillPhotoReview({candidates,onApply,onCancel,onBusy}:{onBusy:(busy:boolean)=>void;candidates:IntakeFields;onApply:(fields:ReturnType<typeof confirmBillReview>)=>void;onCancel:()=>void}) {
  const [fields,setFields]=useState<IntakeFields>({...candidates});
  const [confirmed,setConfirmed]=useState(false);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState('');
  const [conflict,setConflict]=useState('');
  const [edited,setEdited]=useState<Set<keyof IntakeFields>>(new Set());
  const [identity,setIdentity]=useState<IntakeFields>({...candidates});
  useEffect(() => { const heading=document.getElementById('bill-photo-review-heading'); heading?.focus(); heading?.scrollIntoView({behavior:'auto',block:'start'}); }, []);
  const labels:Record<keyof IntakeFields,string>={provider:'Provider',amount:'Monthly amount (GBP)',contract_end_date:'Contract end date (optional)',one_off_fee:'Separate one-off fee (GBP, optional)'};
  return <form aria-label="Review extracted bill details" onSubmit={event=>{event.preventDefault();if(busy)return;try {onApply(confirmBillReview(fields,confirmed));}catch {setError('Check every field and confirm your review before applying.');}}}>
    <h2 id="bill-photo-review-heading" tabIndex={-1} className="text-xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700">Check the bill details</h2>
    <p>Check each value against your bill. Provider and monthly amount are required. Leave an unknown contract date or one-off fee blank. Account references and the original image or text are excluded. Applying these details fills the bill form; use its save action to store the bill.</p>
    <BillPhotoIntake additional onBusy={value=>{setBusy(value);if(value){setConfirmed(false);setConflict('');setError('');}onBusy(value);}} onReview={page=>{
      const result=mergeBillPage(fields,page,edited,identity);
      if(result.conflict){setConflict(result.conflict);setConfirmed(false);setError('');return false;}
      setFields(result.fields);
      setIdentity(result.identity);
      setConflict('');
      setConfirmed(false);
      setError('');
      return true;
    }}/>
    {conflict && <p role="alert">{conflict}</p>}
    {(Object.keys(labels) as (keyof IntakeFields)[]).map(key=><label className="mt-3 block" key={key}>{labels[key]}<input className="mt-1 min-h-[44px] w-full rounded-xl border p-3" type={key==='contract_end_date'?'date':'text'} inputMode={key==='amount'||key==='one_off_fee'?'decimal':undefined} maxLength={80} value={fields[key]} disabled={busy} onChange={event=>{setFields({...fields,[key]:event.target.value});setEdited(previous=>new Set(previous).add(key));setConfirmed(false);setError('');}} /></label>)}
    <label className="mt-3 flex min-h-[44px] items-center gap-2"><input type="checkbox" aria-label="I checked these values against my bill. This is a monthly bill in GBP." className="h-5 w-5 shrink-0" checked={confirmed} disabled={busy} onChange={event=>{setConfirmed(event.target.checked);setError('');}} />I checked these values against my bill. This is a monthly bill in GBP.</label>
    {busy && <p role="status" aria-busy="true">Reading another page. Wait, then check all values again.</p>}
    {error && <p role="alert">{error}</p>}
    <button className="min-h-[44px] rounded-xl bg-violet-700 p-3 text-white" disabled={!confirmed||busy}>Apply reviewed details to bill form</button>
    <button className="min-h-[44px] p-3" type="button" disabled={busy} onClick={onCancel}>Cancel and enter manually</button>
  </form>;
}
