// The 30 franchises, keyed by the NBA team id every endpoint uses. Keeping this in
// the app means names, links and colors still work while the stats API is asleep.
export type Conference = "East" | "West";

export type Franchise = {
  id: number;
  abbreviation: string;
  city: string;
  name: string;
  slug: string;
  conference: Conference;
  division: string;
  logo: string; // ESPN asset name
  band: string; // header background, dark enough for white text
  key: { light: string; dark: string }; // thin identity marks on each theme
};

const team = (
  id: number,
  abbreviation: string,
  logo: string,
  city: string,
  name: string,
  conference: Conference,
  division: string,
  band: string,
  darkKey: string,
  lightKey = band,
): Franchise => ({
  id,
  abbreviation,
  city,
  name,
  slug: `${city} ${name}`.toLowerCase().replace(/[^a-z0-9]+/g, "-"),
  conference,
  division,
  logo,
  band,
  key: { light: lightKey, dark: darkKey },
});

export const TEAMS: readonly Franchise[] = [
  team(1610612737, "ATL", "atl", "Atlanta", "Hawks", "East", "Southeast", "#b80f2a", "#f0566b"),
  team(1610612738, "BOS", "bos", "Boston", "Celtics", "East", "Atlantic", "#00682b", "#35b06a"),
  team(1610612751, "BKN", "bkn", "Brooklyn", "Nets", "East", "Atlantic", "#1c1c1c", "#ffffff"),
  team(1610612766, "CHA", "cha", "Charlotte", "Hornets", "East", "Southeast", "#1d1160", "#1fb0c6", "#00788c"),
  team(1610612741, "CHI", "chi", "Chicago", "Bulls", "East", "Central", "#b50f39", "#f05a7c"),
  team(1610612739, "CLE", "cle", "Cleveland", "Cavaliers", "East", "Central", "#6f0030", "#fdbb30"),
  team(1610612742, "DAL", "dal", "Dallas", "Mavericks", "West", "Southwest", "#004a7d", "#5ba8e0"),
  team(1610612743, "DEN", "den", "Denver", "Nuggets", "West", "Northwest", "#0e2240", "#fec524"),
  team(1610612765, "DET", "det", "Detroit", "Pistons", "East", "Central", "#1d42ba", "#f0566b", "#c8102e"),
  team(1610612744, "GSW", "gs", "Golden State", "Warriors", "West", "Pacific", "#1d428a", "#ffc72c"),
  team(1610612745, "HOU", "hou", "Houston", "Rockets", "West", "Southwest", "#b50f39", "#f05a7c"),
  team(1610612754, "IND", "ind", "Indiana", "Pacers", "East", "Central", "#002d62", "#fdbb30"),
  team(1610612746, "LAC", "lac", "LA", "Clippers", "West", "Pacific", "#0c2340", "#f0566b", "#c8102e"),
  team(1610612747, "LAL", "lal", "Los Angeles", "Lakers", "West", "Pacific", "#552583", "#fdb927"),
  team(1610612763, "MEM", "mem", "Memphis", "Grizzlies", "West", "Southwest", "#12173f", "#8fa8da", "#5d76a9"),
  team(1610612748, "MIA", "mia", "Miami", "Heat", "East", "Southeast", "#98002e", "#f9a01b"),
  team(1610612749, "MIL", "mil", "Milwaukee", "Bucks", "East", "Central", "#00471b", "#58b27c"),
  team(1610612750, "MIN", "min", "Minnesota", "Timberwolves", "West", "Northwest", "#0c2340", "#78be20", "#236192"),
  team(1610612740, "NOP", "no", "New Orleans", "Pelicans", "West", "Southwest", "#0c2340", "#c9ae7c", "#85714d"),
  team(1610612752, "NYK", "ny", "New York", "Knicks", "East", "Atlantic", "#005a9c", "#f58426"),
  team(1610612760, "OKC", "okc", "Oklahoma City", "Thunder", "West", "Northwest", "#0069a8", "#48b0ec"),
  team(1610612753, "ORL", "orl", "Orlando", "Magic", "East", "Southeast", "#0065a4", "#5bb0e6"),
  team(1610612755, "PHI", "phi", "Philadelphia", "76ers", "East", "Atlantic", "#005a9c", "#5ba8e6"),
  team(1610612756, "PHX", "phx", "Phoenix", "Suns", "West", "Pacific", "#1d1160", "#f08a3c", "#c9500f"),
  team(1610612757, "POR", "por", "Portland", "Trail Blazers", "West", "Northwest", "#b3262a", "#f56b6f"),
  team(1610612758, "SAC", "sac", "Sacramento", "Kings", "West", "Pacific", "#5a2d81", "#b48cdc"),
  team(1610612759, "SAS", "sa", "San Antonio", "Spurs", "West", "Southwest", "#1c1c1c", "#c4ced4"),
  team(1610612761, "TOR", "tor", "Toronto", "Raptors", "East", "Atlantic", "#b50f39", "#f05a7c"),
  team(1610612762, "UTA", "utah", "Utah", "Jazz", "West", "Northwest", "#4e008e", "#b48ce8"),
  team(1610612764, "WAS", "wsh", "Washington", "Wizards", "East", "Southeast", "#002b5c", "#f0667c", "#c8102e"),
];

const byId = new Map(TEAMS.map((entry) => [entry.id, entry]));
const byAbbreviation = new Map(TEAMS.map((entry) => [entry.abbreviation, entry]));

export function teamById(id: number | null | undefined): Franchise | undefined {
  return id == null ? undefined : byId.get(id);
}

export function teamByAbbreviation(value: string | null | undefined): Franchise | undefined {
  return value ? byAbbreviation.get(value.trim().toUpperCase()) : undefined;
}

export const teamFullName = (entry: Franchise) => `${entry.city} ${entry.name}`;
// Pass a season to open the team's page for that year.
export const teamHref = (entry: Franchise, season?: string) => `/teams/${entry.slug}${season ? `?season=${season}` : ""}`;

// Accepts the canonical slug plus the shapes older links and search results use:
// "lal", "lakers", "los-angeles-clippers", "1610612747".
export function teamFromSlug(value: string): Franchise | undefined {
  const slug = value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)+/g, "");
  if (!slug) return undefined;
  if (slug === "los-angeles-clippers") return byAbbreviation.get("LAC");
  return (
    byId.get(Number(slug)) ??
    byAbbreviation.get(slug.toUpperCase()) ??
    TEAMS.find((entry) => entry.slug === slug || entry.name.toLowerCase().replace(/[^a-z0-9]+/g, "-") === slug)
  );
}

// Some sources file the Warriors under "San Francisco", a city they left in 1971.
export function teamNameFor(
  id: number | null | undefined,
  city: string | null | undefined,
  name: string | null | undefined,
): string {
  const known = teamById(id);
  const cleanCity = city?.trim() === "San Francisco" ? "Golden State" : city?.trim();
  const cleanName = name?.trim();
  if (cleanCity && cleanName) {
    return cleanName.startsWith(cleanCity) ? cleanName : `${cleanCity} ${cleanName}`;
  }
  return cleanName || (known ? teamFullName(known) : "");
}

// A franchise keeps its id when it moves, so a 2005-06 Sonics row must not wear a Thunder
// logo. The Nets and Grizzlies also kept their nicknames, which leaves the abbreviation or
// the city to tell New Jersey from Brooklyn and Vancouver from Memphis.
const MOVED = /^(NJN|VAN)$|new jersey|vancouver/i;

export function isCurrentIdentity(
  id: number | null | undefined,
  name: string | null | undefined,
  cityOrAbbreviation?: string | null,
): boolean {
  const known = teamById(id);
  if (!known || [name, cityOrAbbreviation].some((value) => value && MOVED.test(value.trim()))) return false;
  return !name || name.toLowerCase().includes(known.name.toLowerCase());
}

export function teamLogoUrl(entry: Franchise, theme: "light" | "dark" = "light"): string {
  const folder = theme === "dark" ? "500-dark" : "500";
  return `https://a.espncdn.com/combiner/i?img=/i/teamlogos/nba/${folder}/${entry.logo}.png&w=160&h=160`;
}

export function headshotUrl(playerId: number): string {
  return `https://cdn.nba.com/headshots/nba/latest/260x190/${playerId}.png`;
}
