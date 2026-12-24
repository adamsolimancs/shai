# ShAI data inventory

The daily job is described in [PIPELINE.md](../PIPELINE.md), and the importer in the
[workers README](../workers/README.md). Counts are from a full import on December 24, 2026.

| Table | Rows | Source |
| --- | ---: | --- |
| `teams` | 30 | NBA-ID directory. Relocated franchises share one ID. |
| `players`, `player_info` | 5,213 / 5,207 | NBA player index, archive rosters and drafts. |
| `games` | 39,257 | Archive schedules, 1996–97 on. Tip-off times come from ESPN. |
| `boxscores` | 38,479 | Archive team box scores. Team turnovers, quarter scores, attendance and current arenas come from ESPN. |
| `boxscore_players` | 797,580 | Archive player box scores, without players who did not play. |
| `player_season_stats` | 37,993 | 1996–97 on: archive season totals, with games started from the NBA before 2017–18 and from box scores after. 1946–47 to 1995–96: NBA career pages, collected once. |
| `league_standings` | 922 | Archive standings. |
| `team_season_history` | 1,844 | Archive team stats and standings. Playoff records and Finals results are counted from the games. |
| `team_advanced_stats` | 922 | Archive team stats. |
| `league_leader_rows` | 33,630 | Derived from season totals with the rules in `workers/nba_archive/mapping.py`. |
| `team_details` | 30 | NBA team pages, collected once. Head coaches refresh daily from the archive. |
| `player_awards` | 5,778 | NBA player pages, collected once a year. |
| `news_articles` | | Written by the [news service](../backend/app/services/news.py). Use only feeds that permit it, and link to the original. |
| `api_snapshots` | | `team_stats:<season>:Base:PerGame` comes from the importer. Other entries come from the services that read them. |
| `ingestion_state` | | Each importer records its attempts here. |
| `user_accounts` | | Created by sign-in. |

Games, box scores and standings start in 1996–97, because the archive has no schedule,
standings or season totals before that.

`202612240002_nba_record_errors.sql` corrects two mistakes in the NBA's records in a database
that already has them. Apply it after the seed files that came with it are in use, because an
import with the older ones puts the mistakes back. It can be applied again.

## Licenses and credit

| Source | Used for | Terms |
| --- | --- | --- |
| [SportsDataverse archive](https://github.com/sportsdataverse/sportsdataverse-data) | Every daily table | [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) for the compilation. Credit is required. |
| [ESPN scoreboard](https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard) | Final scores until the archive has the box score | Public endpoint without a published license. |
| NBA Stats, through [nba_api](https://github.com/swar/nba_api) | The files in `workers/nba_archive/seeds/` | [NBA.com terms of use](https://www.nba.com/termsofuse). The nba_api license covers its code, not the data. |

The site must show this credit wherever it shows the data. A site-wide footer is enough:

> Data: [SportsDataverse](https://github.com/sportsdataverse/sportsdataverse-data) (sportsdataverse.org), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), adapted by ShAI.

Everything before "adapted by ShAI" is the wording SportsDataverse asks for in its
[data use note](https://github.com/sportsdataverse/sportsdataverse-data/blob/main/DATA-USE.md).
The rest is there because the license asks anyone who changes the data to say so.

The footer also credits NBA.com for the seed files, because the NBA's terms ask for that wherever
its statistics are shown. Those terms also rule out ads, sponsors, betting and fantasy games, and
they bar comprehensive, regularly updated statistics databases that the NBA has not agreed to.
Nobody has settled whether that reaches statistics that come from someone else.

The same note says that SportsDataverse cannot license what belongs to the NBA or ESPN. Their
terms still apply to the numbers underneath, and team names and logos are not covered. Free,
noncommercial sites are fine for SportsDataverse with the credit. Read the providers' terms
before charging for anything.

## History: archives that were checked and not used

These audits from autumn 2026 looked for data before 1996–97. Nothing from Kaggle is stored.
The NBA's career pages turned out to cover season averages. They hold 11,184 regular-season
player seasons, the same number as the second archive below.

### Kaggle game archive audit

The [Kaggle API metadata for Eoin Moore's dataset](https://www.kaggle.com/api/v1/datasets/view/eoinamoore/historical-nba-data-and-player-box-scores)
declares CC0 and reported version 548. Its publisher says the pipeline collects
from NBA.com. The license declaration establishes what the uploader claims
for the dataset. It leaves upstream publication rights unresolved. [Pipeline
source](https://github.com/eoinmooremath/nba-data-pipeline)

The regular-season and playoff files contained 33,378 listed games and 661,848
distinct player-game rows from 1946–47 through 1995–96. Of 2,446 player IDs,
2,440 matched the local NBA static directory by ID. The six remaining IDs need
individual review. There were 712 games with a score reconciliation or team
coverage exception in the initial check, which used the supplied team IDs.

The file contains only 18 regular-season games for 1946–47. Joe Fulks has 12
regular-season rows totaling 247 points. The NBA lists 60 games and the
Warriors' official media guide lists 1,389 points. The same file matches the
NBA's published games and points for Wilt Chamberlain's 1961–62 and Michael
Jordan's 1986–87 regular seasons. Individual matches cannot establish full
season coverage. The earliest player rows also use zeros for some stats the
NBA marks unavailable. [Fulks NBA player page](https://www.nba.com/player/76764/joe-fulks)
· [Warriors media guide](https://ak-static-int.nba.com/wp-content/uploads/sites/3/2016/10/2016-17-Media-Guide-Warriors.pdf)
· [NBA historical scoring comparison](https://api-hub.nba.com/news/embiid-70-highest-per-minute-scoring-average)

Use direct season totals for the oldest player seasons. Before import, map
identities and franchises, preserve missing stats as null, use the combined
season total for traded players, and validate season coverage and benchmark
players. Use this game archive only where its coverage and box scores pass
those checks.

### Better candidate for early regular-season totals

[Sumitro Datta's NBA Stats archive](https://www.kaggle.com/datasets/sumitrodatta/nba-aba-baa-stats)
includes `Player Totals.csv` and `Player Career Info.csv`. Its [Kaggle API
metadata](https://www.kaggle.com/api/v1/datasets/view/sumitrodatta/nba-aba-baa-stats)
declares CC0 and reported version 57. It uses Basketball Reference player IDs.
[Sports Reference data use policy](https://www.sports-reference.com/data_use.html)

For NBA and BAA regular seasons, the downloaded files cover all 50 requested
years. They contain 11,184 player-season groups after combining team stints.
All 1,093 multi-team groups have exactly one combined totals row. The archive
matches the official scoring and games-played benchmarks for Fulks, Chamberlain,
and Jordan above, and preserves unavailable fields for Fulks as `NA`.

A unique normalized name and exact birth date joined 10,302 player-season
groups to an NBA ID in Moore's `Players.csv`. The remaining 882 groups cover 286
identities and need a verified crosswalk before import. This test establishes
a path for regular-season totals. Historical playoff totals still need a
qualified source. No historical data was written to the configured database.
