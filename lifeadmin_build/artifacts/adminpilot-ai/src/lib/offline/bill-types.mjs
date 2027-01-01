import base from "./catalog.json" with { type: "json" };
import { countries, currencies, frequencies } from "./bill-overview.mjs";

const field = (id, label, type = "text", extra = {}) => ({ id, label, type, required: false, ...extra });
const waterGoalLabels = {
  check_bill: "Understand or check my water bill",
  reduce_price: "Explore ways to lower my water costs",
  water_meter: "Check whether a water meter suits my home",
  water_usage: "Investigate high usage or a possible leak",
  water_support: "Ask for help paying my water bill",
  challenge_charge: "Query a charge or meter reading",
  contact_provider: "Ask my water company a question",
};
export const customerCatalog = structuredClone(base);
const energy = customerCatalog.categories.find(item => item.id === "energy_water");
energy.label = "Energy: gas and electricity";
energy.synonyms = energy.synonyms.filter(value => !/water|utilities|severn trent/.test(value));
energy.examples = "Combined gas and electricity (dual fuel); electricity-only or gas-only tariff; energy renewal";
energy.fields = energy.fields.map(item => item.id === "utility_type" ? { ...item, options: ["Dual fuel", "Electricity", "Gas", "Not sure"] } : item.id === "tariff" ? { ...item, options: item.options.filter(value => value !== "Water tariff") } : item);
const water = {
  id: "water", label: "Water and sewerage", popular: true,
  synonyms: ["water", "sewerage", "wastewater", "water meter", "water bill", "united utilities", "thames water", "yorkshire water", "severn trent", "anglian water", "welsh water", "dwr cymru", "south west water", "southern water", "scottish water", "northumbrian water", "affinity water", "portsmouth water", "ses water", "bournemouth water", "bristol water", "south east water", "wessex water", "ni water"],
  examples: "Check a water bill; compare metered charges; ask about payment support",
  goal_ids: Object.keys(waterGoalLabels), goal_labels: waterGoalLabels,
  fields: [
    field("provider", "Water company", "text", { placeholder: "e.g. United Utilities", recommended: true }),
    field("amount", "Current payment or bill amount", "text", { placeholder: "e.g. £45", recommended: true }),
    field("billing_frequency", "How often is this amount paid?", "select", { options: ["Monthly", "Quarterly", "Six-monthly", "Yearly", "One bill", "Not sure"] }),
    field("water_region", "Where is your home?", "select", { options: ["England", "Wales", "Scotland", "Northern Ireland", "Outside the UK", "Not sure"], recommended: true }),
    field("billing_basis", "How is your water bill calculated?", "select", { options: ["Metered", "Unmetered / rateable value", "Assessed charge", "Included in council tax / rates", "Not sure"], recommended: true }),
    field("what_happened", "What would you like checked?", "textarea", { placeholder: "e.g. My monthly payment rose, but my water use has not changed" }),
    field("water_services", "Which services are on this bill?", "select", { options: ["Water and sewerage", "Water only", "Sewerage only", "Not sure"] }),
    field("household_size", "People living at home", "text", { placeholder: "e.g. 2 adults" }),
    field("bill_period", "Dates covered by the bill", "text", { placeholder: "e.g. April to September 2026" }),
    field("reading_basis", "Meter readings on the bill", "select", { options: ["Actual readings", "Estimated readings", "A mix of both", "Not sure"] }),
    field("meter_reading", "Latest water meter reading", "text", { placeholder: "Reading and date, if known" }),
    field("water_usage", "Water use shown on the bill", "text", { placeholder: "e.g. 35 cubic metres over six months" }),
    field("previous_amount", "Previous payment or bill amount", "text", { placeholder: "Include the payment frequency" }),
    field("account_reference", "Customer reference (optional)", "text", { placeholder: "Leave blank unless needed in your message" }),
  ],
};
customerCatalog.categories.splice(customerCatalog.categories.indexOf(energy) + 1, 0, water);
for (const [id, label] of Object.entries(waterGoalLabels)) {
  if (!customerCatalog.goals.some(goal => goal.id === id)) customerCatalog.goals.push({ id, label, synonyms: [], fields: [] });
}
for (const key of ["popular_choices", "popular"]) customerCatalog[key].push({ id: "water_check", label: "Check my water bill", category_id: "water", goal_id: "check_bill" });
customerCatalog.popular_categories = customerCatalog.categories.filter(item => item.popular);
customerCatalog.examples = customerCatalog.categories.map(item => ({ category_id: item.id, text: item.examples }));

export function billCategory(task) {
  const id = task.category_id || task.category;
  if (["energy_water", "Gas, electricity or water", "Energy and water"].includes(id)) {
    const d = task.details || {};
    return /water/i.test(String(d.utility_type || "") + " " + String(d.tariff || "")) ? "water" : "energy_water";
  }
  return id;
}
export function goalsFor(categoryId) {
  const category = customerCatalog.categories.find(item => item.id === categoryId);
  const available = category?.goal_ids ? category.goal_ids.map(id => customerCatalog.goals.find(goal => goal.id === id)) : customerCatalog.goals.filter(goal => !goal.id.startsWith("water_"));
  return available.map(goal => ({ ...goal, label: category?.goal_labels?.[goal.id] || goal.label }));
}
export function fieldsFor(categoryId, goalId, details = {}) {
  const category = customerCatalog.categories.find(item => item.id === categoryId);
  const goal = customerCatalog.goals.find(item => item.id === goalId);
  if (!category || !goalId) return [];
  const fields = categoryId === "water" ? [...category.fields] : [...new Map([...category.fields, ...(goal?.fields || [])].map(item => [item.id, item])).values()];
  const serviceOptions = {
    tv_broadband_mobile: ["Broadband / internet", "Mobile phone", "Landline", "TV package", "Combined bundle"],
    subscriptions_memberships: ["Streaming", "Software / cloud storage", "Gym / fitness", "News / publishing", "Shopping membership", "Other membership"],
    rent_mortgage_property: ["Rent", "Mortgage", "Service / strata charge", "Ground rent", "Other property cost"],
    council_tax_licences: ["Council tax", "Property / municipal tax", "TV licence", "Other local charge"],
    health_care_pets: ["Medical", "Dental", "Care services", "Vet / pet care", "Other health cost"],
    family_childcare_education: ["Childcare", "School fees", "Clubs / activities", "Tuition", "Other education cost"],
    transport_vehicle: ["Vehicle tax / registration", "Public transport", "Parking", "Vehicle service", "EV charging", "Other transport cost"],
    home_security_maintenance: ["Home security", "Heating / appliance cover", "Repairs / maintenance", "Cleaning / gardening", "Other home service"],
  };
  serviceOptions.tv_broadband_mobile = ["Broadband / internet", "Mobile phone", "Landline", "TV package", "TV licence", "Combined bundle"];
  serviceOptions.transport_vehicle = ["Vehicle tax / registration", "Public transport", "Parking", "Vehicle service", "EV charging", "Fuel", "Tolls / road charge", "Other transport cost"];
  serviceOptions.home_security_maintenance = ["Home security", "Heating / appliance cover", "Repairs / maintenance", "Cleaning / gardening", "Waste collection", "Other home service"];
  serviceOptions.subscriptions_memberships = ["Streaming", "Gaming", "Software / cloud storage", "Gym / fitness", "News / publishing", "Shopping membership", "Club", "Regular charity donation", "Other membership"];
  if (serviceOptions[categoryId]) fields.unshift(field("service_type", "Which service is this?", "select", { options: serviceOptions[categoryId] }));
  if (categoryId === "energy_water" && details.utility_type === "Dual fuel") fields.push(
    field("electricity_usage", "Annual electricity use (kWh)", "text", { placeholder: "e.g. 2700", recommended: true }),
    field("gas_usage", "Annual gas use (kWh)", "text", { placeholder: "e.g. 11500", recommended: true }),
    field("electricity_unit_rate", "Electricity unit rate (p/kWh)", "text"),
    field("gas_unit_rate", "Gas unit rate (p/kWh)", "text"),
    field("electricity_standing_charge", "Electricity standing charge (p/day)", "text"),
    field("gas_standing_charge", "Gas standing charge (p/day)", "text"),
  );
  if (categoryId === "energy_water") fields.push(
    field("bill_charge", "Charges on this bill", "text", { placeholder: "e.g. 96.40, the total for this bill only" }),
    field("annual_estimate", "Supplier's yearly estimate", "text", { placeholder: "e.g. 1150.00, used for your forecast" }),
    field("bill_period", "Dates covered by the bill", "text", { placeholder: "e.g. 1 Mar 2026 to 31 Mar 2026" }),
    field("rate_change", "Price change on this bill", "text", { placeholder: "e.g. 24p/kWh to 27p/kWh from 1 April 2026" }),
  );
  const common = [field("country", "Country / region of this bill", "select", { options: countries }), field("currency", "Bill currency", "select", { options: currencies }), field("billing_frequency", "Payment frequency", "select", { options: frequencies }), field("next_payment_date", "Next payment date", "date")];
  for (const item of common) {
    const index = fields.findIndex(existing => existing.id === item.id);
    if (index < 0) fields.push(item); else fields[index] = { ...fields[index], ...item };
  }
  if (details.country === "Other country / region") fields.push(field("country_name", "Country or territory name"));
  if (details.country && details.country !== "United Kingdom" && categoryId !== "water") fields.push(field("local_area", "State, province or municipality"));
  return fields.filter(item => item.id !== "desired_outcome" && !(categoryId === "water" && ["Unmetered / rateable value", "Assessed charge", "Included in council tax / rates", "Flat / assessed charge", "Included in rent / local taxes"].includes(details.billing_basis) && ["meter_reading", "reading_basis", "water_usage"].includes(item.id))).map(item => {
    if (details.country && details.country !== "United Kingdom" && item.id === "water_region") return { ...item, label: "State, province or municipality", type: "text", options: undefined, placeholder: "Local area served by your water authority" };
    if (details.country && details.country !== "United Kingdom" && item.id === "billing_basis") return { ...item, options: ["Metered", "Flat / assessed charge", "Included in rent / local taxes", "Not sure"] };
    if (item.id === "amount" && categoryId === "energy_water") return { ...item, label: "Regular payment (such as your Direct Debit)", placeholder: "e.g. 95.00 (numbers only)" };
    if (item.id === "amount") return { ...item, label: "Bill amount", placeholder: "e.g. 45.00 (numbers only for cost summaries)" };
    if (details.country && details.country !== "United Kingdom" && item.id === "provider") return { ...item, placeholder: "Company or organisation shown on your bill" };
    if (categoryId !== "energy_water") return item;
    if (item.id === "provider") return { ...item, label: "Energy supplier", placeholder: "e.g. Octopus Energy or British Gas" };
    if (item.id === "what_happened") return { ...item, label: "What changed on your energy bill?" };
    return item;
  });
}
