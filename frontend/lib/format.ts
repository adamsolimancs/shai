const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

// Missing numbers print as an en dash in tables, where an empty cell would look broken.
export const MISSING = "–";

// toFixed() rounds the stored binary value, so 25.65 rebounds a game becomes 25.6. Rounding
// the written number gives 25.7, which is what the league prints.
function fixed(value: number, digits: number): string {
  const shifted = Math.round(Number(`${Math.abs(value)}e${digits}`));
  if (!Number.isFinite(shifted)) return value.toFixed(digits); // Too small to be written without an exponent.
  return `${value < 0 && shifted ? "-" : ""}${Number(`${shifted}e-${digits}`).toFixed(digits)}`;
}

export function whole(value: number | null | undefined): string {
  return isNumber(value) ? String(Math.round(value)) : MISSING;
}

export function decimal(value: number | null | undefined, digits = 1): string {
  return isNumber(value) ? fixed(value, digits) : MISSING;
}

export function thousands(value: number | null | undefined): string {
  return isNumber(value) ? Math.round(value).toLocaleString("en-US") : MISSING;
}

// Shooting percentages arrive as fractions (0.479) and read as 47.9.
export function percent(value: number | null | undefined, digits = 1): string {
  return isNumber(value) ? fixed(Number((value * 100).toPrecision(12)), digits) : MISSING;
}

// Win percentage in the sports-page style: .783, 1.000.
export function winPct(value: number | null | undefined): string {
  if (!isNumber(value)) return MISSING;
  return value >= 1 ? value.toFixed(3) : value.toFixed(3).replace(/^0/, "");
}

export function signed(value: number | null | undefined, digits = 0): string {
  if (!isNumber(value)) return MISSING;
  const text = fixed(Math.abs(value), digits);
  if (Number(text) === 0) return text;
  return value > 0 ? `+${text}` : `−${text}`;
}

export function gamesBack(value: number | null | undefined): string {
  if (!isNumber(value)) return MISSING;
  if (value === 0) return MISSING;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

export function madeAttempted(made: number | null | undefined, attempted: number | null | undefined): string {
  return isNumber(made) && isNumber(attempted) ? `${Math.round(made)}-${Math.round(attempted)}` : MISSING;
}

export function ordinal(value: number): string {
  const tens = value % 100;
  if (tens >= 11 && tens <= 13) return `${value}th`;
  return `${value}${["th", "st", "nd", "rd"][value % 10] ?? "th"}`;
}

export function plural(count: number, noun: string, many = `${noun}s`): string {
  return `${count} ${count === 1 ? noun : many}`;
}

// "W 3" -> "W3", "L 1" -> "L1".
export function streak(value: string | null | undefined): string {
  return value?.replace(/\s+/g, "") || MISSING;
}

// "37:11.00" and "PT37M11.00S" both mean 37:11. Whole minutes stay whole.
export function clockMinutes(value: string | null | undefined): string {
  if (!value) return MISSING;
  const iso = value.match(/^PT(\d+)M(?:(\d+)(?:\.\d+)?S)?$/);
  if (iso) return `${Number(iso[1])}:${(iso[2] ?? "0").padStart(2, "0")}`;
  const clock = value.match(/^(\d+)(?:\.\d+)?:(\d{2})/);
  if (clock) return `${Number(clock[1])}:${clock[2]}`;
  const minutes = Number(value);
  return Number.isFinite(minutes) ? String(Math.round(minutes)) : MISSING;
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return "";
  const last = parts.length > 1 ? parts[parts.length - 1] : "";
  return `${parts[0][0]}${last[0] ?? ""}`.toUpperCase();
}
