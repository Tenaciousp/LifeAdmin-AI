// Invented figures only. Never add details from a real bill.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {createRequire} from 'node:module';
import {readBillPhoto,confirmBillReview,applyReviewedBill,mergeBillPage,preserveReviewedFieldsOnInitialClassification} from './bill-intake.mjs';
import {recurringCost,billOverview} from './bill-overview.mjs';
import {fieldsFor} from './bill-types.mjs';
import {promptFields,taskAiPrompt} from './ai-handoff.mjs';
import {renewalSections} from './energy-renewal.mjs';

const gas={provider:'E.ON Next',amount:'140.00',contract_end_date:'2027-03-04',one_off_fee:'',fuel:'Gas',bill_charge:'100.00',annual_estimate:'800.25',
  bill_period:'1 Mar 2026 to 31 Mar 2026',unit_rate:'7.250p/kWh',standing_charge:'28.500p/day',annual_usage:'9000 kWh',exit_fee:'None',tariff:'Fixed',
  rate_change:'5.100p/kWh to 7.250p/kWh from 4 Mar 2026',rates_from:'2026-03-04'};
const electricity={...gas,amount:'',fuel:'Electricity',bill_charge:'113.15',annual_estimate:'1200.50',unit_rate:'9.000p/kWh and 35.500p/kWh',annual_usage:'2400 kWh day and 3500 kWh night',
  rate_change:'4.000p/kWh and 25.000p/kWh to 9.000p/kWh and 35.500p/kWh from 4 Mar 2026'};
const read=(fields,source='file')=>readBillPhoto({readBillPhoto:async()=>({status:'recognized',fields})},source);

test('a bill file returns validated energy fields and drops anything unexpected',async()=>{
 assert.deepEqual((await read(gas)).fields,gas);
 assert.deepEqual((await read(electricity)).fields,electricity);
 const dual={...gas,fuel:'Dual fuel',unit_rate:'Electricity 9.000p/kWh and 35.500p/kWh; Gas 7.250p/kWh',standing_charge:'Electricity 55.000p/day; Gas 28.500p/day',annual_usage:'Electricity 2400 kWh; Gas 9000 kWh'};
 assert.deepEqual((await read(dual)).fields,dual);
 const unsafe=await read({...gas,fuel:'PRIVATE',bill_charge:'12 PRIVATE',annual_estimate:'-5',bill_period:'1 PRIVATE ROAD',unit_rate:'PRIVATE 7p/kWh',standing_charge:'x',annual_usage:'PRIVATE',exit_fee:'PRIVATE',tariff:'PRIVATE TARIFF NAME',rate_change:'PRIVATE',rates_from:'PRIVATE',address:'PRIVATE',raw_text:'PRIVATE'});
 assert.deepEqual(unsafe.fields,{provider:'E.ON Next',amount:'140.00',contract_end_date:'2027-03-04',one_off_fee:''});
});
test('a password-protected PDF and an unreadable file each give a clear next step',async()=>{
 const fail=status=>readBillPhoto({readBillPhoto:async()=>({status})},'file');
 await assert.rejects(fail('locked'),/password/);
 await assert.rejects(fail('unreadable'),/file could not be read/);
});
test('review accepts an energy bill with a charge and no regular payment, and keeps each price separate',()=>{
 const safe=confirmBillReview(electricity,true);
 assert.equal(safe.amount,'');assert.equal(safe.bill_charge,'113.15');assert.equal(safe.billing_frequency,undefined);
 const form=applyReviewedBill({notes:'Keep'},electricity,true);
 assert.deepEqual(form,{notes:'Keep',provider:'E.ON Next',currency:'GBP',contract_expiry:'2027-03-04',utility_type:'Electricity',bill_charge:'113.15',annual_estimate:'1200.50',
  bill_period:gas.bill_period,unit_rate:electricity.unit_rate,standing_charge:gas.standing_charge,annual_usage:electricity.annual_usage,exit_fee:'None',tariff:'Fixed',rate_change:electricity.rate_change});
 const paid=applyReviewedBill({},gas,true);
 assert.equal(paid.amount,'140.00');assert.equal(paid.billing_frequency,'Monthly');assert.equal(paid.bill_charge,'100.00');
 assert.equal(confirmBillReview({...electricity,annual_estimate:'£1,200.50'},true).annual_estimate,'1200.50');
 assert.throws(()=>confirmBillReview({...electricity,bill_charge:'about 100'},true),/Check/);
 assert.throws(()=>confirmBillReview({provider:'E.ON Next',amount:'',contract_end_date:'',one_off_fee:''},true),/Check/);
});
test('reviewed energy values survive choosing the bill type',()=>{
 const next=preserveReviewedFieldsOnInitialClassification({bill_type_id:'gas',utility_type:'Gas'},applyReviewedBill({},gas,true));
 assert.equal(next.bill_charge,'100.00');assert.equal(next.rate_change,gas.rate_change);assert.equal(next.utility_type,'Gas');
});
test('pages photographed one by one combine, with the latest prices winning',()=>{
 const blank={provider:'',amount:'',contract_end_date:'',one_off_fee:''};
 const first={...blank,provider:'E.ON Next',fuel:'Gas',bill_charge:'100.00',annual_estimate:'800.25',unit_rate:'5.100p/kWh',standing_charge:'27.000p/day',contract_end_date:'2026-03-04',rates_from:'2026-03-01'};
 const second={...blank,fuel:'Gas',unit_rate:'7.250p/kWh',standing_charge:'28.500p/day',contract_end_date:'2027-03-04',rates_from:'2026-03-04',annual_usage:'9000 kWh'};
 assert.equal(mergeBillPage(first,second).needsSameBillConfirmation,true);
 const merged=mergeBillPage(first,second,new Set(),first,true);
 assert.deepEqual(merged.fields,{...first,...second,provider:'E.ON Next'});
 const earlier=mergeBillPage(second,first,new Set(),second,true).fields;
 assert.equal(earlier.unit_rate,'7.250p/kWh');assert.equal(earlier.contract_end_date,'2027-03-04');assert.equal(earlier.bill_charge,'100.00');
 assert.equal(mergeBillPage(first,second,new Set(['unit_rate']),first,true).fields.unit_rate,'5.100p/kWh');
});
test('a page from another energy bill is never combined',()=>{
 for(const page of [{...gas,bill_charge:'99.00'},{...electricity,bill_charge:'100.00'}]){
  const result=mergeBillPage(gas,page,new Set(),gas,true);
  assert.match(result.conflict,/separate bill/);assert.equal(result.fields,gas);
 }
});
test('forecast uses the yearly estimate, then the regular payment, and never one bill charge',()=>{
 const task=details=>({id:'x',title:'x',status:'Open',details:{currency:'GBP',...details}});
 const estimate=recurringCost(task({annual_estimate:'1,200.00',amount:'140',billing_frequency:'Monthly',bill_charge:'300'}));
 assert.equal(estimate.yearly,1200);assert.equal(estimate.monthly,100);assert.equal(estimate.estimate,true);
 assert.equal(recurringCost(task({amount:'140',billing_frequency:'Monthly',bill_charge:'300'})).yearly,1680);
 assert.equal(recurringCost(task({bill_charge:'300',billing_frequency:'Monthly'})),null);
 assert.equal(recurringCost(task({annual_estimate:'about 900'})),null);
 assert.equal(billOverview([task(applyReviewedBill({},gas,true)),task(applyReviewedBill({},electricity,true))]).totals[0].yearly.toFixed(2),'2000.75');
});
test('the energy form asks for the bill charge, regular payment and yearly estimate separately',()=>{
 const byId=Object.fromEntries(fieldsFor('energy_water','check_bill',{utility_type:'Gas'}).map(field=>[field.id,field.label]));
 assert.match(byId.amount,/Regular payment/);assert.match(byId.bill_charge,/Charges on this bill/);assert.match(byId.annual_estimate,/yearly estimate/);
 assert.ok(byId.bill_period);assert.ok(byId.rate_change);
 const broadband=fieldsFor('tv_broadband_mobile','check_bill',{}).map(field=>field.id);
 for(const id of ['bill_charge','annual_estimate','rate_change']) assert.ok(!broadband.includes(id),id);
});
test('the AI question includes dual fuel rates, usage, prices and what changed by default',()=>{
 const details={provider:'E.ON Next',utility_type:'Dual fuel',bill_group_id:'energy',electricity_usage:'2400',gas_usage:'9000',electricity_unit_rate:'35.5',gas_unit_rate:'7.25',
  electricity_standing_charge:'55',gas_standing_charge:'28.5',bill_charge:'100.00',annual_estimate:'2000.75',rate_change:gas.rate_change,what_happened:'Price rose in March',account_reference:'PRIVATE-1'};
 const prompt=taskAiPrompt({category_id:'energy_water',known_details:details});
 for(const line of ['Annual electricity use (kWh): 2400','Annual gas use (kWh): 9000','Electricity unit rate (p/kWh): 35.5','Gas unit rate (p/kWh): 7.25','Electricity standing charge (p/day): 55',
  'Gas standing charge (p/day): 28.5','Charges on this bill: 100.00',"Supplier's yearly estimate: 2000.75",'Price change on this bill: '+gas.rate_change,'What changed on your energy bill?: Price rose in March'])
  assert.ok(prompt.includes(line),line);
 assert.doesNotMatch(prompt,/PRIVATE-1/);
 assert.equal(promptFields({known_details:{service_type:'Broadband / internet',what_happened:'PRIVATE'}}).find(field=>field.key==='what_happened').selected,false);
});
test('renewal plans use the separate dual fuel fields when the combined ones are blank',()=>{
 const text=renewalSections({details:{provider:'Example Energy',utility_type:'Dual fuel',electricity_usage:'2400',gas_usage:'9000',electricity_unit_rate:'35.5',gas_unit_rate:'7.25',electricity_standing_charge:'55',gas_standing_charge:'28.5'}});
 assert.match(text.next_steps,/electricity 2400 kWh; gas 9000 kWh/);
 assert.match(text.things_to_check,/electricity 35\.5 p\/kWh; gas 7\.25 p\/kWh/);assert.match(text.things_to_check,/electricity 55 p\/day; gas 28\.5 p\/day/);
});

// Renders a component without a browser, so button and field behaviour is checked against the real source.
function mount(file,props,modules){
 const source=fs.readFileSync(new URL('../../'+file,import.meta.url),'utf8');
 const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX}}).outputText;
 const states=[],refs=[],exports={};let index=0,refIndex=0;
 vm.runInNewContext(compiled,{exports,document:{getElementById:()=>null},require:name=>name==='react'?{
  useState:initial=>{const i=index++;if(!(i in states))states[i]=initial;return [states[i],value=>{states[i]=value;}];},
  useRef:initial=>{const i=refIndex++;if(!(i in refs))refs[i]={current:initial};return refs[i];},useEffect:()=>{}}:modules(name)??createRequire(import.meta.url)(name)});
 return ()=>{index=0;refIndex=0;const nodes=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(n?.props){nodes.push(n);visit(n.props.children);}};visit(exports.default(props));return nodes;};
}
const text=node=>{const parts=[];const visit=n=>{if(Array.isArray(n))n.forEach(visit);else if(typeof n==='string')parts.push(n);else if(n?.props)visit(n.props.children);};visit(node);return parts.join('');};
test('a PDF or file is offered beside photos on the first page and on further pages',async()=>{
 for(const props of [{hero:true},{},{additional:true}]){
  const sources=[],reviews=[];
  const render=mount('BillPhotoIntake.tsx',{...props,onBusy:()=>{},onReview:fields=>{reviews.push(fields);}},name=>name==='@capacitor/core'?{Capacitor:{getPlatform:()=>'ios',isPluginAvailable:()=>true},registerPlugin:()=>({readBillPhoto:async({source})=>{sources.push(source);return {status:'recognized',fields:gas};}})}:name.includes('bill-intake')?{readBillPhoto}:name.includes('Feedback')?{LoadingSpinner:()=>null}:undefined);
  render().find(node=>node.type==='button'&&/PDF or file/.test(text(node))).props.onClick();
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(sources,['file']);assert.deepEqual(reviews,[gas]);
 }
});
test('the review shows energy values for checking and applies corrections; other bills show the original fields only',()=>{
 const modules=name=>name.includes('BillPhotoIntake')?{default:()=>null}:name.includes('lib/tabs')?{showTabFor:()=>{}}:name.includes('bill-intake')?{confirmBillReview,mergeBillPage}:undefined;
 const applied=[];
 const render=mount('BillPhotoReview.tsx',{candidates:electricity,onApply:value=>applied.push(value),onCancel:()=>{},onBusy:()=>{}},modules);
 const labels=render().filter(node=>node.type==='label').map(text).join('|');
 for(const label of ['Charges on this bill','yearly estimate','Unit rate','Standing charge','Annual usage','Price change']) assert.match(labels,new RegExp(label));
 assert.doesNotMatch(labels,/rates_from/);
 render().find(node=>node.props.value==='113.15').props.onChange({target:{value:'£114.00'}});
 render().find(node=>node.props.type==='checkbox').props.onChange({target:{checked:true}});
 render().find(node=>node.type==='form').props.onSubmit({preventDefault(){}});
 assert.equal(applied[0].bill_charge,'114.00');
 const plain=mount('BillPhotoReview.tsx',{candidates:{provider:'Sky',amount:'89.00',contract_end_date:'',one_off_fee:''},onApply:()=>{},onCancel:()=>{},onBusy:()=>{}},modules);
 assert.equal(plain().filter(node=>node.type==='input').length,5);
});
