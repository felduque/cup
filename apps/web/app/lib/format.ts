import type {Environment} from "./api";

export type Numeric = number | string | null | undefined;

export function numberValue(value: Numeric): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function formatNumber(value: Numeric, locale = "en-US"): string {
  const parsed = numberValue(value);
  if (parsed === null) return "—";
  return new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(parsed);
}

export function formatPercent(value: Numeric, locale = "en-US"): string {
  const parsed = numberValue(value);
  if (parsed === null) return "No data";
  const rounded = Math.round(parsed * 10) / 10;
  return `${new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(rounded)}%`;
}

export function formatDuration(ms: Numeric): string {
  const parsed = numberValue(ms);
  if (parsed === null) return "—";
  if (parsed < 1000) return `${Math.round(parsed)} ms`;
  if (parsed < 60_000) return `${(parsed / 1000).toFixed(parsed < 10_000 ? 1 : 0)} s`;
  const minutes = Math.floor(parsed / 60_000);
  const seconds = Math.round((parsed % 60_000) / 1000);
  return `${minutes}m ${seconds}s`;
}

export function formatBytes(bytes: Numeric, locale = "en-US"): string {
  const parsed = numberValue(bytes);
  if (parsed === null) return "—";
  if (parsed < 1024) return `${Math.round(parsed)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = parsed / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale, {maximumFractionDigits: 1}).format(value)} ${units[unit]}`;
}

export function formatDateTime(value: string | null | undefined, locale = "en-US"): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {dateStyle: "medium", timeStyle: "short"}).format(date);
}

export function formatDate(value: string | null | undefined, locale = "en-US"): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return new Intl.DateTimeFormat(locale, {month: "short", day: "numeric"}).format(date);
}

export function hostname(value: string): string {
  try {
    return new URL(value).hostname;
  } catch {
    return value;
  }
}

export function isAllowedOrigin(value: string, environment: Environment): boolean {
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (environment === "staging" && trimmed === "http://127.0.0.1:4319") return true;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" && parsed.pathname === "/" && !parsed.search && !parsed.hash;
  } catch {
    return false;
  }
}

export function splitLines(value: string): string[] {
  return value
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function toDateTimeLocal(value: string | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (part: number) => String(part).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function toIsoOrNull(value: string): string | null {
  if (!value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function titleCase(value: string): string {
  return value
    .toLowerCase()
    .replace(/(^|[_\s-])([a-z])/g, (_, prefix: string, letter: string) => `${
      prefix ? " " : ""
    }${letter.toUpperCase()}`)
    .trim();
}
