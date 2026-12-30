// Run after npm run build. Uses a disposable project and a separate Bridge port.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "playwright-core";
import { BRIDGE, createFixtureProject, isUp, startProcess, stopProcessTree, waitUntilUp } from "./smoke-utils.mjs";

const studio = "http://127.0.0.1:4178";
const bridge = "http://127.0.0.1:43132";
const children = [];
const root = fs.realpathSync(createFixtureProject());
const home = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-layout-home-"));
const accountName = "测试账号 · VeryLongAccountNameWithoutSpaces".repeat(5);
const failures = [];
let browser;
try {
  assert.ok(!await isUp(studio) && !await isUp(`${bridge}/api/health`), "test ports already in use");
  const runtime = path.join(home, ".taptap-maker", "mcp-runtime", "1.0.1", "dist");
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(runtime, "maker.js"), 'console.log(JSON.stringify({ ok: true, apps: [] }));');
  fs.mkdirSync(path.join(home, ".tapmakerwork"));
  fs.writeFileSync(path.join(home, ".tapmakerwork", "maker-runtime.json"), '{"mode":"stable","autoUpdate":false}');
  startProcess(children, process.execPath, ["--import", "tsx", "packages/bridge/src/index.ts"], {
    env: { HOME: home, USERPROFILE: home, TAPMAKERWORK_BRIDGE_PORT: "43132" }
  });
  startProcess(children, "npm", ["exec", "--", "vite", "preview", "apps/studio", "--host", "127.0.0.1", "--port", "4178", "--strictPort"]);
  await Promise.all([waitUntilUp(`${bridge}/api/health`, 15_000), waitUntilUp(studio, 15_000)]);
  await fetch(`${bridge}/api/project/open`, { method: "POST", body: JSON.stringify({ path: root }) });
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: "chrome" }) });
  const systemColor = process.env.UI_LAYOUT_COLOR_SCHEME === "dark" ? "dark" : "light";
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, colorScheme: systemColor });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("tapmakerwork.onboarding.v1", "1");
    localStorage.setItem("tapmakerwork.permissions.dismissed", "1");
    const unsubscribe = () => () => {};
    window.tapMakerWork = {
      platform: "darwin",
      previewIdle: { get: async () => true },
      permissions: {
        get: async () => ({ platform: "darwin", packaged: true, stableIdentity: false, screen: "denied", accessibility: "denied", ready: false }),
        onChanged: unsubscribe
      },
      updates: {
        get: async () => ({ phase: "up-to-date", currentVersion: "0.1.13", availableVersion: "0.1.12", packaged: true }),
        onState: unsubscribe, onPrompt: unsubscribe
      }
    };
  });
  await page.routeWebSocket("ws://127.0.0.1:43121/ws", (route) => route.connectToServer({ url: `${bridge.replace("http:", "ws:")}/ws` }));
  await page.route("**/*", async (route) => {
    const url = route.request().url();
    if (url.startsWith(studio)) return route.continue();
    if (!url.startsWith(`${BRIDGE}/`)) return route.abort();
    const request = route.request();
    const endpoint = url.slice(BRIDGE.length);
    const headers = { "access-control-allow-origin": "*" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers: { ...headers, "access-control-allow-methods": "GET, POST, PATCH, PUT, DELETE, OPTIONS", "access-control-allow-headers": "content-type" } });
    if (endpoint === "/api/community") return route.fulfill({ json: {}, headers });
    if (endpoint.startsWith("/api/maker/accounts?") || endpoint === "/api/maker/accounts") {
      return route.fulfill({ headers, json: { globalAccountId: "device", accounts: [
        { id: "device", label: "默认账号", global: true, builtin: true },
        { id: "long", label: accountName, cliLoggedIn: true }
      ], project: { mode: "auto", resolved: { accountId: "long", label: accountName, source: "auto" } } } });
    }
    const response = await fetch(bridge + (endpoint === "/api/tools/new-game-radar" ? `${endpoint}?mode=offline` : endpoint), { method: request.method(), ...(request.postDataBuffer() ? { body: request.postDataBuffer() } : {}) });
    return route.fulfill({ status: response.status, headers, contentType: response.headers.get("content-type") ?? "application/octet-stream", body: Buffer.from(await response.arrayBuffer()) });
  });

  async function inspect(name, selector, parentSelector) {
    const target = page.locator(selector).first();
    await target.waitFor();
    const issue = await target.evaluate((el, parent) => {
      const box = el.getBoundingClientRect();
      const bounds = parent ? el.closest(parent)?.getBoundingClientRect() : { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
      if (!bounds) return "missing layout container";
      const scrollArea = el.closest(".settings-grid");
      const outside = box.left < bounds.left - 1 || box.right > bounds.right + 1 || (!scrollArea && (box.top < bounds.top - 1 || box.bottom > bounds.bottom + 1));
      return outside || el.scrollWidth - el.clientWidth > 2 ? `bounds ${box.width.toFixed(0)}×${box.height.toFixed(0)} at ${box.left.toFixed(0)},${box.top.toFixed(0)}, horizontal overflow ${el.scrollWidth - el.clientWidth}px` : null;
    }, parentSelector ?? null);
    if (issue) failures.push(`${name}: ${issue}`);
    else console.log(`PASS ${name}`);
    if (process.env.UI_LAYOUT_SCREENSHOTS) await page.screenshot({ path: path.join(process.env.UI_LAYOUT_SCREENSHOTS, `${name}.png`) });
  }

  await page.goto(studio);
  const tab = (name) => page.locator(".document-tabs").getByRole("button", { name });
  await page.locator(".workspace").waitFor();
  const brandMark = await page.locator(".titlebar .brand-mark").evaluate((el) => {
    const { backgroundImage, color } = getComputedStyle(el);
    return { backgroundImage, color };
  });
  assert.match(brandMark.backgroundImage, /rgb\(75, 156, 255\).*rgb\(124, 108, 255\)/, "保留原版蓝紫色品牌图标");
  assert.equal(brandMark.color, "rgb(255, 255, 255)");
  await tab("交付工作台").click();
  for (const [width, height] of [[1600, 1000], [1200, 800], [980, 720]]) {
    await page.setViewportSize({ width, height });
    await inspect(`workspace-${width}`, ".workspace");
    await inspect(`delivery-${width}`, ".project-cockpit");
    await page.locator(".commandbar").getByRole("button", { name: "Web 预览", exact: true }).click();
    await inspect(`web-preview-${width}`, ".preview-side", ".center-body");
    await page.locator(".commandbar").getByRole("button", { name: "Web 预览", exact: true }).click();
  }
  const expectSolidBackgrounds = async (selectors) => {
    const decorated = await page.locator(selectors).evaluateAll((elements) => elements.filter((el) => {
      const style = getComputedStyle(el);
      return style.backgroundImage !== "none" || style.backdropFilter !== "none";
    }).map((el) => el.className));
    assert.deepEqual(decorated, [], "工作区背景应为纯色，不含图案或毛玻璃");
  };
  await tab(/结构草图/).click();
  await inspect("visual-editor", ".center-main");
  await expectSolidBackgrounds(".app-shell, .titlebar, .commandbar, .left-pane, .right-pane, .canvas-area, .device-stage");
  await tab("运行时场景").click();
  await inspect("runtime", ".runtime-mirror");
  await expectSolidBackgrounds(".runtime-editor-shell");
  await page.getByRole("button", { name: "项目文件", exact: true }).click();
  await page.locator(".file-row", { hasText: "scripts" }).first().click();
  await page.locator(".file-row", { hasText: "main.lua" }).first().click();
  await inspect("code", ".monaco-editor");
  const otherColor = systemColor === "light" ? "dark" : "light";
  const expectEditorColor = (color) => page.locator(color === "dark" ? ".monaco-editor.vs-dark" : ".monaco-editor.vs").waitFor();
  await expectEditorColor(systemColor);
  await page.emulateMedia({ colorScheme: otherColor });
  await expectEditorColor(otherColor);
  await page.emulateMedia({ colorScheme: systemColor });
  await expectEditorColor(systemColor);
  for (const label of ["UI 界面列表", "控件树", "图片资源", "Git 版本管理"]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await inspect(`left-${label}`, ".left-pane");
  }
  for (const label of ["使用说明", "搜索", "设置"]) {
    await page.locator(".titlebar").getByRole("button", { name: label, exact: true }).click();
    await inspect(`title-${label}`, ".overlay-panel");
    if (label === "设置") {
      const permissionButton = page.getByRole("button", { name: "打开设置", exact: true });
      await permissionButton.first().scrollIntoViewIfNeeded();
      await inspect("settings-permission-button", ".desktop-permission-rows button", ".settings-grid");
      for (const button of await permissionButton.all()) {
        assert.equal(await button.evaluate((el) => {
          const range = document.createRange();
          range.selectNodeContents(el);
          return range.getClientRects().length;
        }), 1, "授权按钮文字必须在一行内");
      }
      assert.equal(await page.locator(".settings-grid").getByText(/可更新 0\.1\.12/).count(), 0);
      const nav = page.getByRole("navigation", { name: "设置分类" });
      await nav.getByRole("button", { name: "Maker 账号" }).click();
      await inspect("settings-account-card", ".maker-accounts-card", ".settings-grid");
      await inspect("settings-account-list", ".maker-account-list", ".maker-accounts-card");
      await nav.getByRole("button", { name: "Maker 版本" }).click();
      await inspect("settings-maker-versions", ".maker-version-settings", ".settings-grid");
      await nav.getByRole("button", { name: "系统" }).click();
      const choices = page.getByRole("group", { name: "外观" });
      const choose = (name) => choices.getByRole("radio", { name, exact: true }).check();
      const expectedBackground = async (color) => {
        const bg = color === "dark" ? "rgb(25, 25, 27)" : "rgb(240, 240, 242)";
        await page.waitForFunction((value) => getComputedStyle(document.documentElement).backgroundColor === value, bg);
      };
      await choose(otherColor === "dark" ? "深色" : "浅色");
      await expectedBackground(otherColor);
      await expectEditorColor(otherColor);
      await page.reload();
      await expectedBackground(otherColor);
      await page.locator(".titlebar").getByRole("button", { name: "设置", exact: true }).click();
      assert.ok(await choices.getByRole("radio", { name: otherColor === "dark" ? "深色" : "浅色", exact: true }).isChecked());
      await choose("跟随系统");
      await expectedBackground(systemColor);
      console.log("PASS appearance system, override, and reload");
    }
    await page.locator(".titlebar").getByRole("button", { name: label, exact: true }).click();
  }
  for (const label of ["图片压缩", "资源体检", "Runtime 管理", "一键反馈包", "新游雷达", "开发技巧", "新手引导"]) {
    await page.getByRole("button", { name: "工具", exact: true }).click();
    await page.locator(".toolkit-menu").getByRole("button", { name: label === "新游雷达" ? /^新游雷达/ : label, exact: label !== "新游雷达" }).click();
    await inspect(`tool-${label}`, label === "新手引导" ? ".newbie-dialog" : `.overlay-panel[aria-label="${label}"]`);
    await page.locator(label === "新手引导" ? ".newbie-dialog" : `.overlay-panel[aria-label="${label}"]`).getByRole("button", { name: label === "新手引导" ? "关闭新手引导" : "关闭", exact: true }).click();
    if (label === "新手引导") await page.keyboard.press("Escape");
  }
  await page.evaluate((name) => {
    localStorage.setItem("tapmakerwork.workspaceLayout", '{"left":420,"right":480,"previewDock":520,"terminal":120}');
    localStorage.setItem("tapmakerwork.openProjects", JSON.stringify(Array.from({ length: 7 }, (_, i) => ({ root:`/unused-${i}`, name }))));
  }, accountName);
  await page.reload();
  await inspect("workspace-max-sidebars", ".workspace");
  await inspect("titlebar-many-projects", ".titlebar");
  await page.locator(".commandbar").getByRole("button", { name: "Web 预览", exact: true }).click();
  await inspect("web-preview-max-dock", ".preview-side", ".center-body");
  await page.locator(".commandbar").getByRole("button", { name: "更多", exact: true }).click();
  await inspect("more-menu", ".tools-menu:not(.toolkit-menu)");
  assert.deepEqual(errors, [], "uncaught browser errors");
  assert.deepEqual(failures, [], "visible interface overflows");
} finally {
  await browser?.close();
  for (const child of children) stopProcessTree(child);
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 5 });
}
