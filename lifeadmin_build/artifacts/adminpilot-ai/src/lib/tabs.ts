export type Tab = "home" | "bills" | "plans" | "diary" | "more";
export const tabs: { id: Tab; label: string }[] = [
  { id: "home", label: "Home" },
  { id: "bills", label: "Bills" },
  { id: "plans", label: "Plans" },
  { id: "diary", label: "Diary" },
  { id: "more", label: "More" },
];
export const TAB_EVENT = "homeadmin:tab";

/**
 * Reveal the screen that holds an element before code focuses or scrolls to it.
 * The DOM is updated at once so a following focus() call lands on a visible
 * element; the event then brings React state into line.
 */
export function showTabFor(target: string | Element | null | undefined) {
  const element = typeof target === "string" ? document.getElementById(target) : target;
  const panel = element?.closest<HTMLElement>("[data-tab]");
  const tab = panel?.dataset.tab as Tab | undefined;
  if (!panel || !tab || !panel.hidden) return;
  document.querySelectorAll<HTMLElement>("[data-tab]").forEach(item => { item.hidden = item.dataset.tab !== tab; });
  window.dispatchEvent(new CustomEvent<Tab>(TAB_EVENT, { detail: tab }));
}
