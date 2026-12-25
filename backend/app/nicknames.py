"""Names people type that are not part of a player's or team's stored name.

IDs are the NBA's. The full name beside each one is there for readers, and a test checks it.
"""

from __future__ import annotations

from .utils import search_words

PLAYERS: tuple[tuple[int, str, tuple[str, ...]], ...] = (
    (2544, "LeBron James", ("king james", "bron", "lbj")),
    (201939, "Stephen Curry", ("steph", "steph curry", "chef curry")),
    (201142, "Kevin Durant", ("kd", "slim reaper", "durantula")),
    (203507, "Giannis Antetokounmpo", ("greek freak", "the greek freak")),
    (1641705, "Victor Wembanyama", ("wemby",)),
    (1628983, "Shai Gilgeous-Alexander", ("sga",)),
    (101108, "Chris Paul", ("cp3", "point god")),
    (203076, "Anthony Davis", ("ad", "the brow")),
    (203081, "Damian Lillard", ("dame", "dame time", "dame dolla")),
    (202331, "Paul George", ("pg13", "pg", "pg 13")),
    (2546, "Carmelo Anthony", ("melo",)),
    (406, "Shaquille O'Neal", ("shaq", "the diesel")),
    (203999, "Nikola Jokić", ("joker", "the joker")),
    (1629029, "Luka Dončić", ("luka magic", "luca", "luca doncic")),
    (201935, "James Harden", ("the beard",)),
    (201566, "Russell Westbrook", ("russ", "brodie")),
    (202710, "Jimmy Butler III", ("jimmy buckets",)),
    (202695, "Kawhi Leonard", ("the klaw", "the claw")),
    (1626157, "Karl-Anthony Towns", ("kat",)),
    (1630162, "Anthony Edwards", ("ant", "ant man", "antman")),
    (1626164, "Devin Booker", ("book",)),
    (1628378, "Donovan Mitchell", ("spida",)),
    (1630169, "Tyrese Haliburton", ("hali",)),
    (1628973, "Jalen Brunson", ("jb",)),
    (202681, "Kyrie Irving", ("uncle drew",)),
    (202691, "Klay Thompson", ("game 6 klay",)),
    (203110, "Draymond Green", ("dray",)),
    (1628369, "Jayson Tatum", ("jt",)),
    (204001, "Kristaps Porziņģis", ("kp", "unicorn")),
    (201565, "Derrick Rose", ("d rose", "drose")),
    (201942, "DeMar DeRozan", ("deebo",)),
    (2548, "Dwyane Wade", ("d wade", "dwade")),
    (977, "Kobe Bryant", ("black mamba", "mamba")),
    (893, "Michael Jordan", ("mj", "air jordan", "his airness")),
    (77142, "Magic Johnson", ("earvin johnson",)),
    (1449, "Larry Bird", ("larry legend",)),
    (76003, "Kareem Abdul-Jabbar", ("lew alcindor",)),
    (947, "Allen Iverson", ("ai", "the answer")),
    (1495, "Tim Duncan", ("the big fundamental", "big fundamental")),
    (708, "Kevin Garnett", ("kg", "the big ticket", "big ticket")),
    (165, "Hakeem Olajuwon", ("the dream", "akeem olajuwon")),
    (76681, "Julius Erving", ("dr j", "doctor j")),
    (76375, "Wilt Chamberlain", ("the big dipper", "wilt the stilt")),
    (600015, "Oscar Robertson", ("the big o", "big o")),
    (787, "Charles Barkley", ("chuck", "sir charles")),
    (252, "Karl Malone", ("the mailman", "mailman")),
    (764, "David Robinson", ("the admiral",)),
    (23, "Dennis Rodman", ("the worm",)),
    (17, "Clyde Drexler", ("clyde the glide", "the glide")),
    (76804, "George Gervin", ("the iceman", "iceman")),
    (1718, "Paul Pierce", ("the truth",)),
    (1713, "Vince Carter", ("vinsanity", "half man half amazing")),
    (1503, "Tracy McGrady", ("t mac", "tmac")),
    (358, "Anfernee Hardaway", ("penny", "penny hardaway")),
    (56, "Gary Payton", ("the glove",)),
    (431, "Shawn Kemp", ("reign man", "the reign man")),
    (1717, "Dirk Nowitzki", ("dirty dirk",)),
    (1715, "Jason Williams", ("white chocolate",)),
    (202326, "DeMarcus Cousins", ("boogie",)),
    (77459, "Pete Maravich", ("pistol pete",)),
    (78497, "Jerry West", ("the logo",)),
    (1897, "Metta World Peace", ("ron artest", "metta sandiford artest")),
    (201175, "Glen Davis", ("big baby",)),
    (1905, "Andrei Kirilenko", ("ak47", "ak 47")),
    (1628991, "Jaren Jackson Jr.", ("jjj", "triple j")),
    (1629008, "Michael Porter Jr.", ("mpj",)),
    (203484, "Kentavious Caldwell-Pope", ("kcp",)),
    (203497, "Rudy Gobert", ("stifle tower", "the stifle tower")),
    (1627832, "Fred VanVleet", ("fvv",)),
    (305, "Robert Parish", ("the chief",)),
    (78318, "Isiah Thomas", ("zeke",)),
    (2207, "Joe Johnson", ("iso joe",)),
    (101150, "Lou Williams", ("sweet lou",)),
    (1628389, "Bam Adebayo", ("edrice adebayo",)),
)

TEAMS: tuple[tuple[int, str, tuple[str, ...]], ...] = (
    (1610612738, "Boston Celtics", ("celts", "the cs")),
    (1610612739, "Cleveland Cavaliers", ("cavs",)),
    (1610612740, "New Orleans Pelicans", ("pels", "nola")),
    (1610612742, "Dallas Mavericks", ("mavs",)),
    (1610612743, "Denver Nuggets", ("nugs",)),
    (1610612744, "Golden State Warriors", ("dubs", "the dubs", "gs")),
    (1610612746, "Los Angeles Clippers", ("clips", "la clippers")),
    (1610612747, "Los Angeles Lakers", ("la lakers", "lake show")),
    (1610612750, "Minnesota Timberwolves", ("wolves", "t wolves", "twolves")),
    (1610612751, "Brooklyn Nets", ("bk nets",)),
    (1610612752, "New York Knicks", ("knickerbockers", "ny knicks")),
    (1610612755, "Philadelphia 76ers", ("sixers", "philly")),
    (1610612757, "Portland Trail Blazers", ("trailblazers", "blazers", "rip city")),
    (1610612759, "San Antonio Spurs", ("sa spurs",)),
    (1610612760, "Oklahoma City Thunder", ("okc thunder",)),
    (1610612761, "Toronto Raptors", ("raps",)),
    (1610612763, "Memphis Grizzlies", ("grizz", "grizzly")),
    (1610612764, "Washington Wizards", ("wiz",)),
    (1610612749, "Milwaukee Bucks", ("bucs",)),
)

# Nickname to "player:<id>" or "team:<id>".
_KEYS = {
    search_words(nickname): f"{kind}:{entity_id}"
    for kind, entries in (("player", PLAYERS), ("team", TEAMS))
    for entity_id, _, nicknames in entries
    for nickname in nicknames
}
# Two letters start too many nicknames to be worth suggesting one.
MINIMUM_PREFIX = 3


def nickname_keys(words: str) -> tuple[list[str], list[str]]:
    """Who goes by exactly this nickname, and who has one that starts with it."""
    exact = [_KEYS[words]] if words in _KEYS else []
    started = [
        key
        for nickname, key in _KEYS.items()
        if len(words) >= MINIMUM_PREFIX and nickname.startswith(words) and key not in exact
    ]
    return exact, list(dict.fromkeys(started))
