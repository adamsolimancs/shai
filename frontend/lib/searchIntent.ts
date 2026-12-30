import { addDays, daysBetween, formatDate, leagueToday, leagueTonight } from "@/lib/dates";
import { seasonForGameDate } from "@/lib/seasons";
import { teamById, teamFromSlug, teamFullName, teamHref, TEAMS } from "@/lib/teams";
import type { NameMatch } from "@/lib/types";
import { slugifySegment } from "@/lib/utils";
import { isGameDate } from "@/lib/validate";

// Works out what someone typing in the search box wants: a player's or team's page, a section
// of the site, or an answer. It runs in the browser on every key press, so it is instant and
// free. The only outside help is the list of names the backend finds for `Reading.name`.

export type Place = { href: string; label: string };

// What the words after a name ask for, as in "lebron stats" or "lebron game log".
// `page` is a page other than the name's own.
type Wish = { for: NameMatch["type"] | "either"; section?: string; hash?: string; page?: (match: NameMatch) => string };

export type Reading = {
  // Tidied. Empty when nothing was said.
  text: string;
  // The part that could be a name, to look up. Empty when there is nobody to look up.
  name: string;
  wishes: Wish[];
  place: Place | null;
  // More than a name, whoever is in it. Nobody has to be looked up to know.
  isQuestion: boolean;
};

// What the backend found for `Reading.name`, best first.
export type Matches = NameMatch[] | "loading" | "failed";

export type Choice =
  | { kind: "name"; match: NameMatch; href: string; section?: string }
  | { kind: "place"; place: Place }
  // Names cannot be looked up right now, so the player page gets to try.
  | { kind: "lookup"; href: string }
  | { kind: "ask" }
  | { kind: "wait" }
  | { kind: "nothing" };

export const PLACES = {
  scores: { href: "/scores", label: "Scores" },
  standings: { href: "/teams", label: "Standings" },
  leaders: { href: "/players", label: "League leaders" },
  news: { href: "/news", label: "News" },
  videos: { href: "/videos", label: "Videos" },
} satisfies Record<string, Place>;

export const askHref = (question: string) => `/ask?${new URLSearchParams({ q: question })}`;

const setOf = (words: string) => new Set(words.trim().split(/\s+/));

// Lowercase words without accents. "De'Aaron" and "C.J." are one word each, as in the backend.
const wordsOf = (value: string) => slugifySegment(value.replace(/['’.]/g, "")).split("-").filter(Boolean);

// ---- Words that say more than a name does ----

// Checked against the names of all 5,000 players, which is why "best", "free", "block", "rule",
// "west" and "will" are missing: Travis Best, World B. Free, John Block, Bob Rule, Jerry West,
// Will Barton. A full name still wins over these words once the backend has found it.
const TOPIC = setOf(`
  who whos what whats when whens where wheres why how hows which whose
  is are was were does did has have had should would could
  a an of in on at for from by about than vs versus or and between without against my me you it this that not
  points rebounds rebound assists assist steals steal blocks turnovers minutes threes dunks dunk scoring scorer scorers
  shooter shooters shooting percentage rating efficiency average averages averaged per total totals record records double doubles
  last tonight today yesterday tomorrow ever since during current now season seasons year years month history career
  nba wnba ncaa league conference eastern western division basketball
  game games playoff playoffs finals champions championship championships title titles rings mvp mvps dpoy
  rookie rookies draft drafted trade trades traded injury injured injuries news highlights video videos schedule standings
  roster lineup lineups contract salary team teams player players coach coaches guard guards forward forwards center centers
  defense defensive defender defenders offense offensive rules foul fouls technical zone shot shots
  played plays playing scored scores beat won lose lost worse better worst greatest highest lowest longest
  youngest oldest tallest shortest most least fewest fewer top leads leading leader leaders goat ranked ranking rankings
  explain compare stats
`);
// These open a question, though one of them can end a name.
const OPENERS = setOf("best biggest tell list rank predict name do");
// "Will Barton" is a name and "will the Lakers win" is not. Up to three words could be either.
const MAYBE_OPENERS = setOf("will can may");
const LONGEST_NAME_WORDS = 5;

const hasTopic = (words: string[]) => words.some((word) => TOPIC.has(word));

function isMoreThanName(words: string[]): boolean {
  if (words.length < 2) return false;
  return (
    hasTopic(words) || OPENERS.has(words[0]) || words.length > LONGEST_NAME_WORDS || (MAYBE_OPENERS.has(words[0]) && words.length > 3)
  );
}

// ---- Sections of the site ----

const each = <T>(value: T, ...said: string[]) => said.map((words): [string, T] => [words, value]);

const SECTIONS = new Map<string, Place>([
  ...each(PLACES.standings, "standings", "standing", "teams", "team stats", "league standings", "conference standings", "eastern conference standings", "western conference standings"),
  ...each(PLACES.leaders, "leaders", "league leaders", "stat leaders", "stats leaders", "players", "player stats", "stats"),
  ...each(PLACES.news, "news", "headlines", "stories"),
  ...each(PLACES.videos, "videos", "video", "highlights", "clips"),
]);
const LEADER_STATS: [RegExp, code: string, label: string][] = [
  [/^(points?|scoring)$/, "PTS", "Points"],
  [/^rebound(s|ing)?$/, "REB", "Rebounds"],
  [/^assists?$/, "AST", "Assists"],
  [/^steals?$/, "STL", "Steals"],
  [/^blocks?$/, "BLK", "Blocks"],
];
const SCORES = setOf("score scores scoreboard game games result results schedule");
// These look ahead: "scores friday" has been, "schedule friday" is to come.
const AHEAD = setOf("game games schedule");

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = /^(jan(uary)?|feb(ruary)?|mar(ch)?|apr(il)?|may|june?|july?|aug(ust)?|sept?(ember)?|oct(ober)?|nov(ember)?|dec(ember)?)$/;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

const isoDate = (year: number, month: number, day: number) => [year, ...[month, day].map((part) => String(part).padStart(2, "0"))].join("-");

// The league's dates for "today" and "tonight". Past midnight they are two different days, and
// the scores page calls the games of the night that is ending "tonight's" too.
type Days = { today: string; tonight: string };

// The day these words name, or null when they say anything else.
function readDay(typed: string[], { today, tonight }: Days, ahead: boolean): string | null {
  // Its own day in the league. Dionte Christmas is still found by his full name.
  const words = typed[0] === "christmas" ? ["dec", "25", ...typed.slice(typed[1] === "day" ? 2 : 1)] : typed;
  const said = words.join(" ").replace(/(day|night)s$/, "$1");
  if (said === "today") return today;
  if (said === "tonight") return tonight;
  if (said === "yesterday" || said === "last night") return addDays(today, -1);
  if (said === "tomorrow") return addDays(today, 1);

  const weekday = WEEKDAYS.indexOf(said.replace(/^last /, ""));
  if (weekday !== -1) {
    const since = (new Date(`${today}T00:00:00Z`).getUTCDay() - weekday + 7) % 7;
    if (said.startsWith("last ")) return addDays(today, -(since || 7));
    return addDays(today, ahead && since ? 7 - since : -since);
  }

  if (words.length < 2 || words.length > 3) return null;
  const parts = words.map((word) => word.replace(/^(\d{1,2})(st|nd|rd|th)$/, "$1"));
  const named = parts.findIndex((part) => MONTH.test(part));
  const numbers = parts.toSpliced(named === -1 ? parts.length : named, 1).map(Number);
  if (named !== -1) numbers.unshift(MONTHS.indexOf(parts[named].slice(0, 3)) + 1);
  else if (parts[0].length === 4) numbers.push(numbers.shift()!);
  const [month, day, year] = numbers;
  if (numbers.some((number) => !Number.isInteger(number) || number < 1)) return null;
  if (year) return isoDate(year >= 100 ? year : year + (year > 50 ? 1900 : 2000), month, day);

  // Without a year, the last time that day came round, or the nearest when looking ahead.
  const thisYear = Number(today.slice(0, 4));
  const candidates = [thisYear + 1, thisYear, thisYear - 1].map((value) => isoDate(value, month, day));
  const distance = (date: string) => Math.abs(daysBetween(today, date));
  return ahead ? candidates.toSorted((a, b) => distance(a) - distance(b))[0] : candidates.find((date) => date <= today)!;
}

function readPlace(all: string[], days: Days): Place | null {
  const words = all.filter((word) => !/^(the|nba|latest|page)$/.test(word));
  const said = words.join(" ");
  const section = SECTIONS.get(said);
  if (section) return section;

  const stat = said.match(/^(\w+) leaders$|^leaders in (\w+)$/)?.slice(1).find(Boolean);
  const leaders = stat && LEADER_STATS.find(([pattern]) => pattern.test(stat));
  if (leaders) return { href: `/players?stat=${leaders[1]}`, label: `${leaders[2]} leaders` };

  if (!words.some((word) => SCORES.has(word))) return null;
  const day = words.filter((word) => !SCORES.has(word) && !/^(box|for|from|on|of|all)$/.test(word));
  if (!day.length) return PLACES.scores;
  const date = readDay(day, days, words.some((word) => AHEAD.has(word)));
  if (!date || !isGameDate(date, seasonForGameDate(days.today))) return null;
  const sameYear = date.slice(0, 4) === days.today.slice(0, 4);
  return { href: `/scores?date=${date}`, label: `Scores for ${formatDate(date, sameYear ? "weekdayShort" : "medium")}` };
}

// ---- A name with words that only mean "show me the page" ----

const GAME_LOG: Wish = { for: "player", section: "Game log", hash: "game-log" };
const TEAM_NEWS: Wish = { for: "team", section: "News", page: ({ id }) => `${PLACES.news.href}?team=${teamById(id)?.slug ?? ""}` };
const TEAM_STANDING: Wish = { for: "team", section: "Standings", page: () => PLACES.standings.href };
const WISHES = new Map<string, Wish[]>([
  ...each([GAME_LOG], "game log", "game logs", "gamelog"),
  ...each<Wish[]>([GAME_LOG, { for: "team" }], "games"),
  ...each([TEAM_NEWS], "news", "headlines", "stories"),
  ...each([TEAM_STANDING], "standings", "standing"),
  ...each<Wish[]>([{ for: "either" }], "stats", "stat", "statistics", "season stats", "page", "profile", "info"),
  ...each<Wish[]>([{ for: "player" }], "bio", "career", "career stats", "averages", "awards", "player page"),
  ...each<Wish[]>([{ for: "team" }], "roster", "squad", "players", "schedule", "game", "next game", "upcoming games", "results", "scores", "score", "record", "team", "team page"),
]);

const LEAD_IN = /^(show me|show|give me|go to|take me to|open|find|search for|look up|pull up)\s+(?=\S)/i;
const TRAILER = /\s+(this season|this year|please)$/i;
const isMarked = (text: string) => /[?？]/.test(text);
const withoutThe = (value: string) => value.replace(/^the\s+/i, "");

function splitWish(request: string): { name: string; wishes: Wish[] } | null {
  const wishesFor = (said: string) => WISHES.get(wordsOf(withoutThe(said)).join(" "));
  const [, before, after] = request.match(/^(.+?)\s+(?:for|of|about)\s+(.+)$/i) ?? [];
  if (before && wishesFor(before)) return { name: after, wishes: wishesFor(before)! };
  const parts = request.split(" ");
  for (const count of [2, 1]) {
    const wishes = parts.length > count ? wishesFor(parts.slice(-count).join(" ")) : undefined;
    if (wishes) return { name: parts.slice(0, -count).join(" ").replace(/['’]s?$/, ""), wishes };
  }
  return null;
}

// Without a time zone, "today" is the visitor's own.
export function readSearch(typed: string, now = new Date(), timeZone?: string): Reading {
  const text = /[\p{L}\p{N}]/u.test(typed) ? typed.trim().replace(/\s+/g, " ") : "";
  const reading: Reading = { text, name: "", wishes: [], place: null, isQuestion: false };
  if (!text) return reading;

  const request = text.replace(LEAD_IN, "").replace(TRAILER, "");
  const words = wordsOf(request);
  const marked = isMarked(text);
  const place = marked ? null : readPlace(words, { today: leagueToday(now, timeZone), tonight: leagueTonight(now, timeZone) });
  if (place) return { ...reading, place };

  const split = marked || OPENERS.has(words[0]) ? null : splitWish(request);
  const nameWords = split ? wordsOf(split.name) : [];
  if (split && nameWords.some((word) => word !== "the") && !hasTopic(nameWords) && !isMoreThanName(nameWords)) {
    return { ...reading, name: split.name, wishes: split.wishes };
  }
  // Someone named in a question is still worth offering, but a long one is not looked up.
  return { ...reading, name: words.length > LONGEST_NAME_WORDS ? "" : request, isQuestion: marked || isMoreThanName(words) };
}

// ---- Which name is meant ----

// A letter as names are compared: no accent, no case, and a hyphen is a space.
const foldLetter = (letter: string) => slugifySegment(letter) || (/[\s-]/.test(letter) ? " " : letter);
const isSkipped = (letter: string) => /['’.]/.test(letter);

// Where `typed` ends inside `name` when it begins at `from`, or null when they differ.
function matchFrom(typed: string[], name: string[], from: number): number | null {
  let at = from;
  for (const letter of typed) {
    while (at < name.length && isSkipped(name[at])) at += 1;
    if (at >= name.length || foldLetter(name[at]) !== letter) return null;
    at += 1;
  }
  return at;
}

// Where `typed` sits in `name`, from the beginning of a word.
function findStart(typed: string, name: string): { from: number; to: number; letters: string[] } | null {
  const wanted = [...typed.normalize("NFC").trimStart()].filter((letter) => !isSkipped(letter)).map(foldLetter);
  const letters = [...name.normalize("NFC")];
  if (!wanted.length) return null;
  for (const [from] of letters.entries()) {
    if (from > 0 && !/[\s-]/.test(letters[from - 1])) continue;
    const to = matchFrom(wanted, letters, from);
    if (to !== null) return { from, to, letters };
  }
  return null;
}

// The rest of `name` to offer after what was typed: "lebr" gets "on James", and "curr" gets "y".
export function completeName(typed: string, name: string): { rest: string; value: string } | null {
  const found = findStart(typed, name);
  if (!found) return null;
  const { from, to, letters } = found;
  const rest = letters.slice(to).join("");
  return rest.trim() ? { rest, value: letters.slice(from).join("") } : null;
}

const saysWholeWords = (typed: string, name: string) => ` ${wordsOf(name).join(" ")} `.includes(` ${wordsOf(typed).join(" ")} `);
const sharesWord = (typed: string, name: string) => {
  const words = new Set(wordsOf(name));
  return wordsOf(typed).some((word) => word.length > 2 && words.has(word));
};

// How many letters are wrong, missing, extra or swapped with their neighbor.
function typos(a: string, b: string): number {
  let [older, old, row] = [[] as number[], [] as number[], Array.from({ length: b.length + 1 }, (_, index) => index)];
  for (let i = 1; i <= a.length; i += 1) {
    [older, old, row] = [old, row, [i]];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(old[j] + 1, row[j - 1] + 1, old[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], older[j - 2] + 1);
    }
  }
  return row[b.length];
}

const allowedTypos = (letters: number) => (letters < 5 ? 0 : letters < 9 ? 1 : letters < 16 ? 2 : 3);

// All of what was typed is the name, or neighboring words of it, give or take a few letters.
// The backend's "fuzzy" is not enough: it also finds Jayson Tatum in "is tatum good".
function isMisspelling(typed: string, name: string): boolean {
  const said = wordsOf(typed);
  if (hasTopic(said)) return false;
  const limit = allowedTypos(said.join("").length);
  const words = wordsOf(name);
  const alike = (spelling: string) => Math.abs(spelling.length - said.join("").length) <= limit && typos(said.join(""), spelling) <= limit;
  return words.some((_, from) => words.slice(from).some((__, count) => alike(words.slice(from, from + count + 1).join("")))) ||
    // "Tatum Jayson"
    typos(said.toSorted().join(""), words.toSorted().join("")) <= limit;
}

function isMeant({ name, wishes }: Reading, match: NameMatch): boolean {
  if (wishes.length && !wishFor(wishes, match)) return false;
  if (match.match === "nickname") return !hasTopic(wordsOf(name)) || sharesWord(name, match.name);
  if (match.match === "exact") return true;
  // "all stats" is not about Allen Iverson: with a wish after it, a name has been finished.
  if (wishes.length ? saysWholeWords(name, match.name) : findStart(name, match.name)) return true;
  if (match.match === "partial" && !wishes.length) return wordsOf(name).join("").length >= 5;
  return isMisspelling(name, match.name);
}

const wishFor = (wishes: Wish[], match: NameMatch) => wishes.find((wish) => wish.for === "either" || wish.for === match.type);

// Teams go by names this app knows by itself, so they never have to wait.
function knownTeam(name: string): NameMatch | null {
  const said = wordsOf(withoutThe(name)).join(" ");
  const inCity = TEAMS.filter((team) => team.city.toLowerCase() === said);
  const team = teamFromSlug(said) ?? (inCity.length === 1 ? inCity[0] : undefined);
  return team ? { type: "team", id: team.id, name: teamFullName(team), subtitle: team.abbreviation, url: teamHref(team), match: "exact" } : null;
}

function nameChoice({ wishes }: Reading, match: NameMatch): Choice {
  const wish = wishFor(wishes, match);
  const page = wish?.page?.(match) ?? match.url;
  return { kind: "name", match, href: wish?.hash ? `${page}#${wish.hash}` : page, section: wish?.section };
}

// What Enter does.
export function choose(reading: Reading, matches: Matches): Choice {
  const { text, name, place, isQuestion } = reading;
  if (!text) return { kind: "nothing" };
  if (place) return { kind: "place", place };
  if (isMarked(text)) return { kind: "ask" };
  const team = knownTeam(name);
  if (team && isMeant(reading, team)) return nameChoice(reading, team);
  const match = Array.isArray(matches) ? matches.find((candidate) => isMeant(reading, candidate)) : undefined;
  if (match) return nameChoice(reading, match);
  if (isQuestion) return { kind: "ask" };
  if (matches === "loading") return { kind: "wait" };
  const words = wordsOf(name);
  if (matches === "failed" && !hasTopic(words) && words.length <= 3) return { kind: "lookup", href: `/players/${words.join("-")}` };
  return { kind: "ask" };
}

// The names worth showing under what was typed. A guess has to have something in common with it.
export const namesToShow = (reading: Reading, matches: NameMatch[]) =>
  matches.filter((match) => (match.match !== "fuzzy" && match.match !== undefined) || isMeant(reading, match) || sharesWord(reading.name, match.name));
