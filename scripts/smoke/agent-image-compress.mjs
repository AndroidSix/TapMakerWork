// Real Bridge + isolated project + loopback only. Run with node scripts/smoke/agent-image-compress.mjs.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Jimp } from "jimp";
import { chromium } from "playwright-core";
import { BRIDGE, createFixtureProject, isUp, startProcess, stopProcessTree, waitUntilUp } from "./smoke-utils.mjs";

const base = "http://127.0.0.1:43129";
const url = "http://127.0.0.1:4179";
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-agent-smoke-home-"));
const projectRoot = fs.realpathSync(createFixtureProject());
const target = path.join(projectRoot, "assets", "smoke.png");
const outside = path.join(home, "outside.png");
const internalOutside = path.join(projectRoot, "scripts", "outside.png");
const children = [];
let browser;
const post = (api, body) => fetch(`${base}${api}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
try {
  if (await isUp(`${base}/api/health`)) throw new Error("43129 already in use");
  const bytes = await new Jimp({ width: 64, height: 64, color: 0x305090ff }).getBuffer("image/png", { deflateLevel: 0 });
  for (const filename of [target, outside, internalOutside]) fs.writeFileSync(filename, bytes);
  fs.symlinkSync(outside, path.join(projectRoot, "assets", "outside.png"));
  fs.symlinkSync(internalOutside, path.join(projectRoot, "assets", "outside-assets.png"));
  startProcess(children, process.execPath, ["--import", "tsx", "packages/bridge/src/index.ts"], {
    env: { HOME: home, USERPROFILE: home, TAPMAKERWORK_BRIDGE_PORT: "43129", TAPMAKERWORK_PROJECT: projectRoot }
  });
  await waitUntilUp(`${base}/api/health`, 15_000);
  const status = await (await fetch(`${base}/api/agent/status`)).json();
  assert.equal(status.project.root, projectRoot);
  for (const action of ["image_compress_run", "image_compress_status"]) {
    assert.ok(status.actions.includes(action));
    assert.match(fs.readFileSync(path.join(projectRoot, ".tapmakerwork", "ai", "STATUS.md"), "utf8"), new RegExp(action));
  }
  const settings = await post("/api/tools/image-compress", { action: "save-settings", tinyEnabled: true, tinyKeys: ["not-a-real-key"], useWebFallback: false });
  assert.equal((await settings.json()).settings.tinyEnabled, true);
  const command = (body) => post("/api/agent/command", { projectRoot, ...body });
  for (const [index, candidate] of ["scripts/outside.png", "../outside.png", outside, "assets/outside.png", "assets/outside-assets.png"].entries()) {
    assert.equal((await command({ id: `rejected-${index}`, action: "image_compress_run", path: candidate })).ok, false, candidate);
  }
  assert.equal((await command({ id: "missing-job", action: "image_compress_status" })).ok, false);
  const start = await command({ id: "image-start", action: "image_compress_run", path: "assets/smoke.png" });
  assert.ok(start.ok);
  const { jobId } = (await start.json()).result;
  let progress;
  for (let i = 0; i < 20; i++) {
    const check = await command({ id: `image-status-${i}`, action: "image_compress_status", jobId });
    assert.ok(check.ok);
    progress = (await check.json()).result;
    if (progress.state !== "running") break;
    await new Promise((next) => setTimeout(next, 100));
  }
  assert.equal(progress?.state, "done");
  assert.equal(progress.compressed, 1);
  assert.equal(progress.failed, 0);
  const job = (await (await fetch(`${base}/api/tools/image-compress/job`)).json()).job;
  assert.equal(job.tinyEnabled, false);
  assert.match(job.engine, /本地压缩/);
  assert.ok(fs.statSync(target).size < bytes.length);
  assert.deepEqual(fs.readFileSync(outside), bytes);
  assert.deepEqual(fs.readFileSync(internalOutside), bytes);

  if (await isUp(url)) throw new Error("4179 already in use");
  startProcess(children, "npm", ["exec", "--", "vite", "preview", "apps/studio", "--host", "127.0.0.1", "--port", "4179", "--strictPort"]);
  await waitUntilUp(url, 15_000);
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });
  const page = await browser.newPage({ viewport: { width: 1280, height: 850 } });
  await page.addInitScript(() => localStorage.setItem("tapmakerwork.onboarding.v1", "1"));
  await page.routeWebSocket("ws://127.0.0.1:43121/ws", () => {});
  // Route the compiled UI to the real test Bridge, never to the installed app's default port.
  await page.route(`${BRIDGE}/**`, async (route) => {
    const req = route.request();
    const response = await fetch(req.url().replace(BRIDGE, base), {
      method: req.method(),
      ...(req.postData() ? { body: req.postData(), headers: { "content-type": "application/json" } } : {})
    });
    const payload = new URL(req.url()).pathname === "/api/health"
      ? Buffer.from(JSON.stringify({ ...await response.json(), makerVersion: "1.0.1" })) // 仅绕过临时环境中的安装引导；压缩接口全部走真实 Bridge
      : Buffer.from(await response.arrayBuffer());
    await route.fulfill({ status: response.status, contentType: response.headers.get("content-type"), body: payload, headers: { "access-control-allow-origin": "*" } });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "工具", exact: true }).click({ timeout: 7_000 });
  await page.getByRole("button", { name: "图片压缩", exact: true }).click({ timeout: 7_000 });
  await page.getByRole("button", { name: /smoke\.png/ }).click({ timeout: 7_000 });
  await page.getByRole("button", { name: "还原原图", exact: true }).click({ timeout: 7_000 });
  await page.getByText("已还原原图，并记入缓存", { exact: false }).waitFor({ timeout: 7_000 });
  assert.deepEqual(fs.readFileSync(target), bytes);
  console.log(`PASS: 项目状态文件和 HTTP 发现、拒绝越界、TinyPNG 开启时仍用本地引擎、源码 IDE 按钮还原后 ${bytes.length} 字节完全一致。`);
} finally {
  await browser?.close();
  for (const child of children) {
    const exited = child.exitCode === null && child.signalCode === null ? once(child, "exit") : undefined;
    stopProcessTree(child);
    await exited;
  }
  for (const dir of [projectRoot, home]) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
}
