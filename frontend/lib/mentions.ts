import { TEAMS, type Franchise } from "@/lib/teams";
import { slugifySegment } from "@/lib/utils";

// Which teams and players a headline is about. A wrong story under a team's name is worse
// than a missing one, so anything unclear does not count.

const NICKNAMES: Record<string, string[]> = {
  CLE: ["Cavs"],
  DAL: ["Mavs"],
  MEM: ["Grizz"],
  MIN: ["Wolves", "T-Wolves"],
  NOP: ["Pels"],
  OKC: ["OKC"],
  PHI: ["Sixers"],
  POR: ["Blazers"],
};

// Team names that are also everyday words.
const EVERYDAY = new Set(["Heat", "Magic", "Jazz"]);
// "Heat check", "Magic Johnson": never the team, wherever they stand.
const NOT_THE_TEAM = /^\s+(?:check|index|number|trick|touch|wave|hands|johnson|chisholm)\b/i;
// What a headline says about a team right after its name: "Heat guard", "Magic beat".
const TEAM_WORD =
  /^(?:['’]s?)?\s+(?:stars?|guards?|forwards?|centers?|coach|big man|rookies?|president|owners?|fans|roster|beat|top|sign|trade|waive|acquire|lose|win|rally|edge|rout|host|visit|face|extend|fire|hire)\b/i;

// "LA" and "L.A." are how the Clippers' city is written. Only the city needs both.
const citiesOf = ({ city }: Franchise) => (city === "LA" ? ["LA", "L.A.", "Los Angeles"] : city === "Los Angeles" ? ["Los Angeles", "LA", "L.A."] : [city]);

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Whole words, written as a name: "Nets" or "NETS", never "nets" and never inside "Hornets".
const asName = (names: string[]) => `(?<![\\p{L}\\p{N}])(?:${names.flatMap((name) => [name, name.toUpperCase()]).map(escape).join("|")})(?![\\p{L}\\p{N}])`;

const namesOf = (team: Franchise) => [team.name, ...(NICKNAMES[team.abbreviation] ?? [])];
const ANY_TEAM = `(?:(?:${[...new Set(TEAMS.flatMap(citiesOf))].map(escape).join("|")})\\s+)?${asName(TEAMS.flatMap(namesOf))}`;
// Between two teams: "Heat vs. Celtics", "HEAT at KNICKS", "Magic-Hawks".
const BETWEEN = String.raw`\s*(?:,|&|-|–|\b(?:vs?\.?|at|and|over|beat|host|visit|face)(?=\s))\s*(?:the\s+)?`;
const BEFORE_A_TEAM = new RegExp(`^${BETWEEN}${ANY_TEAM}`, "iu");
const AFTER_A_TEAM = new RegExp(`${ANY_TEAM}${BETWEEN}$`, "iu");

const PATTERNS = TEAMS.map((team) => ({
  team,
  everyday: EVERYDAY.has(team.name),
  full: new RegExp(`(?<!\\p{L})(?:${citiesOf(team).map(escape).join("|")})\\s+${escape(team.name)}(?!\\p{L})`, "iu"),
  name: new RegExp(asName(namesOf(team)), "gu"),
  city: new RegExp(asName(citiesOf(team)), "u"),
}));

// Whether capital letters mean something here. In "Turning Up The Heat" they do not.
function isSentenceCase(text: string): boolean {
  const words = text.match(/\p{L}{4,}/gu)?.slice(1) ?? [];
  return words.filter((word) => /^\p{Ll}/u.test(word)).length >= Math.max(2, words.length * 0.4);
}

function namesEverydayTeam(text: string, name: RegExp, city: RegExp): boolean {
  const sentences = isSentenceCase(text);
  return [...text.matchAll(name)].some((match) => {
    const [before, after] = [text.slice(0, match.index), text.slice(match.index + match[0].length)];
    if (NOT_THE_TEAM.test(after)) return false;
    if (TEAM_WORD.test(after) || BEFORE_A_TEAM.test(after) || AFTER_A_TEAM.test(before)) return true;
    // A capital in the middle of an ordinary sentence is a name. At its start it is only a capital.
    if (sentences) return /[\p{L}\p{N},]['’]?s?\s+$/u.test(before) || /^['’]s\s+\p{Lu}/u.test(after);
    return city.test(text);
  });
}

// Each text is read on its own: a title and its summary are often capitalized differently.
export function teamsIn(...texts: (string | null | undefined)[]): Franchise[] {
  const known = texts.filter((text): text is string => Boolean(text));
  return PATTERNS.filter(({ everyday, full, name, city }) =>
    known.some((text) => full.test(text) || (everyday ? namesEverydayTeam(text, name, city) : text.search(name) >= 0)),
  ).map(({ team }) => team);
}

export const mentionsTeam = (team: Franchise, ...texts: (string | null | undefined)[]) => teamsIn(...texts).includes(team);

// "P.J. Washington" and "PJ Washington" are one name.
const plain = (text: string) => `-${slugifySegment(text.replace(/\b(\p{L})\.\s?(?=\p{L}\.)/gu, "$1"))}-`;

// The full name, whatever its accents. A son's page needs the "Jr." and his father's must
// not have it. Writers often leave out a "III", so that one is optional.
export function mentionsPlayer(name: string, ...texts: (string | null | undefined)[]): boolean {
  const wanted = plain(name).replace(/-(?:iii|iv|v)-$/, "-");
  if (wanted.length < 5) return false;
  const optional = wanted !== plain(name);
  const pattern = new RegExp(`${wanted}(?!${optional ? "(?:jr|sr|ii)" : "(?:jr|sr|ii|iii|iv)"}-)`);
  return texts.some((text) => text && pattern.test(plain(text)));
}
