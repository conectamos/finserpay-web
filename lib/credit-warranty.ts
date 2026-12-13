import { colombiaDateKey } from "./colombia-date";

export const CREDIT_WARRANTY_ALERT_DAYS = 30;
export const CREDIT_WARRANTY_NOTE_MAX_LENGTH = 500;
export const CREDIT_WARRANTY_ALERT_LIMIT = 50;

const DAY_MS = 86_400_000;
const UUID_PATTERN = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;

export type WarrantyCase = {
  id: string;
  creditId: number;
  receivedOn: string;
  openedAt: string;
  closedAt: string | null;
  daysOpen: number;
  note: string | null;
  imei: string | null;
  device: string | null;
};

export function isWarrantyCaseId(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function parseWarrantyDay(value: unknown) {
  if (typeof value !== "string" || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return null;
  const day = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value ? day : null;
}

export function warrantyDaysOpen(receivedOn: Date, until: Date) {
  const endDay = dayInColombia(until);
  return Math.max(0, (endDay.getTime() - receivedOn.getTime()) / DAY_MS);
}

export function warrantyAlertCutoff(now: Date) {
  return new Date(dayInColombia(now).getTime() - CREDIT_WARRANTY_ALERT_DAYS * DAY_MS);
}

export function warrantyAlertAt(receivedOn: Date, openedAt: Date) {
  const due = new Date(receivedOn.getTime() + CREDIT_WARRANTY_ALERT_DAYS * DAY_MS);
  const midnight = new Date(`${due.toISOString().slice(0, 10)}T00:00:00.000-05:00`);
  return midnight > openedAt ? midnight : openedAt;
}

export function dayInColombia(now: Date) {
  return new Date(`${colombiaDateKey(now)}T00:00:00.000Z`);
}
