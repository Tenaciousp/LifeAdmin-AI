import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {createRequire} from 'node:module';
import {mapBillText,confirmBillReview,intakeDate,mergeBillPage,preserveReviewedFieldsOnInitialClassification} from './bill-intake.mjs';
import {openLocalStore} from './storage.mjs';
import {IDBFactory} from 'fake-indexeddb';
const require=createRequire(import.meta.url);
const raw='Provider: Example Broadband\nMonthly price: £89\nContract end date: 31 January 2027\nOne-off fee: £20\nAccount reference: FICTIONAL-12345\nAddress: FICTIONAL PRIVATE ADDRESS';
const fields={provider:'Example Broadband',amount:'89.00',contract_end_date:'2027-01-31',one_off_fee:'20.00'};
test('fabricated UK renewal maps only explicit fields and separates fee from monthly price',()=>{
 assert.deepEqual(mapBillText({status:'recognized',text:raw}).fields,fields);
 assert.doesNotMatch(JSON.stringify(mapBillText({status:'recognized',text:raw})),/FICTIONAL|Account reference|Address/);
 assert.throws(()=>confirmBillReview(fields,false),/Confirm/);
 assert.deepEqual(confirmBillReview({...fields,account_reference:'FICTIONAL-12345',raw_text:raw},true),{...fields,currency:'GBP',billing_frequency:'Monthly'});
});
test('ambiguous prices and dates, impossible dates and unlabeled totals are not inferred',()=>{
 for(const text of ['Monthly price: £89 or £99','Monthly price: £89\nMonthly price: £99','Monthly price: 89','Total £89']) assert.equal(mapBillText({status:'recognized',text}).fields.amount,'');
 for(const text of ['01/02/2027','31 February 2027','2027-02-30','next January']) assert.equal(intakeDate(text),'');
 assert.equal(mapBillText({status:'recognized',text:'Contract end date: 31 January 2027\nContract end date: 28 February 2027'}).fields.contract_end_date,'');
 assert.throws(()=>confirmBillReview({...fields,amount:'89 or 99'},true),/Check/);
});
test('cancel, unreadable, oversized and unrecognized inputs return manual fallback without raw content',()=>{
 for(const result of [null,{status:'cancelled',text:raw},{status:'unreadable',text:raw},{status:'recognized',text:''},{status:'recognized',text:'x'.repeat(20001)},{status:'recognized',text:'FICTIONAL-12345'}]) {
  const mapped=mapBillText(result); assert.equal(mapped.status,'manual'); assert.doesNotMatch(JSON.stringify(mapped),/FICTIONAL|raw_text/);
 }
});
test('only confirmed safe fields reach local records, exported backups and AI preparation',async()=>{
 const {workflowPrompt,initialWorkflow}=await import('./bill-workflow.mjs');
 const store=await openLocalStore({indexedDB:new IDBFactory()});
 const baseline=await store.read();mapBillText({status:'cancelled',text:raw});assert.deepEqual(await store.read(),baseline);
 const details=confirmBillReview(mapBillText({status:'recognized',text:raw}).fields,true);
 const bill={id:'photo-fixture',title:'Fictional broadband',category_id:'tv_broadband_phone',goal_id:'reduce_price',details};
 await store.createTask(bill);
 for(const text of [JSON.stringify(await store.read()),await store.exportBackup(),workflowPrompt(bill,initialWorkflow(bill))]) assert.doesNotMatch(text,/FICTIONAL-12345|PRIVATE ADDRESS|Account reference:/);
 store.close();
});
test('review component edits reset consent, explicit confirmation applies only safe fields, cancel does not apply',()=>{
 const source=fs.readFileSync(new URL('../../BillPhotoReview.tsx',import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={},states=[],effects=[],focusEvents=[];let index=0,applied=[],cancelled=0,mounted=false;
 const heading={focus:()=>focusEvents.push('focus'),scrollIntoView:options=>focusEvents.push(options.block)};
 vm.runInNewContext(compiled,{exports,document:{getElementById:id=>id==='bill-photo-review-heading'?heading:null},require:name=>name==='react'?{
  useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],value=>{states[i]=value;}];},
  useEffect:effect=>{if(!mounted)effects.push(effect);}
 }:name.includes('BillPhotoIntake')?{default:()=>null}:name.includes('lib/tabs')?{showTabFor:()=>{}}:name.includes('bill-intake')?{confirmBillReview,mergeBillPage}:require(name)});
 const render=()=>{index=0;const tree=exports.default({candidates:fields,onApply:v=>applied.push(v),onCancel:()=>cancelled++});const nodes=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(n?.props){nodes.push(n);visit(n.props.children);}};visit(tree);effects.splice(0).forEach(effect=>effect());mounted=true;return nodes;};
 let nodes=render();assert.deepEqual(focusEvents,['focus','start']);nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}});assert.equal(applied.length,0);
 nodes=render();nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});
 nodes=render();nodes.find(n=>n.type==='input'&&n.props.value==='89.00').props.onChange({target:{value:'88.00'}});
 nodes=render();assert.equal(nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.checked,false);
 nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});
 nodes=render();nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(applied[0].amount,'88.00');assert.equal(Object.keys(applied[0]).length,6);
 nodes.find(n=>n.type==='button'&&n.props.type==='button').props.onClick();assert.equal(cancelled,1);assert.equal(applied.length,1);assert.deepEqual(focusEvents,['focus','start']);
});

test('confirmed review fills the unsaved form using the existing contract diary field and preserves unrelated edits',async()=>{
 const {applyReviewedBill}=await import('./bill-intake.mjs');
 const original={bill_type:'Broadband',country:'United Kingdom',renewal_date:'2027-01-20',custom:'Retain typed value',provider:'Old provider'};
 const before=structuredClone(original);
 assert.throws(()=>applyReviewedBill(original,fields,false),/Confirm/);
 assert.deepEqual(original,before);
 const next=applyReviewedBill(original,{...fields,account_reference:'FICTIONAL-12345',raw_text:raw},true);
 assert.equal(next.contract_expiry,'2027-01-31');assert.equal(next.one_off_fee,'20.00');
 assert.equal(next.amount,'89.00');assert.equal(next.provider,'Example Broadband');
 assert.equal(next.custom,original.custom);assert.equal(next.renewal_date,original.renewal_date);
 assert.doesNotMatch(JSON.stringify(next),/FICTIONAL-12345|PRIVATE ADDRESS|raw_text|contract_end_date/);
 assert.deepEqual(original,before);
});

test('native photo bridge returns validated allowlisted candidates and never private source material',async()=>{
 const {readBillPhoto}=await import('./bill-intake.mjs');
 const bridge={readBillPhoto:async input=>{assert.deepEqual(input,{source:'photos'});return {status:'recognized',fields:{...fields,account_reference:'PRIVATE-123',raw_text:raw},text:raw,image:'PRIVATE-PHOTO'};}};
 const result=await readBillPhoto(bridge,'photos');
 assert.deepEqual(result,{status:'review',fields});
 assert.doesNotMatch(JSON.stringify(result),/PRIVATE|FICTIONAL|image|raw_text|account_reference/);
 const unsafe=await readBillPhoto({readBillPhoto:async()=>({status:'recognized',fields:{provider:'Account reference PRIVATE',amount:'89 or 99',contract_end_date:'2027-02-31',one_off_fee:'-2'}})},'camera');
 assert.deepEqual(Object.values(unsafe.fields),['','','','']);
});
test('native cancellation and permission or recognition failures never apply to a bill',async()=>{
 const {readBillPhoto}=await import('./bill-intake.mjs');
 for(const status of ['denied','unavailable','unreadable']) await assert.rejects(readBillPhoto({readBillPhoto:async()=>({status,text:raw})},'photos'));
 assert.equal((await readBillPhoto({readBillPhoto:async()=>({status:'cancelled',text:raw})},'photos')).status,'cancelled');
 let calls=0;await assert.rejects(readBillPhoto({readBillPhoto:async()=>{calls++;}},'invalid'));assert.equal(calls,0);
});
test('missing optional date and fee remain unknown and do not erase existing form values',async()=>{
 const {applyReviewedBill}=await import('./bill-intake.mjs');
 const partial={provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''};
 assert.equal(confirmBillReview(partial,true).one_off_fee,'');
 const current={contract_expiry:'2027-01-31',one_off_fee:'5.00',notes:'Keep my notes'};
 assert.deepEqual(applyReviewedBill(current,partial,true),{...current,provider:'Sky',amount:'89.00',currency:'GBP',billing_frequency:'Monthly'});
 assert.throws(()=>confirmBillReview({...partial,contract_end_date:'2027-02-31'},true));
});

test('photo chooser presents review only after recognition, locks other bill actions and allows retry after cancel',async()=>{
 const source=fs.readFileSync(new URL('../../BillPhotoIntake.tsx',import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const {readBillPhoto}=await import('./bill-intake.mjs');
 const states=[],refs=[];let index=0,refIndex=0,reviews=[],locks=[],response={status:'cancelled'},calls=0;
 const exports={};
 vm.runInNewContext(compiled,{exports,require:name=>name==='react'?{
  useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],value=>{states[i]=value;}];},
  useRef:initial=>{const i=refIndex++;if(!(i in refs))refs[i]={current:initial};return refs[i];}
 }:name==='@capacitor/core'?{Capacitor:{getPlatform:()=> 'ios',isPluginAvailable:()=>true},registerPlugin:()=>({readBillPhoto:async()=>{calls++;return response;}})}:name.includes('bill-intake')?{readBillPhoto}:name.includes('Feedback')?{LoadingSpinner:()=>null}:require(name)});
 const render=()=>{index=0;refIndex=0;const tree=exports.default({onReview:v=>reviews.push(v),onBusy:v=>locks.push(v)});const nodes=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(n?.props){nodes.push(n);visit(n.props.children);}};visit(tree);return nodes;};
 let nodes=render();nodes.find(n=>n.type==='button').props.onClick();
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(reviews.length,0);assert.deepEqual(locks,[true,false]);
 assert.ok(render().some(n=>n.props.role==='status'&&String(n.props.children).includes('cancelled')));
 response={status:'recognized',fields};nodes=render();nodes.find(n=>n.type==='button').props.onClick();
 assert.equal(render().find(n=>n.type==='button').props.disabled,true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(reviews,[fields]);assert.equal(calls,2);assert.equal(locks.at(-1),false);
});


test('distinct synthetic pages add a missing field while preserving corrected values and deliberate clears',()=>{
 const first={provider:'Fictional Energy',amount:'89.00',contract_end_date:'',one_off_fee:'20.00'};
 const corrected={...first,amount:'88.00',one_off_fee:''};
 const page2={provider:'Fictional Energy',amount:'89.00',contract_end_date:'2027-05-05',one_off_fee:'25.00'};
 const merged=mergeBillPage(corrected,page2,new Set(['amount','one_off_fee']),first);
 assert.equal(merged.conflict,'');
 assert.deepEqual(merged.fields,{...corrected,contract_end_date:'2027-05-05'});
});
test('cropped date and fee require a same-bill decision and preserve edited values',()=>{
 const identity={provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''};
 const previous={...identity,amount:'85.00'};
 const page={provider:'',amount:'',contract_end_date:'2027-03-31',one_off_fee:'15.00'};
 const edited=new Set(['amount']);
 const pending=mergeBillPage(previous,page,edited,identity);
 assert.equal(pending.needsSameBillConfirmation,true);
 assert.equal(pending.fields,previous);
 assert.equal(pending.identity,identity);
 const accepted=mergeBillPage(previous,page,edited,identity,true);
 assert.deepEqual(accepted.fields,{...previous,contract_end_date:'2027-03-31',one_off_fee:'15.00'});
 assert.deepEqual(accepted.identity,identity);
 const clearedFee=mergeBillPage(previous,page,new Set(['amount','one_off_fee']),identity,true);
 assert.equal(clearedFee.fields.one_off_fee,'');
 for(const conflicting of [{...page,provider:'Other Broadband'},{...page,amount:'90.00'}]){
  const rejected=mergeBillPage(previous,conflicting,edited,identity,true);
  assert.ok(rejected.conflict);
  assert.equal(rejected.fields,previous);
 }
});
test('different-provider or conflicting-amount pages never contribute dates or fees',()=>{
 const original={provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''};
 for(const page of [
  {provider:'Other Fictional Provider',amount:'89.00',contract_end_date:'2027-05-05',one_off_fee:'40.00'},
  {provider:'Sky',amount:'42.00',contract_end_date:'2027-05-05',one_off_fee:'40.00'}
 ]) {
  const result=mergeBillPage(original,page,new Set());
  assert.ok(result.conflict);
  assert.equal(result.fields,original);
  assert.equal(result.fields.contract_end_date,'');
  assert.equal(result.fields.one_off_fee,'');
 }
});
function setupAdditionalPageReview(){
 const source=fs.readFileSync(new URL('../../BillPhotoReview.tsx',import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const exports={},states=[];let index=0,applied=[];
 vm.runInNewContext(compiled,{exports,document:{getElementById:()=>null},require:name=>name==='react'?{
  useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],value=>{states[i]=typeof value==='function'?value(states[i]):value;}];},
  useEffect:()=>{}
 }:name.includes('BillPhotoIntake')?{default:()=>null}:name.includes('lib/tabs')?{showTabFor:()=>{}}:name.includes('bill-intake')?{confirmBillReview,mergeBillPage}:require(name)});
 const candidates={provider:'Fictional Energy',amount:'89.00',contract_end_date:'',one_off_fee:''};
 const render=()=>{index=0;const tree=exports.default({candidates,onApply:value=>applied.push(value),onCancel(){},onBusy(){}});const nodes=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(n?.props){nodes.push(n);visit(n.props.children);}};visit(tree);return nodes;};
 return {render,applied};
}

test('additional-page review resets consent and blocks apply while reading',()=>{
 const {render,applied}=setupAdditionalPageReview();
 let nodes=render();
 nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.onChange({target:{checked:true}});
 nodes=render();assert.equal(nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.checked,true);
 const intakeProps=nodes.find(n=>n.props.additional).props;
 intakeProps.onBusy(true);nodes=render();
 assert.equal(nodes.find(n=>n.type==='button'&&String(n.props.children).includes('Apply')).props.disabled,true);
 assert.ok(nodes.filter(n=>n.type==='input'&&n.props.type==='text').every(n=>n.props.disabled));
 nodes.find(n=>n.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(applied.length,0);
 intakeProps.onBusy(false);
 intakeProps.onReview({provider:'Fictional Energy',amount:'89.00',contract_end_date:'2027-05-05',one_off_fee:''});
 nodes=render();
 assert.equal(nodes.find(n=>n.type==='input'&&n.props.type==='checkbox').props.checked,false);
 assert.equal(nodes.find(n=>n.type==='input'&&n.props.type==='date').props.value,'2027-05-05');
});

test('cropped page discard and acceptance each preserve edits and require fresh final consent',()=>{
 const {render,applied}=setupAdditionalPageReview();
 const find=(predicate)=>render().find(predicate).props;
 const intake=()=>find(n=>n.props.additional);
 const button=text=>find(n=>n.type==='button'&&n.props.children===text);
 const input=type=>find(n=>n.type==='input'&&n.props.type===type);
 const cropped={provider:'',amount:'',contract_end_date:'2027-03-31',one_off_fee:'15.00'};
 find(n=>n.type==='input'&&n.props.value==='89.00').onChange({target:{value:'85.00'}});
 for(const action of ['Discard this page and edit manually','Yes, add to this bill']){
  input('checkbox').onChange({target:{checked:true}});
  const picker=intake();
  picker.onBusy(true);
  assert.equal(picker.onReview(cropped),false);
  picker.onBusy(false);
  assert.equal(input('date').value,'');
  assert.equal(input('checkbox').disabled,true);
  assert.equal(button('Apply reviewed details to bill form').disabled,true);
  find(n=>n.type==='form').onSubmit({preventDefault(){}});
  assert.equal(applied.length,0);
  button(action).onClick();
  assert.equal(input('checkbox').checked,false);
  if(action.startsWith('Discard'))assert.equal(input('date').value,'');
 }
 assert.equal(input('date').value,'2027-03-31');
 assert.equal(button('Apply reviewed details to bill form').disabled,true);
 input('checkbox').onChange({target:{checked:true}});
 find(n=>n.type==='form').onSubmit({preventDefault(){}});
 assert.equal(applied.length,1);
 assert.equal(applied[0].amount,'85.00');
 assert.equal(applied[0].one_off_fee,'15.00');
});

test('cleared identity fields reject incompatible pages and preserve candidate values',()=>{
 const identity={provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''};
 for(const [key,previous,page] of [
 ['provider',{...identity,provider:''},{provider:'Virgin Media',amount:'89.00',contract_end_date:'2027-03-31',one_off_fee:'15.00'}],
 ['amount',{...identity,amount:''},{provider:'Sky',amount:'99.00',contract_end_date:'2027-03-31',one_off_fee:'15.00'}]
 ]) {
  const result=mergeBillPage(previous,page,new Set([key]),identity);
  assert.ok(result.conflict);assert.deepEqual(result.fields,previous);
  assert.equal(result.fields.contract_end_date,'');assert.equal(result.fields.one_off_fee,'');
 }
});
test('identity learned on a later page survives correction for a third same-bill page',()=>{
 const first=mergeBillPage({provider:'',amount:'',contract_end_date:'2027-03-31',one_off_fee:''},{provider:'',amount:'',contract_end_date:'2027-03-31',one_off_fee:''});
 const second=mergeBillPage(first.fields,{provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''},new Set(),first.identity);
 const third=mergeBillPage({...second.fields,amount:'85.00'},{provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:'15.00'},new Set(['amount']),second.identity);
 assert.equal(third.conflict,'');assert.equal(third.fields.amount,'85.00');assert.equal(third.fields.one_off_fee,'15.00');
});


test('first classification preserves only fields from a confirmed untyped photo review',()=>{
 const typeDefaults={bill_group_id:'phone_internet_tv',bill_type_id:'broadband',bill_type:'Broadband / internet',service_type:'Broadband / internet',provider:'',amount:'',contract_expiry:'',one_off_fee:'',tariff:'new-type-default'};
 const reviewed={provider:'Sky',amount:'85.00',contract_expiry:'2027-03-31',one_off_fee:'15.00',currency:'GBP',billing_frequency:'Monthly',account_reference:'PRIVATE'};
 const result=preserveReviewedFieldsOnInitialClassification(typeDefaults,reviewed);
 assert.deepEqual(result,{...typeDefaults,provider:'Sky',amount:'85.00',contract_expiry:'2027-03-31',one_off_fee:'15.00',currency:'GBP',billing_frequency:'Monthly'});
 assert.equal(result.account_reference,undefined);
});
test('drafts without confirmed untyped photo provenance keep fresh type defaults',()=>{
 const typeDefaults={bill_group_id:'phone_internet_tv',bill_type_id:'broadband',service_type:'Broadband / internet',provider:'',amount:'',one_off_fee:''};
 assert.deepEqual(preserveReviewedFieldsOnInitialClassification(typeDefaults,null),typeDefaults);
});
