import {useRef, useState} from 'react';
import {Capacitor, registerPlugin} from '@capacitor/core';
import {readBillPhoto} from './lib/offline/bill-intake.mjs';
import type {IntakeFields} from './lib/offline/bill-intake.mjs';
import {LoadingSpinner} from './Feedback';

const photo = registerPlugin<{readBillPhoto(input:{source:'photos'|'camera'}):Promise<unknown>}>('LifeAdminBillPhoto');
export default function BillPhotoIntake({onReview,onBusy,additional=false}:{additional?:boolean;onBusy:(busy:boolean)=>void;onReview:(fields:IntakeFields)=>boolean|void}) {
  const active = useRef(false);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const supported = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LifeAdminBillPhoto');
  async function select(source:'photos'|'camera') {
    if (active.current) return;
    active.current = true; setBusy(true); onBusy(true); setMessage(''); setError('');
    try {
      const result = await readBillPhoto(photo,source);
      if (result.status === 'cancelled') setMessage('Photo selection cancelled. Your bill details are unchanged.');
      else {
        const accepted = onReview(result.fields);
        if (additional && accepted !== false) setMessage('Page read. Check the details below. Existing values were kept.');
      }
    } catch (failure) {
      // Native errors are not displayed: file paths and image content do not belong in the UI.
      setError(failure instanceof Error && /^(Camera access is off|A camera is unavailable|The photo could not be read)/.test(failure.message)
        ? failure.message : 'The photo could not be opened. Try again or enter the bill manually.');
    } finally { active.current=false; setBusy(false); onBusy(false); }
  }
  return <section aria-label="Read a bill photo" className="mt-3 rounded-xl border border-violet-200 bg-violet-50 p-4">
    <h4 className="font-semibold text-violet-950">{additional ? 'Add another bill page' : 'Add details from a bill photo'}</h4>
    <p className="mt-2 text-sm text-slate-700">For monthly bills in GBP. Read a clear photo on this device, then check the details before applying. Photos are not uploaded or kept by HomeAdmin. Unknown values stay blank.</p>
    {supported ? <div className="mt-3 flex flex-wrap gap-3">
      <button type="button" disabled={busy} onClick={()=>void select('photos')} className="min-h-[44px] rounded-xl bg-violet-700 px-4 py-2 font-semibold text-white disabled:opacity-50">{additional ? 'Choose another page' : 'Choose bill photo'}</button>
      <button type="button" disabled={busy} onClick={()=>void select('camera')} className="min-h-[44px] rounded-xl border border-violet-400 bg-white px-4 py-2 font-semibold text-violet-900 disabled:opacity-50">{additional ? 'Photograph another page' : 'Take bill photo'}</button>
    </div> : <p className="mt-2 text-sm text-slate-700">Photo reading is available in the HomeAdmin iPhone and iPad app. Enter details manually here.</p>}
    {busy && <p role="status" aria-busy="true" className="mt-3 flex items-center gap-2"><LoadingSpinner/>Choose a photo, then wait while the text is read on your device…</p>}
    {message && <p role="status" className="mt-3">{message}</p>}
    {error && <p role="alert" className="mt-3 text-red-900">{error}</p>}
  </section>;
}
