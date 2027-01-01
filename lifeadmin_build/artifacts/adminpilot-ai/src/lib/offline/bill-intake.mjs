// On-device OCR boundary. Return only reviewed-field candidates, never OCR text or identifiers.
const months = ['January','February','March','April','May','June','July','August','September','October','November','December'];
export function intakeDate(value) {
  if (typeof value !== 'string') return '';
  let iso = value.trim();
  const written = iso.match(/^(\d{1,2}) ([A-Za-z]+) (\d{4})$/);
  if (written) {
    const month = months.findIndex(name => name.toLowerCase() === written[2].toLowerCase());
    if (month < 0) return '';
    iso = `${written[3]}-${String(month+1).padStart(2,'0')}-${written[1].padStart(2,'0')}`;
  }
  if (!/^20\d{2}-\d{2}-\d{2}$/.test(iso)) return '';
  const date = new Date(iso+'T00:00:00Z');
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0,10) === iso ? iso : '';
}
const amount = value => typeof value === 'string' && /^(?:0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value.trim()) ? Number(value).toFixed(2) : '';
const provider = value => typeof value === 'string' && /^[A-Za-z][A-Za-z0-9 &.'()-]{1,79}$/.test(value.trim()) && !/account|reference|password|address|email/i.test(value) ? value.trim() : '';
const blank = () => ({provider:'', amount:'', contract_end_date:'', one_off_fee:''});
// Energy bills add these values. Each pattern admits one printed format, so names and addresses never match.
const day = '\\d{1,2} [A-Z][a-z]{2} 20\\d{2}', fuelName = '(?:Electricity|Gas) ', rate = '\\d{1,3}\\.\\d{1,4}p/kWh', rates = `${rate}(?: and ${rate}){0,3}`;
const perFuel = value => new RegExp(`^(?:${value}|${fuelName}${value}(?:; ${fuelName}${value})?)$`);
const matching = pattern => value => typeof value === 'string' && pattern.test(value) ? value : '';
const energyFormats = {
  fuel:matching(/^(?:Gas|Electricity|Dual fuel)$/), bill_charge:amount, annual_estimate:amount,
  bill_period:matching(new RegExp(`^${day} to ${day}$`)), unit_rate:matching(perFuel(rates)),
  standing_charge:matching(perFuel('\\d{1,3}\\.\\d{1,4}p/day')), annual_usage:matching(perFuel('\\d{1,7} kWh(?: day| night)?(?: and \\d{1,7} kWh night)?')),
  rate_change:matching(perFuel(`${rates} to ${rates} from ${day}`)), tariff:matching(/^(?:Fixed|Standard variable|Tracker)$/),
  exit_fee:matching(/^(?:None|£ ?\d{1,4}(?:\.\d{2})?)$/), rates_from:intakeDate,
};
// Details that belong to one set of prices. They move together when a later page shows newer prices.
const priceKeys = ['unit_rate','standing_charge','tariff','exit_fee','rate_change','contract_end_date','rates_from'];
const present = (fields, formats) => Object.fromEntries(Object.entries(formats).map(([key,format]) => [key, format(fields?.[key])]).filter(([,value]) => value));
// A person types these in the review, so commas and a pound sign are accepted in money and short text elsewhere.
const typedMoney = value => amount(String(value ?? '').replace(/[£,\s]/g,''));
const typedText = value => String(value ?? '').trim().slice(0,160);
const typedFormats = {...Object.fromEntries(Object.keys(energyFormats).map(key => [key,typedText])), fuel:energyFormats.fuel, bill_charge:typedMoney, annual_estimate:typedMoney, rates_from:intakeDate};
export function mapBillText(result) {
  if (result?.status !== 'recognized' || typeof result.text !== 'string' || !result.text.trim() || result.text.length > 20000) return {status:'manual', fields:blank(), issues:['Enter the bill manually.']};
  const candidates = {provider:[], amount:[], contract_end_date:[], one_off_fee:[]};
  for (const line of result.text.split(/\r?\n/)) {
    const match = line.trim().match(/^(Provider|Monthly price|Contract end date|One-off fee):\s*(.+)$/i);
    if (!match) continue;
    const label = match[1].toLowerCase(), value = match[2].trim();
    if (label === 'provider') candidates.provider.push(provider(value));
    if (label === 'monthly price') candidates.amount.push(/^£/.test(value) ? amount(value.slice(1)) : '');
    if (label === 'one-off fee') candidates.one_off_fee.push(/^£/.test(value) ? amount(value.slice(1)) : '');
    if (label === 'contract end date') candidates.contract_end_date.push(intakeDate(value));
  }
  const fields = blank(), issues=[];
  for (const key of Object.keys(fields)) {
    const values = candidates[key];
    fields[key] = values.length && values.every(value => value && value === values[0]) ? values[0] : '';
    if (!fields[key]) issues.push(`Check ${key.replaceAll('_',' ')} manually.`);
  }
  return { status:Object.values(fields).some(Boolean) ? 'review' : 'manual', fields, issues };
}
export function confirmBillReview(fields, confirmed) {
  if (confirmed !== true) throw new Error('Confirm the reviewed values before applying them.');
  const safe = {provider:provider(fields?.provider), amount:amount(fields?.amount), contract_end_date:intakeDate(fields?.contract_end_date), one_off_fee:amount(fields?.one_off_fee)};
  const energy = present(fields, typedFormats);
  const unreadable = ['fuel','bill_charge','annual_estimate'].some(key => String(fields?.[key] ?? '').trim() && !energy[key]) || (String(fields?.amount ?? '').trim() && !safe.amount);
  if (!safe.provider || unreadable || !(safe.amount || energy.bill_charge || energy.annual_estimate) || (fields?.contract_end_date && !safe.contract_end_date) || (fields?.one_off_fee && !safe.one_off_fee)) throw new Error('Check the provider and monthly amount. Correct any date or separate fee, or leave unknown values blank.');
  return {...safe, ...energy, currency:'GBP', ...(safe.amount ? {billing_frequency:'Monthly'} : {})};
}

// Merge a later page only when it belongs to the same bill. Touched fields, including deliberate clears, stay untouched.
export function mergeBillPage(previous, page, edited = new Set(), identity = previous, sameBillConfirmed = false) {
  const normalize = value => typeof value === 'string' ? value.trim().toLocaleLowerCase('en-GB') : '';
  const knownProvider = normalize(identity?.provider), newProvider = normalize(page?.provider);
  if (knownProvider && newProvider && knownProvider !== newProvider)
    return {fields:previous, identity, conflict:'This page shows a different provider. Start a separate bill instead of combining its details.'};
  const knownAmount = amount(identity?.amount), newAmount = amount(page?.amount);
  if (knownAmount && newAmount && knownAmount !== newAmount)
    return {fields:previous, identity, conflict:'This page shows a different monthly amount. Check it as a separate bill instead of combining details.'};
  const knownCharge = amount(identity?.bill_charge), newCharge = amount(page?.bill_charge);
  if (knownCharge && newCharge && knownCharge !== newCharge)
    return {fields:previous, identity, conflict:'This page shows a different bill charge. Add it as a separate bill instead of combining details.'};
  if (identity?.fuel && page?.fuel && identity.fuel !== page.fuel)
    return {fields:previous, identity, conflict:`This page shows ${page.fuel.toLowerCase()} and your bill shows ${identity.fuel.toLowerCase()}. Add it as a separate bill. For one combined bill, choose the PDF instead.`};
  const pageKeys = ['contract_end_date','one_off_fee',...Object.keys(energyFormats)];
  if (!newProvider && !newAmount && !sameBillConfirmed &&
      pageKeys.some(key => page?.[key] && !previous[key] && !edited.has(key))) {
    return {fields:previous, identity, conflict:'', needsSameBillConfirmation:true};
  }
  const fields = {...previous};
  const newerPrices = page?.rates_from && previous.rates_from && page.rates_from > previous.rates_from;
  const olderPrices = page?.rates_from && previous.rates_from && page.rates_from < previous.rates_from;
  for (const key of ['provider','amount',...pageKeys]) {
    const price = priceKeys.includes(key);
    if (!edited.has(key) && page?.[key] && !(price && olderPrices) && (!fields[key] || (price && newerPrices))) fields[key] = page[key];
  }
  const nextIdentity = {...identity};
  if (!knownProvider && newProvider) nextIdentity.provider = page.provider;
  if (!knownAmount && newAmount) nextIdentity.amount = page.amount;
  if (!knownCharge && newCharge) nextIdentity.bill_charge = page.bill_charge;
  if (!nextIdentity.fuel && page?.fuel) nextIdentity.fuel = page.fuel;
  return {fields, identity:nextIdentity, conflict:''};
}

const energyFormKeys = ['bill_charge','annual_estimate','bill_period','unit_rate','standing_charge','annual_usage','exit_fee','tariff','rate_change'];
// Apply only reviewed values to an unsaved form; preserve unrelated user-entered fields.
export function applyReviewedBill(existing, fields, confirmed) {
  const safe = confirmBillReview(fields, confirmed);
  return {...existing, provider:safe.provider, currency:safe.currency,
    ...(safe.amount ? {amount:safe.amount, billing_frequency:safe.billing_frequency} : {}),
    ...(safe.fuel ? {utility_type:safe.fuel} : {}),
    ...Object.fromEntries(energyFormKeys.filter(key => safe[key]).map(key => [key, safe[key]])),
    ...(safe.contract_end_date ? {contract_expiry:safe.contract_end_date} : {}),
    ...(safe.one_off_fee ? {one_off_fee:safe.one_off_fee} : {})};
}

// Native OCR supplies candidates only, never a photo or its raw text. Validate again at the UI boundary.
export async function readBillPhoto(bridge, source) {
  if (!['photos','camera','file'].includes(source)) throw new Error('Choose Photos, Camera or a file.');
  const result = await bridge.readBillPhoto({source});
  if (result?.status === 'cancelled') return {status:'cancelled', fields:blank()};
  if (result?.status === 'denied') throw new Error('Camera access is off. Choose a bill photo instead, or allow camera access in Settings.');
  if (result?.status === 'unavailable') throw new Error('A camera is unavailable here. Choose a bill photo instead.');
  if (result?.status === 'locked') throw new Error('This PDF needs a password. Open it, save a copy without the password, then choose the copy.');
  if (result?.status !== 'recognized' && source === 'file') throw new Error('The file could not be read. Choose a PDF or image under 25 MB, or enter the bill manually.');
  if (result?.status !== 'recognized') throw new Error('The photo could not be read. Try a clear, well-lit photo or enter the bill manually.');
  const f = result.fields;
  return {status:'review', fields:{provider:provider(f?.provider),amount:amount(f?.amount),contract_end_date:intakeDate(f?.contract_end_date),one_off_fee:amount(f?.one_off_fee),...present(f, energyFormats)}};
}


// Carry only fields explicitly reviewed from an untyped bill-photo draft into its first bill classification.
// Defaults for the newly selected category/type remain authoritative for every other field.
export function preserveReviewedFieldsOnInitialClassification(defaults, reviewedDraft) {
  const next = {...defaults};
  if (!reviewedDraft || typeof reviewedDraft !== 'object') return next;
  for (const key of ['provider', 'amount', 'contract_expiry', 'one_off_fee', 'currency', 'billing_frequency', 'utility_type', ...energyFormKeys]) {
    if (typeof reviewedDraft[key] === 'string') next[key] = reviewedDraft[key];
  }
  return next;
}
