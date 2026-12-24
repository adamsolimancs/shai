"""A disposable PostgreSQL cluster built from the tracked schema, for real SQL tests."""

from __future__ import annotations

import glob
import os
import shutil
import subprocess
import sys
import tempfile
from collections.abc import Iterator
from pathlib import Path

import pytest

DATABASE_DIR = Path(__file__).resolve().parents[2] / "database"


def _postgres_bin() -> Path | None:
    found = shutil.which("initdb")
    if found:
        return Path(found).parent
    installed = sorted(glob.glob("/usr/lib/postgresql/*/bin/initdb"))
    return Path(installed[-1]).parent if installed else None


@pytest.fixture(scope="session")
def postgres_url() -> Iterator[str]:
    """Socket-only cluster; never touches a configured database."""
    binaries = _postgres_bin()
    if binaries is None:
        message = "PostgreSQL server binaries are required for the read-route tests"
        if os.environ.get("CI"):
            pytest.fail(message)
        pytest.skip(message)
    env = {key: value for key, value in os.environ.items() if not key.startswith("PG")}

    def run(*command: str, **kwargs: str) -> None:
        result = subprocess.run(
            [str(binaries / command[0]), *command[1:]],
            env=env,
            text=True,
            capture_output=True,
            **kwargs,
        )
        if result.returncode:
            raise RuntimeError(f"{command[0]} failed: {result.stderr}")

    baseline = subprocess.run(
        [sys.executable, str(DATABASE_DIR / "build_baseline.py")],
        text=True,
        capture_output=True,
        check=True,
    ).stdout
    # Unix socket paths have a short length limit, so avoid the default macOS temp folder.
    with tempfile.TemporaryDirectory(prefix="shai-api-", dir="/tmp") as folder:
        data = f"{folder}/data"
        run("initdb", "-D", data, "-A", "trust", "-U", "postgres", "--no-locale", "-E", "UTF8")
        options = f"-h '' -k {folder} -c fsync=off"
        run("pg_ctl", "-D", data, "-l", f"{folder}/log", "-o", options, "-w", "start")
        try:
            psql = ["psql", "-X", "-q", "-v", "ON_ERROR_STOP=1", "-h", folder, "-U", "postgres"]
            run(*psql, input=baseline)
            seed = (Path(__file__).parent / "read_routes_seed.sql").read_text()
            run(*psql, input=seed)
            yield f"postgresql://postgres@/postgres?host={folder}"
        finally:
            run("pg_ctl", "-D", data, "-m", "immediate", "-w", "stop")
