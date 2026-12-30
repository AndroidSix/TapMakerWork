// Run after npm run build; all Bridge requests are mocked, so no project files are touched.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _electron, chromium } from "playwright-core";
import { BRIDGE, isUp, startProcess, stopProcessTree, waitUntilUp } from "./smoke-utils.mjs";

const url = "http://127.0.0.1:4179";
const root = "/mock/preview-smoke";
const fixture = { root, name: "Preview smoke test", makerBound: true };
const second = { ...fixture, root: `${root}-second`, name: "Second smoke project" };
let current = fixture;
let releaseSecondStatus;
const secondStatus = new Promise((resolve) => { releaseSecondStatus = resolve; });
let failRefresh = false;
const requests = [];
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const snapshot = { revision: 0, root: { id: "root", type: "Panel", name: "root", props: {}, children: [] } };
const children = [];
const calls = [];
let running = false;
let browser;
let electron;
let profile;
try {
  if (await isUp(url)) throw new Error("4179 already in use");
  startProcess(children, "npm", ["exec", "--", "vite", "preview", "apps/studio", "--host", "127.0.0.1", "--port", "4179", "--strictPort"]);
  await waitUntilUp(url, 15_000);
  let page;
  const launchElectron = async () => _electron.launch({
    executablePath: process.env.ELECTRON_PATH || (await import("electron")).default,
    args: [`--user-data-dir=${profile}`, "."],
    env: { ...process.env, TAPMAKERWORK_STUDIO_URL: "about:blank" }
  });
  if (process.env.SMOKE_ELECTRON === "1") {
    profile = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tmw-preview-electron-")));
    fs.writeFileSync(path.join(profile, "desktop-settings.json"), JSON.stringify({ telemetryEnabled: false, eulaAcceptedVersion: "2026-09-21" }));
    electron = await launchElectron();
    assert.equal(await electron.evaluate(({ app }) => app.getPath("userData")), profile);
    page = await electron.firstWindow();
  } else {
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });
    page = await browser.newPage({ viewport: { width: 1600, height: 760 } });
  }
  const setWidth = async (width) => {
    if (electron) {
      const size = await electron.evaluate(({ BrowserWindow }, requested) => {
        const window = BrowserWindow.getAllWindows()[0];
        window.setContentSize(requested, 760);
        return window.getContentSize()[0];
      }, width);
      assert.equal(size, width, "Electron 窗口必须能实际缩放到预期宽度");
    } else await page.setViewportSize({ width, height: 760 });
    await page.waitForFunction((width) => window.innerWidth === width, width);
  };
  await page.routeWebSocket("ws://127.0.0.1:43121/ws", () => {});
  await page.addInitScript((projects) => {
    localStorage.setItem("tapmakerwork.onboarding.v1", "1");
    localStorage.setItem("tapmakerwork.permissions.dismissed", "1");
    localStorage.setItem("tapmakerwork.openProjects", JSON.stringify(projects));
  }, [fixture, second]);
  await page.route(`${BRIDGE}/**`, async (route) => {
    const request = route.request();
    const pathname = new URL(request.url()).pathname;
    requests.push(pathname);
    let json = {};
    if (pathname === "/api/health") json = { makerVersion: "1.0.1", capabilities: { makerCli: true }, runtimeScene: running ? "live" : "idle", ...(running ? { runtimeSessionId: "smoke" } : {}) };
    else if (pathname === "/api/project") json = { project: current };
    else if (pathname === "/api/project/open") {
      current = second;
      running = false;
      json = { project: second };
    }
    else if (pathname === "/api/ui/snapshot") json = snapshot;
    else if (pathname === "/api/project/assets") json = { assets: [] };
    else if (pathname.startsWith("/api/maker/accounts")) json = { accounts: [] };
    else if (pathname === "/api/maker/preview/panel") json = { panel: {} };
    else if (pathname === "/api/preview/panel") json = {};
    else if (pathname === "/api/maker/preview/status") {
      const alive = running;
      if (current === second) await secondStatus;
      json = { state: alive ? "running" : "stopped", process_alive: alive };
    }
    else if (pathname === "/api/maker/preview/start" || pathname === "/api/maker/preview/refresh") {
      const action = pathname.split("/").at(-1);
      calls.push({ action, payload: request.postDataJSON() });
      await wait(500);
      if (action === "refresh" && failRefresh) json = { ok: false, error: "替身刷新失败" };
      else {
        running = true;
        json = { state: "running" };
      }
    }
    await route.fulfill({ status: 200, json, headers: { "access-control-allow-origin": "*" } });
  });
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(electron ? `${url}/?desktop=${process.platform}` : url);
  const toolbar = page.getByRole("group", { name: "本地预览", exact: true });
  const start = toolbar.getByRole("button", { name: "启动本地预览" });
  const refresh = toolbar.getByRole("button", { name: "刷新本地预览" });
  await toolbar.waitFor({ timeout: 7_000 }).catch(async (error) => {
    console.error((await page.locator("body").innerText()).slice(0, 600));
    throw error;
  });
  await page.waitForFunction(() => !document.querySelector(".runtime-launch-button")?.disabled);
  assert.equal(await refresh.isDisabled(), true);
  for (const width of [1600, 980]) {
    await setWidth(width);
    assert.equal(await toolbar.evaluate((el) => {
      const group = el.getBoundingClientRect();
      const account = el.parentElement.querySelector(".account-switcher").getBoundingClientRect();
      const consoleButton = el.parentElement.querySelector('[aria-label="打开 Runtime 控制台"]').getBoundingClientRect();
      return group.left >= account.right - 1 && group.right <= consoleButton.left + 1 && group.right <= window.innerWidth;
    }), true, "预览操作应在账号右边、控制台左边，并在窄窗内可见");
    for (const button of [start, refresh]) assert.ok(await button.isVisible());
  }
  const sampleAction = async (action, trigger, pending) => {
    const begin = requests.length;
    await trigger();
    await pending.waitFor({ timeout: 2_000 });
    const accepted = page.locator(".toast-info").filter({ hasText: action === "start" ? /^已发出启动命令，等待游戏载入$/ : /^已发出刷新命令，等待游戏重新载入$/ });
    await accepted.waitFor({ timeout: 2_000 });
    assert.equal(await page.locator(".toast-success").filter({ hasText: /Runtime 已启动|Runtime 已刷新/ }).count(), 0);
    await wait(6_000);
    const windowRequests = requests.slice(begin);
    const counts = ["/api/health", "/api/maker/preview/status", "/api/maker/preview/running", "/api/ui/snapshot", "/api/runtime/live-snapshot"]
      .map((endpoint) => `${endpoint}=${windowRequests.filter((url) => url === endpoint).length}`);
    console.log(`${action}（替身，操作完成后观察 6s）：${counts.join("；")}`);
  };
  await start.focus();
  await sampleAction("start", () => page.keyboard.press("Enter"), toolbar.getByText("启动中…"));
  await page.waitForFunction(() => document.querySelector('[aria-label="刷新本地预览"]:enabled'));
  await refresh.focus();
  await page.getByRole("tooltip").filter({ hasText: "丢失未保存的运行状态" }).waitFor({ timeout: 2_000 });
  await sampleAction("refresh", () => page.keyboard.press("Space"), toolbar.getByText("刷新中…"));
  assert.deepEqual(calls, ["start", "refresh"].map((action) => ({ action, payload: { projectRoot: root } })));
  failRefresh = true;
  await refresh.click();
  await page.getByText("替身刷新失败", { exact: true }).waitFor({ timeout: 2_000 });
  assert.equal(await page.getByText("Runtime 已刷新", { exact: true }).count(), 0);
  await Promise.all([
    page.waitForRequest((request) => new URL(request.url()).pathname === "/api/maker/preview/status"),
    page.getByRole("tab", { name: /Second smoke project/ }).click()
  ]);
  assert.equal(await refresh.isDisabled(), true, "新项目的状态还未返回时，不得继承旧项目的刷新按钮");
  releaseSecondStatus();
  await page.getByRole("button", { name: "工具", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "图片压缩", exact: true }).count(), 1);
  await page.getByRole("button", { name: "更多", exact: true }).click();
  assert.equal(await page.getByRole("button", { name: "图片压缩", exact: true }).count(), 0);
  assert.equal(await page.getByText("FPS", { exact: true }).count(), 0);
  console.log(`PASS: ${electron ? "Electron" : "Chromium"} 1600px / 980px 主工具栏、键盘启动及刷新、错误态、切换项目、工具去重；Maker Bridge 为替身。`);
  if (electron) {
    assert.equal(await page.evaluate(() => window.tapMakerWork.previewIdle.get()), true);
    assert.equal(await page.evaluate(() => window.tapMakerWork.previewIdle.set(false)), false);
    await electron.close();
    electron = await launchElectron();
    const restarted = await electron.firstWindow();
    assert.equal(await restarted.evaluate(() => window.tapMakerWork.previewIdle.get()), false);
    console.log("PASS: Electron 独立配置中的节能默认开启，关闭后重启仍关闭；未模拟系统闲置。");
  }
} finally {
  await electron?.close();
  await browser?.close();
  for (const child of children) stopProcessTree(child);
  if (profile) fs.rmSync(profile, { recursive: true, force: true });
}
