#!/usr/bin/env node
"use strict";

// Runs import_archive.py while holding the shared writer lease, then drops the cached API
// responses and website pages its changes made out of date.
//   node ingest.js daily
//   node ingest.js backfill 1997 2027
//   node ingest.js clear-cache          every cached API response, after a migration or by hand

const { spawn } = require("node:child_process");
const { join } = require("node:path");
const { acquireCronLease } = require("./cron-lease");
const { cache } = require("./cache");

// Cached responses that depend on each table. Keys are built in backend/app/serving_cache.py.
// The API works out totals, leaders and team stats from box scores where it has to.
const CACHED = {
  games: ["scoreboard", "supported_seasons", "player_gamelog", "team_stats"],
  boxscores: ["scoreboard", "boxscore", "player_gamelog", "player_stats", "player_career",
    "league_leaders", "team_stats"],
  league_standings: ["standings", "team_history"],
  player_season_stats: ["player_stats", "player_career", "player_info", "league_leaders", "players"],
  team_season_history: ["team_history"],
  team_advanced_stats: ["team_stats"],
  league_leader_rows: ["league_leaders"],
  team_details: ["team_details"],
  players: ["players", "player_bio", "player_info"],
  active_flags: ["players", "player_bio", "player_info"],
  player_info: ["player_info", "player_bio", "player_stats", "player_career"],
  player_awards: ["player_awards"],
  teams: ["teams", "team_details", "standings", "scoreboard"], // Only a migration changes this.
  api_snapshots: ["team_stats"],
};
const EVERYTHING = Object.fromEntries(Object.keys(CACHED).map(table => [table, 1]));

function stalePatterns(changed, prefix) {
  const patterns = new Set();
  for (const [table, count] of Object.entries(changed)) {
    if (!count) continue;
    for (const name of CACHED[table] ?? []) patterns.add(`${prefix}:${name}*`);
    if (table === "api_snapshots") patterns.add("team_stats:*");
  }
  return [...patterns].sort();
}

// Scans by name, so rate limits and other keys in the same store are left alone.
async function invalidate(redis, changed, prefix) {
  let removed = 0;
  for (const pattern of stalePatterns(changed, prefix)) {
    let cursor = "0";
    do {
      const [next, matches] = await redis.scan(cursor, { match: pattern, count: 1000 });
      cursor = String(next);
      const keys = matches.filter(key => !key.endsWith(":lock"));
      if (keys.length) removed += await redis.del(...keys);
    } while (cursor !== "0");
  }
  return removed;
}

// Tells the website to reload its own copies. They expire by themselves too, so a failure
// here only delays new numbers. The route is described in frontend/README.md.
async function refreshWebsite(url, secret) {
  try {
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(15_000),
    });
    return response.ok ? null : `Website refresh returned ${response.status}`;
  } catch (error) {
    return `Website refresh failed: ${error.message}`;
  }
}

function runImport(args) {
  const child = spawn(process.env.PYTHON_BIN || "python3",
    ["-I", join(__dirname, "import_archive.py"), ...args],
    { stdio: ["ignore", "pipe", "inherit"] });
  const finished = new Promise((resolve, reject) => {
    let output = "";
    child.stdout.setEncoding("utf8").on("data", chunk => { output += chunk; });
    child.on("error", reject);
    child.on("close", code => {
      const last = output.trim().split("\n").at(-1);
      try { resolve({ code, receipt: JSON.parse(last) }); }
      catch { reject(new Error(`Import ended with code ${code} and no receipt`)); }
    });
  });
  return { child, finished };
}

async function main() {
  const args = process.argv.slice(2);
  const prefix = (process.env.CACHE_KEY_PREFIX || "nba:serve").replace(/:+$/, "");
  if (args[0] === "clear-cache") {
    if (!cache) throw new Error("Redis credentials are required");
    console.log(JSON.stringify({ cache_keys_removed: await invalidate(cache, EVERYTHING, prefix) }));
    return;
  }
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required");
  const target = new URL(process.env.DATABASE_URL);
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(target.hostname);
  if (!cache && !local) throw new Error("Redis credentials are required to write to a shared database");

  let child;
  const lease = cache && await acquireCronLease(cache,
    `nba:ingest:cron:${target.hostname}${target.pathname}:public`, {
      onLost(error) {
        console.error(error);
        child?.kill("SIGKILL");
        process.exit(1);
      },
    });
  if (cache && !lease) {
    console.log(JSON.stringify({ event: "archive_import", ok: true, skipped: "another writer is running" }));
    return;
  }
  try {
    const run = runImport(args);
    child = run.child;
    const { code, receipt } = await run.finished;
    if (cache) receipt.cache_keys_removed = await invalidate(cache, receipt.changed, prefix);
    const { REVALIDATE_URL, REVALIDATE_SECRET } = process.env;
    if (REVALIDATE_URL && REVALIDATE_SECRET && Object.values(receipt.changed).some(Boolean)) {
      const problem = await refreshWebsite(REVALIDATE_URL, REVALIDATE_SECRET);
      if (problem) receipt.warnings = [...receipt.warnings ?? [], problem];
    }
    console.log(JSON.stringify(receipt));
    process.exitCode = code;
  } finally {
    if (lease) await lease.release();
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
module.exports = { EVERYTHING, stalePatterns, invalidate, main };
