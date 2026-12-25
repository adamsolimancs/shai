"use strict";

// Runs the real script of the scheduled workflow, with a stand-in for the importer.
const test = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { chmodSync, existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { join } = require("node:path");

const ROOT = join(__dirname, "../..");
const read = path => readFileSync(join(ROOT, path), "utf8");
const workflow = name => read(`.github/workflows/${name}`);

// The lines of `key: |` or `key:` further in than the key itself, without their indentation.
function block(text, key) {
  const [, indent, rest] = text.match(new RegExp(`^( *)${key}:.*\n([^]*)`, "m"));
  const lines = rest.split("\n");
  const end = lines.findIndex(line => line.trim() && line.search(/\S/) <= indent.length);
  const own = lines.slice(0, end === -1 ? undefined : end);
  const margin = Math.min(...own.filter(line => line.trim()).map(line => line.search(/\S/)));
  return own.map(line => line.slice(margin)).join("\n");
}

const DAILY = workflow("nba-data.yml");
const IMPORT = DAILY.slice(DAILY.indexOf("- name: Import and verify"));

test("the daily workflow is scheduled, and the importer GitHub is blocked from is not", () => {
  const times = [...block(DAILY, "schedule").matchAll(/cron: "(\d+) (\d+) \* \* \*"/g)];
  assert.ok(times.length >= 2, "One late run must not cost a day");
  assert.doesNotMatch(DAILY, /cancel-in-progress: true/);
  assert.doesNotMatch(workflow("ingest.yml"), /^\s*schedule:|cron:/m);
});

test("the daily workflow installs from files that exist", () => {
  const install = DAILY.slice(DAILY.indexOf("- name: Install dependencies"), DAILY.indexOf("- name: Import and verify"));
  assert.match(install, /working-directory: workers\n[^]*npm ci\n\s+python -m pip install -r requirements\.txt/);
  for (const [, path] of DAILY.matchAll(/cache-dependency-path: (\S+)/g)) assert.ok(existsSync(join(ROOT, path)), path);
});

test("the daily workflow sets exactly what the import reads", () => {
  const set = [...block(IMPORT, "env").matchAll(/^([A-Z_]+):/gm)].map(match => match[1]).sort();
  const sources = ["ingest.js", "cache.js", "cron-lease.js", "import_archive.py"].map(name => read(`workers/${name}`)).join("\n");
  const names = new Set([...sources.matchAll(/process\.env\.([A-Z_]+)|environ\.get\("([A-Z_]+)"/g)].map(match => match[1] ?? match[2]));
  for (const [, list] of sources.matchAll(/const \{ ([A-Z_, ]+) \} = process\.env/g)) list.split(", ").forEach(name => names.add(name));
  names.delete("PYTHON_BIN"); // Only for a virtual environment at home.
  assert.deepEqual(set, [...names].sort());
});

test("the daily import never asks the NBA, which refuses GitHub's servers", () => {
  // Every file the workflow's one command can load.
  const files = new Set();
  const follow = path => {
    if (files.has(path)) return;
    files.add(path);
    for (const [, name] of read(path).matchAll(/require\("\.\/([\w-]+)"\)/g)) follow(`workers/${name}.js`);
    for (const [, name] of read(path).matchAll(/join\(__dirname, "([\w-]+\.py)"\)/g)) follow(`workers/${name}`);
  };
  follow("workers/ingest.js");
  assert.ok(files.has("workers/import_archive.py") && files.has("workers/cron-lease.js"));
  for (const name of readdirSync(join(ROOT, "workers/nba_archive"))) {
    if (name.endsWith(".py")) files.add(`workers/nba_archive/${name}`);
  }
  files.add("workers/requirements.txt");
  const hosts = new Set();
  for (const path of files) {
    assert.doesNotMatch(read(path), /nba\.com|nba_api|enrich_nba/, path);
    for (const [, host] of read(path).matchAll(/https?:\/\/([\w.-]+)/g)) hosts.add(host);
  }
  assert.deepEqual([...hosts].sort(), ["github.com", "site.api.espn.com"]);
});

function importStep(script) {
  const directory = mkdtempSync(join(tmpdir(), "workflow-"));
  const python = join(directory, "python");
  writeFileSync(python, `#!/bin/sh\necho "$@" > "${directory}/arguments"\n${script}\n`);
  chmodSync(python, 0o755);
  const summary = join(directory, "summary");
  writeFileSync(join(directory, "step.sh"), block(IMPORT, "run"));
  // GitHub runs a step as `bash -e` from the top of the repository.
  const result = spawnSync("bash", ["-e", join(directory, "step.sh")], {
    cwd: ROOT, encoding: "utf8",
    env: { PATH: process.env.PATH, PYTHON_BIN: python, DATABASE_URL: "postgres://u@localhost/db",
      RUNNER_TEMP: directory, GITHUB_STEP_SUMMARY: summary },
  });
  return { code: result.status, output: result.stdout + result.stderr,
    summary: existsSync(summary) ? readFileSync(summary, "utf8") : "",
    started: existsSync(join(directory, "arguments")) && readFileSync(join(directory, "arguments"), "utf8").trim() };
}

test("the workflow's command runs the importer's daily mode and shows its receipt", () => {
  const { code, output, summary, started } = importStep(`echo '{"ok":true,"changed":{},"warnings":["coaches is late"]}'`);
  assert.equal(code, 0, output);
  assert.equal(started, `-I ${join(ROOT, "workers/import_archive.py")} daily`);
  assert.match(read("workers/import_archive.py"), /add_parser\("daily"/);
  assert.match(output, /^::warning::coaches is late$/m);
  assert.match(summary, /^```json\n\{\n {2}"ok": true/);
});

test("a failed import fails the workflow, with or without a receipt", () => {
  const failed = importStep(`echo '{"ok":false,"changed":{},"errors":["standings cannot be read"]}'; exit 1`);
  assert.equal(failed.code, 1);
  assert.match(failed.output, /^::error::standings cannot be read$/m);
  assert.match(failed.summary, /"ok": false/);
  const crashed = importStep("exit 1");
  assert.deepEqual([crashed.code, crashed.summary], [1, ""]);
});
