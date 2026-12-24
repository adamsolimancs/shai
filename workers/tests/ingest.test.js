"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile, spawnSync } = require("node:child_process");
const { chmodSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
const { createServer } = require("node:http");
const { tmpdir } = require("node:os");
const { join } = require("node:path");
const { EVERYTHING, stalePatterns, invalidate } = require("../ingest");

test("only responses that depend on changed tables go stale", () => {
  assert.deepEqual(stalePatterns({ games: 0, league_standings: 30, api_snapshots: 1 }, "nba:serve"),
    ["nba:serve:standings*", "nba:serve:team_history*", "nba:serve:team_stats*", "team_stats:*"]);
  assert.deepEqual(stalePatterns({ player_awards: 9 }, "p"), ["p:player_awards*"]);
  assert.ok(stalePatterns({ games: 1 }, "p").includes("p:supported_seasons*"));
  assert.deepEqual(stalePatterns({ games: 0 }, "p"), []);
});

test("clearing everything covers each response the API caches and spares rate limits", () => {
  const source = readFileSync(join(__dirname, "../../backend/app/serving_cache.py"), "utf8");
  const names = [...source.matchAll(/cache_key\(\s*settings,\s*"(\w+)"/g)].map(match => match[1]);
  const patterns = stalePatterns(EVERYTHING, "p").map(pattern => pattern.slice(0, -1));
  assert.ok(names.length > 10);
  // Shot charts never come from this import.
  const missed = names.filter(name => !patterns.some(pattern => `p:${name}`.startsWith(pattern)));
  assert.deepEqual([...new Set(missed)], ["player_shots"]);
  assert.ok(!patterns.some(pattern => "p:rl:visitor:x".startsWith(pattern)));
});

test("every page of matches is removed except locks", async () => {
  const pages = { 0: ["7", ["p:standings:a", "p:standings:a:lock"]], 7: ["0", ["p:standings:b:stale"]] };
  const removed = [];
  const redis = {
    async scan(cursor, options) {
      return options.match === "p:standings*" ? pages[cursor] : ["0", []];
    },
    async del(...keys) { removed.push(...keys); return keys.length; },
  };
  assert.equal(await invalidate(redis, { league_standings: 1 }, "p"), 2);
  assert.deepEqual(removed, ["p:standings:a", "p:standings:b:stale"]);
});

function command(script, env) {
  const python = join(mkdtempSync(join(tmpdir(), "ingest-")), "python");
  writeFileSync(python, `#!/bin/sh\n${script}\n`);
  chmodSync(python, 0o755);
  return [process.execPath, [join(__dirname, "..", "ingest.js"), "daily"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH, PYTHON_BIN: python, DATABASE_URL: "postgres://u@localhost/db", ...env },
  }];
}

const run = (script, env = {}) => spawnSync(...command(script, env));
// The test's own server cannot answer while spawnSync blocks.
const runAsync = (script, env = {}) => new Promise(resolve => {
  execFile(...command(script, env), (error, stdout) => resolve({ code: error?.code ?? 0, stdout }));
});

test("the import's receipt and exit code pass through", () => {
  const good = run(`echo '{"ok":true,"changed":{}}'`);
  assert.equal(good.status, 0, good.stderr);
  assert.deepEqual(JSON.parse(good.stdout), { ok: true, changed: {} });
  assert.equal(run(`echo '{"ok":false,"changed":{}}'; exit 1`).status, 1);
});

test("the website is refreshed after a change and a failure is only a warning", async t => {
  const calls = [];
  const server = createServer((request, response) => {
    calls.push([request.method, request.headers.authorization]);
    response.writeHead(calls.length === 1 ? 200 : 503).end();
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const env = { REVALIDATE_URL: `http://127.0.0.1:${server.address().port}/api/revalidate`,
    REVALIDATE_SECRET: "secret" };
  const changed = `echo '{"ok":true,"changed":{"games":1}}'`;

  assert.equal(JSON.parse((await runAsync(changed, env)).stdout).warnings, undefined);
  const failed = await runAsync(changed, env);
  assert.equal(failed.code, 0);
  assert.deepEqual(JSON.parse(failed.stdout).warnings, ["Website refresh returned 503"]);
  await runAsync(`echo '{"ok":true,"changed":{"games":0}}'`, env);
  assert.deepEqual(calls, Array(2).fill(["POST", "Bearer secret"]));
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
