export function monthGrid(year: number, month: number): (string | null)[][];
export function datesByDay(tasks: any[]): Map<string, { task: any; key: string; kind: string; date: string }[]>;
export function shiftMonth(year: number, month: number, by: number): { year: number; month: number };
export function nextPaymentAfter(date: string, frequency?: string): string | null;
export function markPaid(details: Record<string, any>, paidOn: string): Record<string, any>;
