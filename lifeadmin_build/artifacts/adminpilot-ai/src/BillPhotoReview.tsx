import {useEffect,useState} from 'react';
import { showTabFor } from './lib/tabs';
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
  const [pendingPage,setPendingPage]=useState<IntakeFields|null>(null);
  function reviewPage(page:IntakeFields, sameBillConfirmed=false) {
    const result=mergeBillPage(fields,page,edited,identity,sameBillConfirmed);
    setConfirmed(false);
    setError('');
    setConflict(result.conflict);
    setPendingPage(result.needsSameBillConfirmation ? page : null);
    if (result.conflict || result.needsSameBillConfirmation) return false;
    setFields(result.fields);
    setIdentity(result.identity);
    return true;
  }
  useEffect(() => { const heading=document.getElementById('bill-photo-review-heading'); showTabFor(heading); heading?.focus(); heading?.scrollIntoView({behavior:'auto',block:'start'}); }, []);
  const labels:Partial<Record<keyof IntakeFields,string>>={provider:'Provider',amount:'Monthly amount (GBP)',contract_end_date:'Contract end date (optional)',one_off_fee:'Separate one-off fee (GBP, optional)'};
  // Shown only when the page supplied them, so other bills keep the short form.
  const energyLabels:Partial<Record<keyof IntakeFields,string>>={fuel:'Fuel',bill_charge:'Charges on this bill (GBP)',annual_estimate:"Supplier's yearly estimate (GBP)",bill_period:'Dates covered by the bill',unit_rate:'Unit rate',standing_charge:'Standing charge',annual_usage:'Annual usage',rate_change:'Price change on this bill',tariff:'Tariff type',exit_fee:'Exit fee'};
  const energyKeys=(Object.keys(energyLabels) as (keyof IntakeFields)[]).filter(key=>fields[key]!==undefined);
  const isEnergy=energyKeys.length>0;
  return <form aria-label="Review extracted bill details" onSubmit={event=>{event.preventDefault();if(busy||pendingPage)return;try {onApply(confirmBillReview(fields,confirmed));}catch {setError('Check every field and confirm your review before applying.');}}}>
    <h2 id="bill-photo-review-heading" tabIndex={-1} className="text-xl font-bold focus-visible:outline focus-visible:outline-2 focus-visible:outline-violet-700">Check the bill details</h2>
    <p>Check each value against your bill. {isEnergy ? 'The provider and at least one amount are required. Monthly amount means your regular payment, such as a Direct Debit, not the charge on one bill. Leave unknown values blank.' : 'Provider and monthly amount are required. Leave an unknown contract date or one-off fee blank.'} Account references and the original image or text are excluded. Applying these details fills the bill form; use its save action to store the bill.</p>
    {pendingPage ? <section aria-label="Check the additional page" className="mt-3 rounded-xl border p-4">
      <p role="status">This page has no provider or monthly amount. Does this page belong to the same bill?</p>
      <ul>
        {pendingPage.contract_end_date && !edited.has('contract_end_date') && !fields.contract_end_date && <li>Contract end date: {pendingPage.contract_end_date}</li>}
        {pendingPage.one_off_fee && !edited.has('one_off_fee') && !fields.one_off_fee && <li>Separate one-off fee: £{pendingPage.one_off_fee}</li>}
        {(Object.keys(energyLabels) as (keyof IntakeFields)[]).filter(key=>pendingPage[key]&&!edited.has(key)&&pendingPage[key]!==fields[key]).map(key=><li key={key}>{energyLabels[key]}: {pendingPage[key]}</li>)}
      </ul>
      <button type="button" className="min-h-[44px] rounded-xl border px-4" onClick={()=>reviewPage(pendingPage,true)}>Yes, add to this bill</button>
      <button type="button" className="min-h-[44px] px-4" onClick={()=>setPendingPage(null)}>Discard this page and edit manually</button>
    </section> : <BillPhotoIntake additional onBusy={value=>{setBusy(value);if(value){setConfirmed(false);setConflict('');setError('');}onBusy(value);}} onReview={page=>reviewPage(page)}/>}
    {conflict && <p role="alert">{conflict}</p>}
    {[...(Object.keys(labels) as (keyof IntakeFields)[]),...energyKeys].map(key=><label className="mt-3 block" key={key}>{labels[key]??energyLabels[key]}<input className="mt-1 min-h-[44px] w-full rounded-xl border p-3" type={key==='contract_end_date'?'date':'text'} inputMode={key==='amount'||key==='one_off_fee'||key==='bill_charge'||key==='annual_estimate'?'decimal':undefined} maxLength={160} value={fields[key]??''} disabled={busy||!!pendingPage} onChange={event=>{setFields({...fields,[key]:event.target.value});setEdited(previous=>new Set(previous).add(key));setConfirmed(false);setError('');}} /></label>)}
    <label className="mt-3 flex min-h-[44px] items-center gap-2"><input type="checkbox" aria-label="I checked these values against my bill. This is a monthly bill in GBP." className="h-5 w-5 shrink-0" checked={confirmed} disabled={busy||!!pendingPage} onChange={event=>{setConfirmed(event.target.checked);setError('');}} />I checked these values against my bill. This is a monthly bill in GBP.</label>
    {busy && <p role="status" aria-busy="true">Reading another page. Wait, then check all values again.</p>}
    {error && <p role="alert">{error}</p>}
    <button className="min-h-[44px] rounded-xl bg-violet-700 p-3 text-white" disabled={!confirmed||busy||!!pendingPage}>Apply reviewed details to bill form</button>
    <button className="min-h-[44px] p-3" type="button" disabled={busy} onClick={onCancel}>Cancel and enter manually</button>
  </form>;
}
