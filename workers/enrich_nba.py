"""NBA Stats enrichment for facts the SportsDataverse archive lacks.

stats.nba.com blocks cloud runners, so this is run by hand from a home network.
It makes one request at a time, caches every raw response, resumes where it
stopped, and writes small normalized seed files that the archive importer loads.

    python workers/enrich_nba.py fetch CACHE_DIR
    python workers/enrich_nba.py build CACHE_DIR
"""

import argparse
import csv
import json
import sys
import time
from pathlib import Path

SEEDS = Path(__file__).with_name("nba_archive") / "seeds"
INTERVAL_SECONDS = 1.25
MAX_CONSECUTIVE_ERRORS = 4
# Box scores only identify starters from 2017-18 on, so older seasons use the
# league dashboard filtered to starts.
STARTER_SEASONS = range(1996, 2017)
# The archive's season totals start in 1996-97. Older seasons come from career pages.
FIRST_ARCHIVE_SEASON = 1996
CAREER_COLUMNS = ["GP", "GS", "MIN", "PTS", "OREB", "DREB", "REB", "AST", "STL", "BLK", "TOV",
                  "PF", "FGM", "FGA", "FG3M", "FG3A", "FTM", "FTA"]
TEAM_IDS = range(1610612737, 1610612767)
# One row per season is kept for these honors. Weekly and monthly awards repeat
# within a season and the player page does not show them.
AWARDS = {
    "All-Defensive Team",
    "All-NBA",
    "All-Rookie Team",
    "Eastern Conference Finals Most Valuable Player",
    "Hall of Fame Inductee",
    "NBA All-Star",
    "NBA All-Star Most Valuable Player",
    "NBA Champion",
    "NBA Clutch Player of the Year",
    "NBA Comeback Player of the Year",
    "NBA Cup All-Tournament Team",
    "NBA Cup Most Valuable Player",
    "NBA Defensive Player of the Year",
    "NBA Finals Most Valuable Player",
    "NBA In-Season Tournament All-Tournament",
    "NBA In-Season Tournament Most Valuable Player",
    "NBA Most Improved Player",
    "NBA Most Valuable Player",
    "NBA Rookie of the Year",
    "NBA Sixth Man of the Year",
    "NBA Sportsmanship",
    "Olympic Bronze Medal",
    "Olympic Gold Medal",
    "Olympic Silver Medal",
    "Western Conference Finals Most Valuable Player",
}


def season_label(start):
    return f"{start}-{(start + 1) % 100:02d}"


def rows(payload, name=None):
    for result in payload["resultSets"]:
        if name is None or result["name"] == name:
            return [dict(zip(result["headers"], row, strict=True)) for row in result["rowSet"]]
    return []


class Fetcher:
    def __init__(self, cache):
        self.cache = cache
        self.errors = 0
        self.missed = []
        self.last = 0.0

    def get(self, name, endpoint, **params):
        path = self.cache / f"{name}.json"
        if path.is_file():
            return json.loads(path.read_text())
        time.sleep(max(0.0, INTERVAL_SECONDS - (time.monotonic() - self.last)))
        self.last = time.monotonic()
        try:
            payload = endpoint(timeout=30, **params).get_dict()
            if not payload.get("resultSets"):
                raise ValueError("response has no result sets")
        except Exception as error:
            self.errors += 1
            self.missed.append(name)
            print(f"{name}: {type(error).__name__}", file=sys.stderr)
            if self.errors >= MAX_CONSECUTIVE_ERRORS:
                raise SystemExit("Stopping after repeated errors; rerun to resume") from error
            time.sleep(15 * self.errors)
            return None
        self.errors = 0
        path.parent.mkdir(parents=True, exist_ok=True)
        partial = path.with_suffix(".partial")
        partial.write_text(json.dumps(payload))
        partial.rename(path)
        return payload


def recorded(totals):
    """The same totals without attempts the NBA has no record of.

    It lists 18 made out of 0 tried for some early playoffs, mostly those of 1949-50.
    """
    for made, tried in (("FGM", "FGA"), ("FG3M", "FG3A"), ("FTM", "FTA")):
        if (totals[made] or 0) > (totals[tried] or 0):
            totals = {**totals, tried: None}
    return totals


def by_career(index):
    """Current rosters first, then the longest and most productive careers."""

    def value(row):
        years = int(row["TO_YEAR"]) - int(row["FROM_YEAR"]) + 1
        return years * sum(row[stat] or 0 for stat in ("PTS", "REB", "AST"))

    return sorted(index, key=lambda row: (not row["ROSTER_STATUS"], -value(row)))


def fetch(cache, current):
    from nba_api.stats.endpoints import (
        leaguedashplayerstats,
        playerawards,
        playercareerstats,
        playerindex,
        teamdetails,
    )

    fetcher = Fetcher(cache)
    index = fetcher.get(
        "playerindex", playerindex.PlayerIndex,
        league_id="00", season=current, historical_nullable=1,
    )
    if index is None:
        raise SystemExit("The player index is required")
    for team_id in TEAM_IDS:
        fetcher.get(f"teams/{team_id}", teamdetails.TeamDetails, team_id=team_id)
    for start in STARTER_SEASONS:
        for kind in ("Regular Season", "Playoffs"):
            fetcher.get(
                f"starters/{start}-{kind.split()[0].lower()}",
                leaguedashplayerstats.LeagueDashPlayerStats,
                season=season_label(start), season_type_all_star=kind,
                starter_bench_nullable="Starters", per_mode_detailed="Totals",
            )
    players = by_career(rows(index))
    before_archive = [row for row in players if int(row["FROM_YEAR"]) < FIRST_ARCHIVE_SEASON]
    for kind, people, endpoint, options in (
        ("careers", before_archive, playercareerstats.PlayerCareerStats,
         {"per_mode36": "Totals", "league_id_nullable": "00"}),
        ("awards", players, playerawards.PlayerAwards, {}),
    ):
        for count, player in enumerate(people, 1):
            player_id = player["PERSON_ID"]
            fetcher.get(f"{kind}/{player_id}", endpoint, player_id=player_id, **options)
            if count % 250 == 0:
                print(f"{kind}: {count}/{len(people)}", file=sys.stderr, flush=True)
    if fetcher.missed:
        raise SystemExit(f"Rerun to retry what failed: {', '.join(fetcher.missed)}")


def write_csv(name, header, data):
    """Replace a seed. History only grows, so a shorter list means the crawl is unfinished."""
    SEEDS.mkdir(parents=True, exist_ok=True)
    if (SEEDS / name).is_file():
        with (SEEDS / name).open(newline="", encoding="utf-8") as file:
            stored = sum(1 for _ in csv.reader(file)) - 1
        if len(data) < stored:
            raise SystemExit(f"{name}: only {len(data)} rows, but {stored} are stored. "
                             "Finish `fetch` first.")
    with (SEEDS / name).open("w", newline="", encoding="utf-8") as file:
        writer = csv.writer(file, lineterminator="\n")
        writer.writerow(header)
        writer.writerows(data)
    print(f"{name}: {len(data)} rows", file=sys.stderr)


def build(cache):
    def load(path):
        return json.loads(path.read_text())

    header = ["player_id", "first_name", "last_name", "position", "jersey", "height", "weight",
              "school", "country", "draft_year", "draft_round", "draft_number",
              "from_year", "to_year"]
    source = ["PERSON_ID", "PLAYER_FIRST_NAME", "PLAYER_LAST_NAME", "POSITION", "JERSEY_NUMBER",
              "HEIGHT", "WEIGHT", "COLLEGE", "COUNTRY", "DRAFT_YEAR", "DRAFT_ROUND",
              "DRAFT_NUMBER", "FROM_YEAR", "TO_YEAR"]
    index = sorted(rows(load(cache / "playerindex.json")), key=lambda row: row["PERSON_ID"])
    write_csv("players.csv", header,
              [["" if row[key] is None else str(row[key]).strip() for key in source]
               for row in index])

    awards = set()
    fetched = 0
    for path in (cache / "awards").glob("*.json"):
        fetched += 1
        for row in rows(load(path), "PlayerAwards"):
            if row["DESCRIPTION"] in AWARDS and row["SEASON"]:
                team = str(row["ALL_NBA_TEAM_NUMBER"] or "").strip()
                season = row["SEASON"].strip()
                if "-" in season:  # One is listed as 2006-06, beside the right one.
                    season = season_label(int(season[:4]))
                awards.add((int(row["PERSON_ID"]), season, row["DESCRIPTION"],
                            (row["SUBTYPE1"] or "").strip(), team if team.isdigit() else ""))
    write_csv("awards.csv", ["player_id", "season", "description", "subtype1", "team_number"],
              sorted(awards))
    print(f"awards cover {fetched} of {len(index)} players", file=sys.stderr)

    careers = []
    fetched = 0
    for path in (cache / "careers").glob("*.json"):
        fetched += 1
        for name, kind in (("SeasonTotalsRegularSeason", "Regular Season"),
                           ("SeasonTotalsPostSeason", "Playoffs")):
            seasons = {}
            for row in rows(load(path), name):
                if row["SEASON_ID"] < season_label(FIRST_ARCHIVE_SEASON):
                    seasons.setdefault(row["SEASON_ID"], []).append(row)
            for season, parts in seasons.items():
                # A traded player has a row per club, in order, and one for the whole season.
                whole = recorded(next((row for row in parts if row["TEAM_ID"] == 0), parts[0]))
                club = [row["TEAM_ID"] for row in parts if row["TEAM_ID"]][-1]
                careers.append([season, kind, whole["PLAYER_ID"], club, int(whole["PLAYER_AGE"])
                                if whole["PLAYER_AGE"] else None,
                                *(whole[column] for column in CAREER_COLUMNS)])
    write_csv("careers.csv", ["season", "season_type", "player_id", "team_id", "age",
                              *(column.lower() for column in CAREER_COLUMNS)],
              sorted(careers, key=lambda row: row[:3]))
    print(f"careers cover {fetched} players", file=sys.stderr)

    starts = []
    for path in (cache / "starters").glob("*.json"):
        start, kind = path.stem.split("-")
        label = "Regular Season" if kind == "regular" else "Playoffs"
        starts.extend((season_label(int(start)), label, row["PLAYER_ID"], row["GP"])
                      for row in rows(load(path)))
    write_csv("starts.csv", ["season", "season_type", "player_id", "games_started"],
              sorted(starts))

    details = []
    for path in sorted((cache / "teams").glob("*.json")):
        payload = load(path)
        info = rows(payload, "TeamBackground")[0]
        # The NBA stopped updating general managers, arena capacities and G League affiliates
        # here (Atlanta still lists Travis Schlenk), so those are left out.
        details.append({
            "team_id": info["TEAM_ID"],
            "year_founded": info["YEARFOUNDED"],
            "arena": info["ARENA"],
            "owner": info["OWNER"],
            "head_coach": info["HEADCOACH"],
            **{
                field: [f"{row['YEARAWARDED']} vs {row['OPPOSITETEAM']}" if row["OPPOSITETEAM"]
                        else str(row["YEARAWARDED"]) for row in rows(payload, name)]
                for field, name in (("championships", "TeamAwardsChampionships"),
                                    ("conference_titles", "TeamAwardsConf"),
                                    ("division_titles", "TeamAwardsDiv"))
            },
            "hall_of_famers": [row["PLAYER"] for row in rows(payload, "TeamHof")
                               if row["PLAYER"]],
            "retired_numbers": [f"{row['PLAYER']} #{row['JERSEY']}" if row["JERSEY"]
                                else row["PLAYER"] for row in rows(payload, "TeamRetired")
                                if row["PLAYER"]],
            "social_sites": {row["ACCOUNTTYPE"].lower(): row["WEBSITE_LINK"]
                             for row in rows(payload, "TeamSocialSites") if row["WEBSITE_LINK"]},
        })
    SEEDS.mkdir(parents=True, exist_ok=True)
    (SEEDS / "teams.json").write_text(
        json.dumps(details, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"teams.json: {len(details)} rows", file=sys.stderr)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=["fetch", "build"])
    parser.add_argument("cache", type=Path)
    parser.add_argument("--season", default="2026-27", help="Current season for the player index")
    args = parser.parse_args()
    if args.action == "fetch":
        fetch(args.cache, args.season)
    else:
        build(args.cache)
