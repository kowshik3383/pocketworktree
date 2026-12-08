import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { setTimeout as wait } from "node:timers/promises";
import { randomUUID } from "node:crypto";

const root = mkdtempSync(join(tmpdir(), "pocketworktree-"));
const repo = join(root, "repo");
const bin = join(root, "bin");
const config = join(root, "config.json");
const data = join(root, "data");
const origin = "http://127.0.0.1:3000";
const baseURL = "http://127.0.0.1:4000/api";
const password = randomUUID();
const git = (...args) => execFileSync("git", args, { cwd: repo, encoding: "utf8" });
let host;
let output = "";
let cookie;
const heldCheckouts = new Set();

async function until(check) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await wait(200);
  }
  assert.fail(`Timed out. API output:\n${output}`);
}

const post = (path, body, session, source = origin) => fetch(baseURL + path, {
  method: "POST",
  headers: { "Content-Type": "application/json", Origin: source, ...(session ? { Cookie: session } : {}) },
  body: JSON.stringify(body),
});
const get = (path) => fetch(baseURL + path, { headers: { Cookie: cookie } });

async function startHost(resume = false) {
  host = spawn(process.execPath, ["apps/api/dist/main.js"], {
    env: {
      ...process.env, PATH: `${bin}:${process.env.PATH}`,
      POCKETWORKTREE_CONFIG: config, POCKETWORKTREE_DATA_DIR: data,
      POCKETWORKTREE_ORIGIN: origin, POCKETWORKTREE_PASSWORD: password,
      POCKETWORKTREE_RESUME_INTERRUPTED: resume ? "1" : "0",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  for (const stream of [host.stdout, host.stderr]) stream.on("data", (chunk) => { output += chunk; });
  await until(async () => {
    assert.equal(host.exitCode, null, output);
    return fetch(baseURL + "/health").then((res) => res.ok).catch(() => false);
  });
  const login = await post("/auth/login", { password });
  assert.equal(login.status, 204, output);
  cookie = login.headers.get("set-cookie").split(";")[0];
}

async function stopHost(signal = "SIGTERM") {
  if (host && host.exitCode === null && host.signalCode === null) {
    const closed = once(host, "close");
    host.kill(signal);
    await closed;
  }
}

async function submit(prompt) {
  const response = await post("/jobs", { repoId: "demo", prompt, requestId: randomUUID() }, cookie);
  assert.equal(response.status, 202, output);
  return response.json();
}

async function readJob(id) {
  const response = await get(`/jobs/${id}`);
  assert.equal(response.status, 200, output);
  return response.json();
}

function waitForStatus(id, status) {
  return until(async () => {
    const job = await readJob(id);
    return job.status === status ? job : undefined;
  });
}

async function holdJob() {
  const job = await submit("Hold fixture");
  const checkout = join(data, "jobs", job.id, "checkout");
  heldCheckouts.add(checkout);
  await until(() => existsSync(join(checkout, "stub-ready")));
  return { job, checkout };
}

try {
  mkdirSync(repo);
  mkdirSync(bin);
  git("init", "-q", "-b", "main");
  git("config", "user.name", "Smoke Test");
  git("config", "user.email", "smoke@example.invalid");
  writeFileSync(join(repo, "original.txt"), "before\n");
  writeFileSync(join(repo, "remove.txt"), "remove this\n");
  git("add", ".");
  git("commit", "-qm", "Fixture");

  writeFileSync(join(bin, "opencode"), [
    "#!/usr/bin/env node",
    "const fs = require('node:fs');",
    "if (process.argv.at(-1) === 'Task:\\nHold fixture') {",
    "  function finish(reason) { fs.writeFileSync('stub-finished', reason); process.exit(0); }",
    "  process.once('SIGTERM', () => finish('cancelled'));",
    "  fs.writeFileSync('stub-ready', 'ready');",
    "  setInterval(() => { if (fs.existsSync('stub-release')) finish('released'); }, 50);",
    "} else {",
    "fs.writeFileSync('original.txt', 'after\\n');",
    "fs.writeFileSync('new.txt', 'new file\\n');",
    "fs.unlinkSync('remove.txt');",
    "console.log(JSON.stringify({ type: 'text', text: 'Edited fixture' }));",
    "}",
    "",
  ].join("\n"), { mode: 0o700 });

  writeFileSync(config, JSON.stringify({
    model: "ollama/smoke",
    repos: [{ id: "demo", name: "Demo", path: repo, baseRef: "refs/heads/main",
      checks: [{ name: "Check", command: process.execPath, args: ["-e", "process.exit(3)"] }] }],
  }));
  await startHost();
  assert.equal((await fetch(baseURL + "/jobs")).status, 401);
  assert.equal((await post("/auth/login", { password }, undefined, "https://example.invalid")).status, 403);
  const payload = { repoId: "demo", prompt: "Edit fixture", requestId: randomUUID() };
  const submissions = await Promise.all(Array.from({ length: 4 }, () => post("/jobs", payload, cookie)));
  assert.ok(submissions.every(({ status }) => status === 202));
  const [job, ...duplicates] = await Promise.all(submissions.map((response) => response.json()));
  assert.ok(duplicates.every(({ id }) => id === job.id));
  assert.equal((await (await get("/jobs")).json()).jobs.length, 1);
  assert.equal((await post("/jobs", { ...payload, prompt: "Different task" }, cookie)).status, 409);

  const completed = await until(async () => {
    const current = await (await get(`/jobs/${job.id}`)).json();
    return ["completed", "failed"].includes(current.status) ? current : undefined;
  });
  assert.equal(completed.status, "completed", completed.error ?? output);
  assert.equal(completed.baseCommit, git("rev-parse", "HEAD").trim());
  assert.equal(completed.checks[0].code, 3);
  assert.deepEqual(completed.files, ["new.txt", "original.txt", "remove.txt"]);
  const diff = await get(`/jobs/${job.id}/diff`);
  assert.equal(diff.status, 200);
  const patch = await diff.text();
  assert.match(patch, /\+new file/);
  assert.match(patch, /\+after/);
  assert.match(patch, /-remove this/);
  assert.equal(readFileSync(join(repo, "original.txt"), "utf8"), "before\n");
  assert.equal(git("status", "--porcelain"), "");
  const logs = await (await get(`/jobs/${job.id}/logs`)).json();
  assert.ok(logs.some(({ text }) => text.includes("Edited fixture")));
  const running = await holdJob();
  const queued = await submit("Cancel before start");
  assert.equal((await post(`/jobs/${queued.id}/cancel`, {}, cookie)).status, 202);
  assert.equal((await readJob(queued.id)).status, "cancelled");
  assert.equal((await post(`/jobs/${running.job.id}/cancel`, {}, cookie)).status, 202);
  const cancelled = await waitForStatus(running.job.id, "cancelled");
  assert.equal(cancelled.cancelRequested, true);
  assert.equal(readFileSync(join(running.checkout, "stub-finished"), "utf8"), "cancelled");

  const interrupted = await holdJob();
  const following = await submit("Run after recovery");
  await stopHost("SIGKILL");
  await startHost();
  const paused = await waitForStatus(interrupted.job.id, "interrupted");
  assert.match(paused.error, /Check the old processes/);
  assert.equal((await (await get("/jobs")).json()).blocked, true);
  await wait(1000);
  assert.equal((await readJob(following.id)).status, "queued");
  assert.equal(existsSync(join(interrupted.checkout, "stub-finished")), false);

  // Verify the only child in this fixture has stopped before using the recovery flag.
  writeFileSync(join(interrupted.checkout, "stub-release"), "");
  await until(() => existsSync(join(interrupted.checkout, "stub-finished")));
  assert.equal(readFileSync(join(interrupted.checkout, "stub-finished"), "utf8"), "released");
  await stopHost();
  await startHost(true);
  assert.equal((await readJob(interrupted.job.id)).status, "failed");
  assert.equal((await (await get("/jobs")).json()).blocked, false);
  await waitForStatus(following.id, "completed");
  assert.equal((await (await post("/jobs", payload, cookie)).json()).id, job.id);
  console.log("PocketWorktree API smoke test passed (duplicate, cancellation and restart recovery).");
} finally {
  await stopHost();
  for (const checkout of heldCheckouts) {
    if (!existsSync(checkout) || existsSync(join(checkout, "stub-finished"))) continue;
    writeFileSync(join(checkout, "stub-release"), "");
    await until(() => existsSync(join(checkout, "stub-finished")));
  }
  rmSync(root, { recursive: true, force: true });
}
