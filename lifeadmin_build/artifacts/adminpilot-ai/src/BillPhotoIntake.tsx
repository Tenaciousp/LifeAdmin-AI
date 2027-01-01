import {useRef, useState} from 'react';
import {Capacitor, registerPlugin} from '@capacitor/core';
import {readBillPhoto} from './lib/offline/bill-intake.mjs';
import type {BillSource,IntakeFields} from './lib/offline/bill-intake.mjs';
import {Camera, FileText, ImageUp} from 'lucide-react';
import {LoadingSpinner} from './Feedback';

const photo = registerPlugin<{readBillPhoto(input:{source:BillSource}):Promise<unknown>}>('LifeAdminBillPhoto');
export default function BillPhotoIntake({onReview,onBusy,additional=false,hero=false}:{additional?:boolean;hero?:boolean;onBusy:(busy:boolean)=>void;onReview:(fields:IntakeFields)=>boolean|void}) {
  const active = useRef(false);
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState('');
  const [error,setError] = useState('');
  const supported = Capacitor.getPlatform() === 'ios' && Capacitor.isPluginAvailable('LifeAdminBillPhoto');
  async function select(source:BillSource) {
    if (active.current) return;
    active.current = true; setBusy(true); onBusy(true); setMessage(''); setError('');
    try {
      const result = await readBillPhoto(photo,source);
      if (result.status === 'cancelled') setMessage(source==='file' ? 'File selection cancelled. Your bill details are unchanged.' : 'Photo selection cancelled. Your bill details are unchanged.');
      else {
        const accepted = onReview(result.fields);
        if (additional && accepted !== false) setMessage('Page read. Check the details below. Existing values were kept.');
      }
    } catch (failure) {
      // Native errors are not displayed: file paths and image content do not belong in the UI.
      setError(failure instanceof Error && /^(Camera access is off|A camera is unavailable|The photo could not be read|The file could not be read|This PDF needs a password)/.test(failure.message)
        ? failure.message : `The ${source==='file' ? 'file' : 'photo'} could not be opened. Try again or enter the bill manually.`);
    } finally { active.current=false; setBusy(false); onBusy(false); }
  }
  if (hero) return <section aria-label="Read a bill photo" className="mt-4 rounded-2xl border-2 border-violet-300 bg-gradient-to-b from-violet-50 to-white p-5">
    <div className="flex items-start gap-3"><span aria-hidden="true" className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-violet-700 text-white"><Camera size={26}/></span><div className="min-w-0"><h3 className="text-xl font-bold text-violet-950">Scan or upload your bill</h3><p className="mt-1 text-slate-700">HomeAdmin reads the provider, amounts and dates from a photo or PDF. You check every value before saving.</p></div></div>
    {supported ? <div className="mt-4 grid gap-3 sm:grid-cols-2">
      <button type="button" disabled={busy} onClick={()=>void select('camera')} className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl bg-violet-700 px-4 py-3 text-lg font-semibold text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 disabled:opacity-50"><Camera aria-hidden="true" size={22}/>Take bill photo</button>
      <button type="button" disabled={busy} onClick={()=>void select('photos')} className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl border-2 border-violet-700 bg-white px-4 py-3 text-lg font-semibold text-violet-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 disabled:opacity-50"><ImageUp aria-hidden="true" size={22}/>Choose bill photo</button>
      <button type="button" disabled={busy} onClick={()=>void select('file')} className="flex min-h-[56px] items-center justify-center gap-2 rounded-xl border-2 border-violet-700 bg-white px-4 py-3 text-lg font-semibold text-violet-900 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-violet-700 disabled:opacity-50 sm:col-span-2"><FileText aria-hidden="true" size={22}/>Choose PDF or file</button>
    </div> : <p className="mt-4 rounded-xl bg-white p-3 text-slate-700">Photo reading works in the HomeAdmin iPhone and iPad app. On this device, type the details below.</p>}
    <p className="mt-3 text-sm text-slate-600">Monthly bills in GBP. Photos and PDFs are read on this device and never uploaded or kept. Unknown values stay blank.</p>
    {busy && <p role="status" aria-busy="true" className="mt-3 flex items-center gap-2"><LoadingSpinner/>Reading your bill on this device…</p>}
    {message && <p role="status" className="mt-3">{message}</p>}
    {error && <p role="alert" className="mt-3 text-red-900">{error}</p>}
  </section>;
  return <section aria-label="Read a bill photo" className="mt-3 rounded-xl border border-violet-200 bg-violet-50 p-4">
    <h4 className="font-semibold text-violet-950">{additional ? 'Add another bill page' : 'Scan a bill page'}</h4>
    <p className="mt-2 text-sm text-slate-700">For monthly bills in GBP. Read a clear photo or PDF on this device, then check the details before applying. Photos and files are not uploaded or kept by HomeAdmin. Unknown values stay blank.</p>
    {supported ? <div className="mt-3 flex flex-wrap gap-3">
      <button type="button" disabled={busy} onClick={()=>void select('photos')} className="min-h-[44px] rounded-xl bg-violet-700 px-4 py-2 font-semibold text-white disabled:opacity-50">{additional ? 'Choose another page' : 'Choose bill photo'}</button>
      <button type="button" disabled={busy} onClick={()=>void select('camera')} className="min-h-[44px] rounded-xl border border-violet-400 bg-white px-4 py-2 font-semibold text-violet-900 disabled:opacity-50">{additional ? 'Photograph another page' : 'Take bill photo'}</button>
      <button type="button" disabled={busy} onClick={()=>void select('file')} className="min-h-[44px] rounded-xl border border-violet-400 bg-white px-4 py-2 font-semibold text-violet-900 disabled:opacity-50">Choose PDF or file</button>
    </div> : <p className="mt-2 text-sm text-slate-700">Photo reading is available in the HomeAdmin iPhone and iPad app. Enter details manually here.</p>}
    {busy && <p role="status" aria-busy="true" className="mt-3 flex items-center gap-2"><LoadingSpinner/>Choose a photo or file, then wait while the text is read on your device…</p>}
    {message && <p role="status" className="mt-3">{message}</p>}
    {error && <p role="alert" className="mt-3 text-red-900">{error}</p>}
  </section>;
}
