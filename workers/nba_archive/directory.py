"""Facts that belong to no archived season: bios, rosters, awards, franchises, old careers."""

import csv
import json
from pathlib import Path

import duckdb

from .mapping import PLAYER_SEASONS, Rows, query, reason, rounded
from .sources import season_label

SEEDS = Path(__file__).with_name("seeds")
POSITIONS = {"G": "Guard", "F": "Forward", "C": "Center"}
MIN_ROSTERED = 360  # 30 teams of at least 12. A smaller file is incomplete.


def read_seed(name):
    with (SEEDS / name).open(encoding="utf-8", newline="") as handle:
        return [{key: value or None for key, value in row.items()}
                for row in csv.DictReader(handle)]


def starts_by_season():
    """Games started before 2017-18, when box scores began to mark starters."""
    seasons = {}
    for row in read_seed("starts.csv"):
        seasons.setdefault(row["season"], []).append(
            (int(row["player_id"]), row["season_type"], int(row["games_started"])))
    return seasons


def spell_position(code):
    if not code:
        return None
    return "-".join(POSITIONS.get(part, part) for part in code.split("-"))


def draft_pick(round_number, overall):
    if not round_number or not overall:
        return None
    return f"Round {round_number}, Pick {overall}"


def number(value):
    text = str(value or "").strip()
    return int(text) if text.isdigit() and int(text) > 0 else None


def as_rows(records):
    columns = list(records[0])
    return Rows(columns, [tuple(record[column] for column in columns) for record in records])


def careers_before_archive():
    """Season totals for 1946-47 to 1995-96, which only the NBA's career pages have.

    A statistic the NBA did not keep yet stays empty. Clubs that folded have no row in
    `teams`, so their seasons carry no team.
    """
    connection = duckdb.connect()
    connection.execute(f"""
        CREATE TABLE season_totals AS
        SELECT * EXCLUDE (team_id),
               CASE WHEN team_id BETWEEN 1610612737 AND 1610612766 THEN team_id END AS team_id,
               {rounded("fgm", "nullif(fga, 0)", 3)} AS fg_pct,
               {rounded("fg3m", "nullif(fg3a, 0)", 3)} AS fg3_pct,
               {rounded("ftm", "nullif(fta, 0)", 3)} AS ft_pct,
               {rounded("pts", "nullif(2 * (fga + 0.44 * fta), 0)", 3)} AS ts_pct
        FROM read_csv(?, header = true, types = {{'season': 'TEXT', 'season_type': 'TEXT'}},
                      sample_size = -1)""", [str(SEEDS / "careers.csv")])
    rows = query(connection, PLAYER_SEASONS)
    connection.close()
    return rows


def map_directory(files_by_year, updated_at, errors):
    """Combine the NBA player index with every given roster. The current roster wins.

    A file that cannot be read is reported in `errors`, and counts as missing.
    """
    current = max(files_by_year)
    connection = duckdb.connect()

    def read(name, sql, years=files_by_year):
        paths = [str(files_by_year[year][name].path) for year in years
                 if name in files_by_year[year]]
        if not paths:
            return []
        try:
            return query(connection, sql, [paths]).dicts()
        except duckdb.Error as error:
            message = f"{name} cannot be read: {reason(error)}"
            if message not in errors:  # The season's own mapping can report the same file.
                errors.append(message)
            return []

    bios = {row["player_id"]: {
        "full_name": f"{row['first_name'] or ''} {row['last_name'] or ''}".strip(),
        "first_name": row["first_name"], "last_name": row["last_name"],
        "position": spell_position(row["position"]), "jersey": row["jersey"],
        "height": row["height"], "weight": number(row["weight"]),
        "school": row["school"], "country": row["country"],
        "draft_year": number(row["draft_year"]),
        "draft_pick": draft_pick(number(row["draft_round"]), number(row["draft_number"])),
        "from_year": number(row["from_year"]), "to_year": number(row["to_year"]),
    } for row in read_seed("players.csv")}

    rostered = {}
    for row in read("rosters", """
            SELECT CAST(player_id AS TEXT) AS player_id, trim(player) AS full_name, team_id,
                   nullif(trim(num), '') AS jersey, position, nullif(trim(height), '') AS height,
                   nullif(trim(weight), '') AS weight, nullif(trim(school), '') AS school,
                   CAST(TRY_STRPTIME(birth_date, '%b %d, %Y') AS DATE) AS birthdate,
                   exp, season
            FROM read_parquet(?, union_by_name = true)
            QUALIFY row_number() OVER (PARTITION BY player_id ORDER BY season DESC, team_id) = 1
            ORDER BY player_id"""):
        bio = bios.setdefault(row["player_id"], {"full_name": row["full_name"]})
        listed = {
            "jersey": row["jersey"], "height": row["height"], "school": row["school"],
            "position": spell_position(row["position"]), "weight": number(row["weight"]),
            "birthdate": row["birthdate"].isoformat() if row["birthdate"] else None,
        }
        on_roster = row["season"] == current
        for key, value in listed.items():
            # The index is newer than an old roster, so an old roster only fills gaps.
            bio[key] = (value or bio.get(key)) if on_roster else (bio.get(key) or value)
        if on_roster:
            rostered[row["player_id"]] = row["team_id"]
            bio["season_experience"] = 0 if row["exp"] == "R" else number(row["exp"])
            if row["exp"] == "R":
                bio["from_year"] = bio.get("from_year") or current - 1
            bio["to_year"] = current - 1

    # A file is named for the season its draft class entered, one year after the draft.
    for row in read("draft", """
            SELECT CAST(person_id AS TEXT) AS player_id, season - 1 AS year, round_number,
                   overall_pick
            FROM read_parquet(?, union_by_name = true) WHERE person_id > 0 ORDER BY season"""):
        bio = bios.get(row["player_id"])
        if bio:
            bio["draft_year"] = bio.get("draft_year") or row["year"]
            bio["draft_pick"] = bio.get("draft_pick") or draft_pick(row["round_number"],
                                                                    row["overall_pick"])

    teams = json.loads((SEEDS / "teams.json").read_text(encoding="utf-8"))
    coaches = {row["team_id"]: row["coach"] for row in read("coaches", """
        SELECT team_id, arg_min(trim(coach_name), sort_sequence) AS coach FROM read_parquet(?)
        WHERE coach_type IN ('Head Coach', 'Interim Head Coach') GROUP BY team_id""", [current])}
    connection.close()
    complete = len(rostered) >= MIN_ROSTERED

    players = [{
        "player_id": player_id, "full_name": bio["full_name"],
        "current_team_id": rostered.get(player_id), "height": bio.get("height"),
        "weight": bio.get("weight"), "draft_year": bio.get("draft_year"),
        "draft_pick": bio.get("draft_pick"), "country": bio.get("country"),
        "college": bio.get("school"),
    } for player_id, bio in bios.items()]
    info = [{
        "player_id": player_id, "first_name": bio.get("first_name"),
        "last_name": bio.get("last_name"), "display_name": bio["full_name"],
        "position": bio.get("position"), "jersey": bio.get("jersey"),
        "birthdate": bio.get("birthdate"), "school": bio.get("school"),
        "country": bio.get("country"), "season_experience": bio.get("season_experience"),
        "roster_status": "Active" if player_id in rostered else "Inactive" if complete else None,
        "from_year": bio.get("from_year"), "to_year": bio.get("to_year"),
        "team_id": rostered.get(player_id), "updated_at": updated_at,
    } for player_id, bio in bios.items()]
    lists = ("championships", "conference_titles", "division_titles", "hall_of_famers",
             "retired_numbers", "social_sites")
    details = [{
        "team_id": team["team_id"], "year_founded": str(team["year_founded"]),
        "arena": team["arena"].strip(), "owner": team["owner"],
        "head_coach": coaches.get(team["team_id"]) if coaches else team["head_coach"],
        **{key: json.dumps(team[key], ensure_ascii=False) for key in lists},
    } for team in teams]
    awards = [{
        "player_id": row["player_id"], "season": row["season"], "description": row["description"],
        "subtype1": row["subtype1"], "all_nba_team_number": number(row["team_number"]),
    } for row in read_seed("awards.csv")]
    tables = {"players": as_rows(players), "player_info": as_rows(info),
              "team_details": as_rows(details)}
    if awards:
        tables["player_awards"] = as_rows(awards)
    if not coaches:
        tables["team_details"].fallback = frozenset({"head_coach"})  # Only as new as the seed.
    tables["player_season_stats"] = careers_before_archive()
    return tables, set(rostered) if complete else set(), season_label(current)
