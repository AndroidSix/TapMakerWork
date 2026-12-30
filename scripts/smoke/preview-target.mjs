// Real Bridge and two temporary Maker projects. The fake CLI records command targets without opening a game.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createFixtureProject, isUp, startProcess, stopProcessTree, waitUntilUp } from "./smoke-utils.mjs";

const base = "http://127.0.0.1:43131";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-preview-target-"));
const projects = Array.from({ length: 2 }, () => fs.realpathSync(createFixtureProject()));
const [old, active] = projects;
const calls = path.join(home, "calls.jsonl");
const children = [];
const post = (url, data) => fetch(`${base}${url}`, {
  method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(data)
});
try {
  if (await isUp(`${base}/api/health`)) throw new Error("43131 already in use");
  const dist = path.join(home, ".taptap-maker", "mcp-runtime", "1.0.1", "dist");
  fs.mkdirSync(dist, { recursive: true });
  fs.mkdirSync(path.join(home, ".tapmakerwork"));
  fs.writeFileSync(path.join(home, ".tapmakerwork", "maker-runtime.json"), '{"mode":"device","autoUpdate":false}');
  fs.writeFileSync(path.join(dist, "maker.js"), `
    const args = process.argv.slice(2);
    if (args[0] === "preview") require("node:fs").appendFileSync(${JSON.stringify(calls)}, JSON.stringify([args[1], process.cwd()]) + "\\n");
    console.log(JSON.stringify({ ok: true }));
  `);
  startProcess(children, process.execPath, ["--import", "tsx", "packages/bridge/src/index.ts"], {
    env: { HOME: home, USERPROFILE: home, TAPMAKERWORK_BRIDGE_PORT: "43131", TAPMAKERWORK_PROJECT: old }
  });
  await waitUntilUp(`${base}/api/health`, 15_000);
  assert.ok((await post("/api/project/open", { path: active })).ok);
  const refresh = (projectRoot) => post("/api/maker/preview/refresh", { projectRoot });
  assert.equal((await refresh(path.join(home, "missing"))).status, 400, "An invalid explicit target must not fall back to the active project");
  const stale = await refresh(old);
  assert.equal(stale.status, 409, "An inactive project must not be refreshed by a stale request");
  assert.deepEqual(await stale.json(), { error: "project_changed" });
  assert.equal((await post("/api/maker/preview/start", { projectRoot: old })).status, 409);
  assert.ok((await refresh(active)).ok);
  assert.ok((await post("/api/maker/preview/stop", { projectRoot: old })).ok, "Runtime Manager may still stop a named background session");
  assert.deepEqual(fs.readFileSync(calls, "utf8").trim().split("\n").map(JSON.parse), [["refresh", active], ["stop", old]]);
  console.log("PASS: 拒绝无效或已切换的刷新目标；正确项目可刷新，Runtime 管理器仍可停止指定的后台项目。");
} finally {
  for (const child of children) {
    const exited = child.exitCode === null && child.signalCode === null ? once(child, "exit") : undefined;
    stopProcessTree(child);
    await exited;
  }
  for (const directory of [...projects, home]) fs.rmSync(directory, { recursive: true, force: true });
}
