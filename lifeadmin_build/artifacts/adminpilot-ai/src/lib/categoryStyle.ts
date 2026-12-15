import { Car, CircleHelp, CreditCard, Droplets, Home, Shield, Tv, Users, Wifi, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { billCategory } from "./offline/bill-types.mjs";
import { billGroups, groupForCategory } from "./offline/bill-picker.mjs";

// One icon and one colour per bill group, shared by the add-bill grid and bill cards.
// Tile colours pair a 100 background with an 800 foreground for AA contrast.
export const groupIcons: Record<string, LucideIcon> = { energy: Zap, water_services: Droplets, housing_charges: Home, phone_internet_tv: Wifi, insurance: Shield, transport: Car, loans_credit: CreditCard, family_care: Users, subscriptions: Tv, other: CircleHelp };
export const groupTones: Record<string, string> = {
  energy: "bg-amber-100 text-amber-800", water_services: "bg-sky-100 text-sky-800", housing_charges: "bg-orange-100 text-orange-800",
  phone_internet_tv: "bg-indigo-100 text-indigo-800", insurance: "bg-emerald-100 text-emerald-800", transport: "bg-cyan-100 text-cyan-800",
  loans_credit: "bg-rose-100 text-rose-800", family_care: "bg-pink-100 text-pink-800", subscriptions: "bg-violet-100 text-violet-800", other: "bg-slate-100 text-slate-700",
};
export function groupForTask(task: any): { id: string; label: string } | undefined {
  const saved = task?.details?.bill_group_id;
  return (saved && billGroups.find((group: any) => group.id === saved)) || groupForCategory(billCategory(task));
}
