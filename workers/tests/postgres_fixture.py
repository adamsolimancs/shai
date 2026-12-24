"""A throwaway, socket-only PostgreSQL cluster with the tracked schema."""

import atexit
import functools
import os
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import psycopg
from archive_fixture import NAMES

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "database"))
from build_baseline import render  # noqa: E402

TEAM_IDS = range(1610612737, 1610612767)


@functools.cache
def cluster():
    """Start one cluster for the whole test run and return its connection URL."""
    # A short path, because Unix socket names are limited to about 100 characters.
    directory = tempfile.mkdtemp(prefix="shai-", dir="/tmp")
    data = f"{directory}/data"

    def stop():
        subprocess.run(["pg_ctl", "-D", data, "-m", "immediate", "stop"], capture_output=True)
        shutil.rmtree(directory, ignore_errors=True)

    atexit.register(stop)
    subprocess.run(["initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-locale",
                    "-E", "UTF8", "--no-sync"], check=True, capture_output=True)
    subprocess.run(["pg_ctl", "-D", data, "-w", "-l", f"{directory}/log",
                    "-o", f"-h '' -k {directory} -c fsync=off", "start"],
                   check=True, capture_output=True)
    url = f"postgresql://postgres@/postgres?host={directory}"
    with psycopg.connect(url, autocommit=True) as connection:
        connection.execute(render())
    return url


class DatabaseTest(unittest.TestCase):
    """Starts every test with the 30 teams and nothing else."""

    @classmethod
    def setUpClass(cls):
        if not shutil.which("initdb") and not os.environ.get("CI"):
            raise unittest.SkipTest("PostgreSQL server binaries are not on PATH")
        cls.url = cluster()
        cls.connection = psycopg.connect(cls.url, autocommit=True)
        cls.addClassCleanup(cls.connection.close)
        cls.tables = [name for (name,) in cls.connection.execute(
            "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1").fetchall()]

    def setUp(self):
        self.empty()
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.directory = Path(temporary.name)

    def empty(self):
        self.connection.execute(f"TRUNCATE {', '.join(self.tables)} CASCADE")
        for team_id in TEAM_IDS:
            city, name, tricode, _ = NAMES.get(team_id, ("City", "Team", str(team_id), ""))
            self.connection.execute(
                "INSERT INTO teams (team_id, city, name, abbreviation) VALUES (%s, %s, %s, %s)",
                [team_id, city, name, tricode])

    def scalar(self, statement, *parameters):
        return self.connection.execute(statement, parameters).fetchone()[0]

    def contents(self, *, without=("ingestion_state",)):
        """Every stored row of every table, to prove that nothing or only one thing moved."""
        return {table: self.connection.execute(
            f"SELECT to_jsonb(t) FROM {table} t ORDER BY to_jsonb(t)::text").fetchall()
            for table in self.tables if table not in without}
