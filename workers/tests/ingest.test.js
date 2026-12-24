"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { chmodSync, mkdtempSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { stalePatterns, invalidate } = require("../ingest");

test("only responses that depend on changed tables go stale", () => {
  assert.deepEqual(stalePatterns({ games: 0, league_standings: 30, api_snapshots: 1 }, "nba:serve"),
    ["nba:serve:standings:*", "team_stats:*"]);
  assert.deepEqual(stalePatterns({ boxscores: 9 }, "p"), ["p:boxscore:*", "p:player_gamelog:*"]);
  assert.deepEqual(stalePatterns({ games: 0 }, "p"), []);
});

test("every page of matches is removed except locks", async () => {
  const pages = { 0: ["7", ["p:standings:a", "p:standings:a:lock"]], 7: ["0", ["p:standings:b:stale"]] };
  const removed = [];
  const redis = {
    async scan(cursor, options) {
      assert.equal(options.match, "p:standings:*");
      return pages[cursor];
    },
    async del(...keys) { removed.push(...keys); return keys.length; },
  };
  assert.equal(await invalidate(redis, { league_standings: 1 }, "p"), 2);
  assert.deepEqual(removed, ["p:standings:a", "p:standings:b:stale"]);
});

function run(script, env = {}) {
  const python = join(mkdtempSync(join(tmpdir(), "ingest-")), "python");
  writeFileSync(python, `#!/bin/sh\n${script}\n`);
  chmodSync(python, 0o755);
  return spawnSync(process.execPath, [join(__dirname, "..", "ingest.js"), "daily"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PYTHON_BIN: python, DATABASE_URL: "postgres://u@localhost/db", ...env },
  });
}

test("the import's receipt and exit code pass through", () => {
  const good = run(`echo '{"ok":true,"changed":{}}'`);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), { ok: true, changed: {} });
  assert.equal(run(`echo '{"ok":false,"changed":{}}'; exit 1`).status, 1);
});

test("a crash without a receipt fails", () => {
  const crashed = run("echo Traceback >&2; exit 1");
  assert.equal(crashed.status, 1);
  assert.match(crashed.stderr, /no receipt/);
});

test("a shared database cannot be written without the lease store", () => {
  const refused = run("exit 0", { DATABASE_URL: "postgres://u@db.example.com/db" });
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Redis credentials are required/);
});
