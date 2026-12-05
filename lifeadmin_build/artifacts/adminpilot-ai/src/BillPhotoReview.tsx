import {useEffect,useState} from 'react';
import BillPhotoIntake from './BillPhotoIntake';
import {confirmBillReview} from './lib/offline/bill-intake.mjs';
import type {IntakeFields} from './lib/offline/bill-intake.mjs';

// Receives allowlisted candidates only. The capture/recognition caller must discard raw inputs.
export default function BillPhotoReview({candidates,onApply,onCancel,onBusy}:{onBusy:(busy:boolean)=>void;candidates:IntakeFields;onApply:(fields:ReturnType<typeof confirmBillReview>)=>void;onCancel:()=>void}) {
  const [fields,setFields]=useState<IntakeFields>({...candidates});
  const [confirmed,setConfirmed]=useState(false);
  const [error,setError]=useState('');
  useEffect(() => { const heading=document.getElementById('bill-photo-review-heading'); heading?.focus(); heading?.scrollIntoView({behavior:'auto',block:'start'}); }, []);
  const labels:Record<keyof IntakeFields,string>={provider:'Provider',amount:'Monthly amount (GBP)',contract_end_date:'Contract end date (optional)',one_off_fee:'Separate one-off fee (GBP, optional)'};
  return <form aria-label="Review extracted bill details" onSubmit={event=>{event.preventDefault();try {onApply(confirmBillReview(fields,confirmed));}catch {setError('Check every field and confirm your review before applying.');}}}>
    <h2 id="bill-photo-review-heading" tabIndex={-1} className="text-xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700">Check the bill details</h2>
    <p>Check each value against your bill. Provider and monthly amount are required. Leave an unknown contract date or one-off fee blank. Account references and the original image or text are excluded. Applying these details fills the bill form; use its save action to store the bill.</p>
    <BillPhotoIntake additional onBusy={onBusy} onReview={page=>{
      setFields(previous=>Object.fromEntries((Object.keys(labels) as (keyof IntakeFields)[]).map(key=>[key,previous[key] || page[key]])) as IntakeFields);
      setConfirmed(false);
      setError('');
    }}/>
    {(Object.keys(labels) as (keyof IntakeFields)[]).map(key=><label className="mt-3 block" key={key}>{labels[key]}<input className="mt-1 min-h-[44px] w-full rounded-xl border p-3" type={key==='contract_end_date'?'date':'text'} inputMode={key==='amount'||key==='one_off_fee'?'decimal':undefined} maxLength={80} value={fields[key]} onChange={event=>{setFields({...fields,[key]:event.target.value});setConfirmed(false);setError('');}} /></label>)}
    <label className="mt-3 flex min-h-[44px] items-center gap-2"><input type="checkbox" aria-label="I checked these values against my bill. This is a monthly bill in GBP." className="h-5 w-5 shrink-0" checked={confirmed} onChange={event=>setConfirmed(event.target.checked)} />I checked these values against my bill. This is a monthly bill in GBP.</label>
    {error && <p role="alert">{error}</p>}
    <button className="min-h-[44px] rounded-xl bg-violet-700 p-3 text-white" disabled={!confirmed}>Apply reviewed details to bill form</button>
    <button className="min-h-[44px] p-3" type="button" onClick={onCancel}>Cancel and enter manually</button>
  </form>;
}
