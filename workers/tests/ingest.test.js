"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { chmodSync, existsSync, mkdtempSync, readFileSync, writeFileSync } = require("node:fs");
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

test("each table the importer writes has cached responses to clear", () => {
  const source = readFileSync(join(__dirname, "../nba_archive/publish.py"), "utf8");
  const written = [...source.match(/^KEYS = \{(.*?)^\}/ms)[1].matchAll(/^    "(\w+)":/gm)].map(match => match[1]);
  assert.ok(written.length > 10);
  // Changed player lines are counted as changed box scores.
  const missing = [...written, "active_flags"].filter(table => !EVERYTHING[table]);
  assert.deepEqual(missing, ["boxscore_players"]);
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

const SECRETS = { DATABASE_URL: "postgres://user:hunter2@localhost/db", UPSTASH_REDIS_REST_TOKEN: "tok3n",
  REVALIDATE_SECRET: "s3cret" };
const CHANGED = `echo '{"ok":true,"changed":{"games":1}}'`;

// Runs ingest.js as its own process, with a shell script in place of the importer.
// Whatever happens, no credential may be printed: the run logs are public.
async function run(script, env = {}, { args = ["daily"], preload = [] } = {}) {
  const python = join(mkdtempSync(join(tmpdir(), "ingest-")), "python");
  writeFileSync(python, `#!/bin/sh\ntouch "$0.started"\n${script}\n`);
  chmodSync(python, 0o755);
  const result = await new Promise(resolve => {
    execFile(process.execPath, [...preload.flatMap(file => ["--require", file]), join(__dirname, "..", "ingest.js"), ...args], {
      env: { PATH: process.env.PATH, PYTHON_BIN: python, DATABASE_URL: SECRETS.DATABASE_URL, ...env },
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }));
  });
  for (const secret of ["hunter2", "tok3n", "s3cret"]) {
    assert.ok(!(result.stdout + result.stderr).includes(secret), `${secret} was printed`);
  }
  const last = result.stdout.trim().split("\n").at(-1);
  return { ...result, receipt: last ? JSON.parse(last) : null, started: existsSync(`${python}.started`) };
}

async function listen(t, answer) {
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    answer(request, response, body);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

// The parts of Upstash's REST API that ingest.js uses. Commands named in `broken` fail.
async function redis(t, keys = [], broken = []) {
  const store = new Map(keys.map(key => [key, "value"]));
  const commands = [];
  const execute = ([name, ...args]) => {
    commands.push([name.toLowerCase(), ...args]);
    switch (name.toLowerCase()) {
      case "set":
        if (store.has(args[0])) return null;
        store.set(args[0], args[1]);
        return "OK";
      case "scan": {
        const pattern = args[args.findIndex(arg => /^match$/i.test(arg)) + 1];
        const encode = text => Buffer.from(text).toString("base64");
        return [encode("0"), [...store.keys()].filter(key => key.startsWith(pattern.slice(0, -1))).map(encode)];
      }
      case "del": return args.filter(key => store.delete(key)).length;
      case "eval": return store.get(args[2]) === args[3] && /'del'/.test(args[0]) ? Number(store.delete(args[2])) : 0;
      default: throw new Error(`Unexpected command ${name}`);
    }
  };
  const url = await listen(t, (request, response, body) => {
    assert.equal(request.headers.authorization, "Bearer tok3n");
    const sent = JSON.parse(body);
    const many = Array.isArray(sent[0]);
    const results = (many ? sent : [sent]).map(command => broken.includes(command[0].toLowerCase())
      ? { error: "ERR max daily request limit exceeded" } : { result: execute(command) });
    response.writeHead(!many && results[0].error ? 400 : 200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(many ? results : results[0]));
  });
  return { store, commands, env: { UPSTASH_REDIS_REST_URL: url, UPSTASH_REDIS_REST_TOKEN: SECRETS.UPSTASH_REDIS_REST_TOKEN } };
}

async function website(t, status = 200) {
  const calls = [];
  const url = await listen(t, (request, response) => {
    calls.push([request.method, request.url, request.headers.authorization]);
    response.writeHead(status).end();
  });
  return { calls, env: { REVALIDATE_URL: `${url}/api/revalidate`, REVALIDATE_SECRET: SECRETS.REVALIDATE_SECRET } };
}

test("the import's receipt and exit code pass through", async () => {
  const good = await run(`echo progress; echo '{"ok":true,"changed":{}}'`);
  assert.deepEqual([good.code, good.receipt], [0, { ok: true, changed: {} }]);
  assert.equal((await run(`echo '{"ok":false,"changed":{}}'; exit 1`)).code, 1);
  // Killed after its last line, so there is no exit code to pass on.
  assert.equal((await run(`${CHANGED}; kill -9 $$`)).code, 1);
});

test("a crash without a receipt fails", async () => {
  const crashed = await run("echo Traceback >&2; exit 1");
  assert.deepEqual([crashed.code, crashed.receipt], [1, null]);
  assert.match(crashed.stderr, /Traceback\n.*code 1 and no receipt/);
  const absent = await run("", { PYTHON_BIN: "/no/such/python" });
  assert.equal(absent.code, 1);
  assert.match(absent.stderr, /ENOENT/);
});

test("nothing starts without a usable database URL", async () => {
  for (const [url, message] of [["", "is required"], ["postgres//user:hunter2@localhost/db", "is not a valid URL"],
    ["postgres://user:hunter2@localhost:port/db", "is not a valid URL"]]) {
    const refused = await run(CHANGED, { DATABASE_URL: url });
    assert.deepEqual([refused.code, refused.started, refused.stdout], [1, false, ""]);
    assert.equal(refused.stderr, `DATABASE_URL ${message}\n`);
  }
});

test("a shared database cannot be written without the lease store", async () => {
  const refused = await run(CHANGED, { DATABASE_URL: "postgres://user:hunter2@db.example.com/db" });
  assert.deepEqual([refused.code, refused.started], [1, false]);
  assert.match(refused.stderr, /Redis credentials are required/);
});

test("a change clears the cached responses it made old and nothing else", async t => {
  const kept = ["nba:serve:rl:visitor", "nba:serve:scoreboard:a:lock", "nba:serve:standings:b", "other:scoreboard"];
  const store = await redis(t, ["nba:serve:scoreboard:a", "nba:serve:player_gamelog:c:stale", ...kept]);
  const { code, receipt } = await run(CHANGED, store.env);
  assert.deepEqual([code, receipt.ok, receipt.cache_keys_removed], [0, true, 2]);
  assert.deepEqual([...store.store.keys()].sort(), kept.sort()); // The lease is gone too.
});

test("a run that failed part-way still clears what it changed", async t => {
  const store = await redis(t, ["nba:serve:scoreboard:a"]);
  const { code, receipt } = await run(`echo '{"ok":false,"changed":{"games":1}}'; exit 1`, store.env);
  assert.deepEqual([code, receipt.ok, receipt.cache_keys_removed, store.store.size], [1, false, 1, 0]);
});

test("a run without changes looks for nothing to clear", async t => {
  const store = await redis(t, ["nba:serve:scoreboard:a"]);
  const { code, receipt } = await run(`echo '{"ok":true,"changed":{"games":0}}'`, store.env);
  assert.deepEqual([code, receipt.cache_keys_removed, store.store.size], [0, 0, 1]);
  assert.deepEqual(store.commands.map(([name]) => name), ["set", "eval"]);
});

test("a cache that cannot be cleared fails the run and keeps its receipt", async t => {
  // The next run finds no changes and would never clear it.
  const store = await redis(t, ["nba:serve:scoreboard:a"], ["scan"]);
  const site = await website(t);
  const { code, receipt } = await run(`echo '{"ok":true,"changed":{"games":7},"errors":["first"]}'`,
    { ...store.env, ...site.env });
  assert.deepEqual([code, receipt.ok, receipt.changed.games, receipt.errors.length], [1, false, 7, 2]);
  assert.match(receipt.errors[1], /Run "node ingest\.js clear-cache"\. .*max daily request limit/);
  assert.equal(site.calls.length, 1);
  assert.deepEqual([...store.store.keys()], ["nba:serve:scoreboard:a"]); // The lease was released.
});

test("a lease that cannot be released does not fail a good run", async t => {
  const store = await redis(t, [], ["eval"]);
  const { code, receipt, stderr } = await run(CHANGED, store.env);
  assert.deepEqual([code, receipt.ok], [0, true]);
  assert.match(stderr, /Lease not released: .*max daily request limit/);
});

test("nothing starts while another writer is running or the lease store fails", async t => {
  const busy = await redis(t, ["nba:ingest:cron:localhost/db:public"]);
  const skipped = await run(CHANGED, busy.env);
  assert.deepEqual([skipped.code, skipped.started, skipped.receipt.skipped], [0, false, "another writer is running"]);
  assert.equal(busy.store.size, 1);
  const broken = await run(CHANGED, (await redis(t, [], ["set"])).env);
  assert.deepEqual([broken.code, broken.started, broken.stdout], [1, false, ""]);
});

test("losing the lease stops the import at once", async () => {
  const directory = mkdtempSync(join(tmpdir(), "ingest-"));
  const [preload, pid] = [join(directory, "preload.js"), join(directory, "pid")];
  writeFileSync(preload, `require(${JSON.stringify(require.resolve("../cron-lease"))}).acquireCronLease =
    async (cache, key, { onLost }) => {
      const wait = setInterval(() => {
        if (!require("node:fs").existsSync(${JSON.stringify(pid)})) return;
        clearInterval(wait);
        onLost(new Error("Lost with tok3n"));
      }, 20);
      return { release: async () => {} };
    };`);
  const lost = await run(`echo $$ > "${pid}.new"; mv "${pid}.new" "${pid}"; exec sleep 60`,
    { UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1", UPSTASH_REDIS_REST_TOKEN: "tok3n" }, { preload: [preload] });
  assert.deepEqual([lost.code, lost.stdout, lost.stderr], [1, "", "Lost with ***\n"]);
  const running = () => { try { return process.kill(Number(readFileSync(pid, "utf8")), 0); } catch { return false; } };
  for (let tries = 0; running() && tries < 100; tries += 1) await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(running(), false);
});

test("the website is refreshed after a change, when it is set up", async t => {
  const site = await website(t);
  const { code, receipt } = await run(CHANGED, site.env);
  assert.deepEqual([code, receipt.warnings], [0, undefined]);
  assert.deepEqual(site.calls, [["POST", "/api/revalidate", "Bearer s3cret"]]);
  await run(`echo '{"ok":true,"changed":{"games":0}}'`, site.env);
  for (const name of ["REVALIDATE_URL", "REVALIDATE_SECRET"]) {
    assert.equal((await run(CHANGED, { ...site.env, [name]: "" })).code, 0);
  }
  assert.equal(site.calls.length, 1);
});

test("a website that cannot be refreshed is only a warning", async t => {
  const site = await website(t, 503);
  const secret = { REVALIDATE_SECRET: "s3cret" };
  for (const [env, message] of [[site.env, /returned 503/],
    [{ ...secret, REVALIDATE_URL: "http://127.0.0.1:1" }, /failed: fetch failed|failed: bad port/],
    [{ ...secret, REVALIDATE_URL: "nonsense" }, /failed: Failed to parse URL/],
    [{ ...site.env, REVALIDATE_SECRET: "s3cret\nx" }, /failed: .*invalid header value/]]) {
    const { code, receipt } = await run(`echo '{"ok":true,"changed":{"games":1},"warnings":["first"]}'`, env);
    assert.deepEqual([code, receipt.ok, receipt.warnings[0]], [0, true, "first"]);
    assert.match(receipt.warnings[1], message);
  }
});

test("clear-cache drops every response without a database, and fails loudly", async t => {
  const args = { args: ["clear-cache"] };
  const store = await redis(t, ["p:standings:a", "p:player_bio:b", "p:rl:visitor", "team_stats:2026-27"]);
  const cleared = await run("", { ...store.env, DATABASE_URL: "", CACHE_KEY_PREFIX: "p:" }, args);
  assert.deepEqual([cleared.code, cleared.started, cleared.receipt], [0, false, { cache_keys_removed: 3 }]);
  assert.deepEqual([...store.store.keys()], ["p:rl:visitor"]);
  const broken = await run("", (await redis(t, [], ["scan"])).env, args);
  assert.deepEqual([broken.code, broken.stdout], [1, ""]);
  assert.match((await run("", {}, args)).stderr, /Redis credentials are required/);
});

test("a malformed Redis token is refused without printing it", async () => {
  const refused = await run(CHANGED, { UPSTASH_REDIS_REST_URL: "http://127.0.0.1:1",
    UPSTASH_REDIS_REST_TOKEN: "tok3n\nx" });
  assert.deepEqual([refused.code, refused.started], [1, false]);
  assert.match(refused.stderr, /invalid header value/);
});
