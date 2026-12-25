import "server-only";

import { need, ToolProblem } from "@/lib/assistant/results";
import { findNames, getPlayerCore } from "@/lib/queries";
import { teamById, teamFromSlug, teamFullName, TEAMS, type Franchise } from "@/lib/teams";
import type { NameMatch } from "@/lib/types";
import { slugifySegment } from "@/lib/utils";
import { parsePlayerId } from "@/lib/validate";

const same = (a: string, b: string) => slugifySegment(a) === slugifySegment(b);
const isExact = (match: NameMatch, name: string) => match.match === "exact" || same(match.name, name);

const listed = (matches: NameMatch[]) =>
  matches.map(({ id, name, subtitle }) => `${name} (${subtitle ? `${subtitle}, ` : ""}id ${id})`).join("; ");

async function search(name: string, type: NameMatch["type"]): Promise<NameMatch[]> {
  if (slugifySegment(name).length < 2) return [];
  return need(await findNames(name), "The name search").data.filter((match) => match.type === type);
}

export type FoundPlayer = { id: number; name: string; team?: string | null; note?: string };

// One player for a name the model wrote. A guess between several people would put one
// player's numbers under another's name, so anything unclear goes back as a question.
export async function findPlayer(name: string): Promise<FoundPlayer> {
  const id = parsePlayerId(name);
  if (id) {
    const known = await getPlayerCore(id);
    if (known.state === "missing") throw new ToolProblem(`No player has the id ${id}. Use the player's name.`);
    return { id, name: need(known, "That player").data.name ?? `Player ${id}` };
  }
  const matches = await search(name, "player");
  if (!matches.length) {
    throw new ToolProblem(`No player named "${name}" was found. Check the spelling or try the full name. If it still fails, tell the user that this site has no such player.`);
  }
  const exact = matches.filter((match) => isExact(match, name));
  const nicknamed = matches.filter((match) => match.match === "nickname");
  // "Curry" is inside "Scurry" too, which is only worth offering when nothing fits better.
  const close = matches.filter((match) => match.match !== "partial" && match.match !== "fuzzy");
  const [only, ...rest] = [exact, nicknamed, close, matches].find((group) => group.length)!;
  if (rest.length) {
    throw new ToolProblem(
      `"${name}" could be: ${listed([only, ...rest])}. The best known comes first. If the conversation makes clear which one is meant, or one is far better known, call again with that id and use the full name in the answer. Otherwise ask the user.`,
    );
  }
  const similar = exact.length ? matches.filter((match) => match !== only && slugifySegment(match.name).startsWith(slugifySegment(name))) : [];
  const note = only.match === "fuzzy"
    ? `No player is named exactly "${name}". This is the closest name, so make clear who the answer is about.`
    : similar.length ? `Others with a similar name: ${listed(similar)}.` : undefined;
  return { id: only.id, name: only.name, team: only.subtitle, note };
}

const cityOf = (value: string) => (same(value, "LA") ? "Los Angeles" : value);

// Teams this app can name by itself, without asking the backend.
export function knownTeams(name: string): Franchise[] {
  const known = teamFromSlug(name);
  return known ? [known] : TEAMS.filter((team) => same(cityOf(team.city), cityOf(name)));
}

export async function findTeam(name: string): Promise<Franchise> {
  let found = knownTeams(name);
  if (!found.length) {
    const matches = await search(name, "team");
    const exact = matches.filter((match) => isExact(match, name) || match.match === "nickname");
    found = (exact.length ? exact : matches).flatMap((match) => teamById(match.id) ?? []);
  }
  if (found.length === 1) return found[0];
  throw new ToolProblem(
    found.length
      ? `"${name}" could be: ${found.map(teamFullName).join("; ")}. Call again with one of these, or ask the user.`
      : `No current NBA team is called "${name}". Use the name the franchise has today.`,
  );
}
