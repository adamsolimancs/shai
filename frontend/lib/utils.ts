import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

const BANNED_TERMS = ["fuck", "shit", "bitch", "cunt", "nigger", "nigga", "faggot", "coon"];

// Check if the input string contains any banned terms
export function containsBannedTerm(input: string): boolean {
  const normalized = input.toLowerCase();
  return BANNED_TERMS.some((term) => normalized.includes(term));
}
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

// Next passes on a name from the address as it was sent, "LeBron%20James". Null when it
// cannot be read, like a letter that was cut in half.
export function decodeSegment(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

// Letters that are not a plain letter plus an accent. The backend folds the same four.
const WHOLE_LETTERS: Record<string, string> = { đ: "d", ø: "o", ł: "l", ı: "i" };

export function slugifySegment(value?: string): string {
  if (!value) {
    return "";
  }
  // Split accents off their letters first, so "Dončić" becomes "doncic" and not "don-i".
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase()
    .replace(/[đøłı]/g, (letter) => WHOLE_LETTERS[letter])
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/(^-|-$)+/g, "");
}

export function unslugifySegment(value?: string): string {
  if (!value) {
    return "";
  }
  return value
    .trim()
    .split("-")
    .filter(Boolean)
    .map((chunk) => chunk.charAt(0).toUpperCase() + chunk.slice(1))
    .join(" ");
}
