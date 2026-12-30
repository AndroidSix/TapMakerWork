import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listAccountHomes } from "./maker-accounts.js";
import { detectUiBackend } from "./ui-backend.js";

export interface SearchHit {
  path: string;
  line: number;
  preview: string;
}

export interface GitStatus {
  branch: string;
  upstream?: string | undefined;
  ahead: number;
  behind: number;
  dirty: boolean;
  changes: GitChange[];
  commits: GitCommitSummary[];
}

export interface GitChange {
  path: string;
  status: string;
  indexStatus: string;
  workTreeStatus: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  conflicted: boolean;
}

export interface GitCommitSummary {
  hash: string;
  shortHash: string;
  subject: string;
  author: string;
  relativeDate: string;
  refs: string[];
}

export interface GitActionResult {
  ok: boolean;
  action: "pull" | "commit" | "commit-push";
  output?: string | undefined;
  error?: string | undefined;
  conflictPlan?: string | undefined;
  status: GitStatus;
}

export interface AssetEntry {
  name: string;
  path: string;
  bytes: number;
  extension: string;
  kind: "image" | "audio" | "video" | "model" | "font" | "other";
  referencedBy: string[];
  status: "referenced" | "unreferenced" | "external";
}

const SKIP_DIRS = new Set([".git", "node_modules", "dist", ".emmylua", ".tmp", ".tapmakerwork", ".maker"]);

export function searchProject(projectRoot: string, query: string, limit = 50): SearchHit[] {
  const needle = query.trim();
  if (!needle) return [];
  const hits: SearchHit[] = [];
  const pending = [projectRoot];
  while (pending.length && hits.length < limit) {
    const directory = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (hits.length >= limit) break;
      if (entry.name.startsWith(".") && entry.name !== ".project") continue;
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) pending.push(path.join(directory, entry.name));
        continue;
      }
      if (!entry.isFile()) continue;
      if (!/\.(lua|json|md|ts|js|txt|yaml|yml)$/i.test(entry.name)) continue;
      const filename = path.join(directory, entry.name);
      let stat: fs.Stats;
      try {
        stat = fs.statSync(filename);
      } catch {
        continue;
      }
      if (stat.size > 1_500_000) continue;
      let content: string;
      try {
        content = fs.readFileSync(filename, "utf8");
      } catch {
        continue;
      }
      const lines = content.split(/\r?\n/);
      for (let index = 0; index < lines.length; index += 1) {
        const line = lines[index] ?? "";
        if (!line.includes(needle)) continue;
        hits.push({
          path: path.relative(projectRoot, filename).split(path.sep).join("/"),
          line: index + 1,
          preview: line.trim().slice(0, 200)
        });
        if (hits.length >= limit) break;
      }
    }
  }
  return hits;
}

function assetKind(extension: string): AssetEntry["kind"] {
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".bmp"].includes(extension)) return "image";
  if ([".mp3", ".wav", ".ogg", ".m4a", ".aac", ".flac"].includes(extension)) return "audio";
  if ([".mp4", ".webm", ".mov", ".m4v"].includes(extension)) return "video";
  if ([".glb", ".gltf", ".fbx", ".obj", ".mtl"].includes(extension)) return "model";
  if ([".ttf", ".otf", ".woff", ".woff2"].includes(extension)) return "font";
  return "other";
}

function collectReferenceDocuments(projectRoot: string): Array<{ path: string; text: string }> {
  const documents: Array<{ path: string; text: string }> = [];
  const pending = [projectRoot];
  while (pending.length && documents.length < 1_000) {
    const directory = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (entry.name.startsWith(".") && entry.name !== ".project") continue;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name) && !["assets", "images", "image", "textures", "resources"].includes(entry.name)) pending.push(filename);
        continue;
      }
      if (!entry.isFile() || !/\.(lua|json|md|ts|tsx|js|jsx|yaml|yml)$/i.test(entry.name)) continue;
      try {
        const stat = fs.statSync(filename);
        if (stat.size > 1_500_000) continue;
        documents.push({
          path: path.relative(projectRoot, filename).split(path.sep).join("/"),
          text: fs.readFileSync(filename, "utf8")
        });
      } catch {
        // Ignore unreadable source documents.
      }
    }
  }
  return documents;
}

export function listProjectAssets(projectRoot: string, limit = 500): AssetEntry[] {
  const roots = ["assets", "images", "image", "textures", "resources"].map((name) => path.join(projectRoot, name)).filter((candidate) => fs.existsSync(candidate));
  if (!roots.length && fs.existsSync(path.join(projectRoot, "assets"))) roots.push(path.join(projectRoot, "assets"));
  const candidates: Array<Omit<AssetEntry, "referencedBy" | "status">> = [];
  const pending = [...roots];
  while (pending.length && candidates.length < limit) {
    const directory = pending.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (candidates.length >= limit) break;
      const filename = path.join(directory, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) pending.push(filename);
        continue;
      }
      const extension = path.extname(entry.name).toLowerCase();
      if (assetKind(extension) === "other") continue;
      try {
        const stat = fs.statSync(filename);
        candidates.push({
          name: entry.name,
          path: path.relative(projectRoot, filename).split(path.sep).join("/"),
          bytes: stat.size,
          extension,
          kind: assetKind(extension)
        });
      } catch {
        // ignore unreadable assets
      }
    }
  }
  const documents = collectReferenceDocuments(projectRoot);
  const assets: AssetEntry[] = candidates.map((asset) => {
    const withoutAssets = asset.path.replace(/^(assets|images|image|textures|resources)\//i, "");
    const referenceKeys = [asset.path, withoutAssets, asset.name].filter((value, index, list) => value.length > 2 && list.indexOf(value) === index);
    const referencedBy = documents
      .filter((document) => referenceKeys.some((key) => document.text.includes(key)))
      .map((document) => document.path)
      .slice(0, 8);
    const isExternal = /^(assets|images|image|textures|resources)\/_external\//i.test(asset.path);
    return {
      ...asset,
      referencedBy,
      status: isExternal ? "external" as const : referencedBy.length ? "referenced" as const : "unreferenced" as const
    };
  });
  assets.sort((a, b) => a.path.localeCompare(b.path));
  return assets;
}

function run(command: string, args: string[], cwd: string, timeoutMs = 8_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd, shell: false, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGTERM"), timeoutMs);
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (value: string) => { stdout += value; });
    child.stderr.on("data", (value: string) => { stderr += value; });
    child.once("error", reject);
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(stderr.trim() || stdout.trim() || `exit_${code}`));
        return;
      }
      resolve(stdout);
    });
  });
}

function decodeGitStatusPath(rawPath: string): string {
  const trimmed = rawPath.trim();
  if (!(trimmed.startsWith('"') && trimmed.endsWith('"'))) return trimmed;
  try {
    return JSON.parse(trimmed) as string;
  } catch {
    return trimmed.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, "\\");
  }
}

export async function readGitStatus(projectRoot: string): Promise<GitStatus> {
  const [branchOut, statusOut, logOut] = await Promise.all([
    run("git", ["rev-parse", "--abbrev-ref", "HEAD"], projectRoot),
    run("git", ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-b"], projectRoot),
    run("git", ["log", "--max-count=30", "--pretty=format:%H%x1f%h%x1f%s%x1f%an%x1f%ar%x1f%D"], projectRoot).catch(() => "")
  ]);
  const lines = statusOut.split(/\r?\n/).filter(Boolean);
  const header = lines[0] || "";
  const branch = branchOut.trim() || header.replace(/^## /, "").split("...")[0] || "unknown";
  const upstreamMatch = header.match(/\.\.\.(\S+)/);
  const aheadMatch = header.match(/ahead (\d+)/);
  const behindMatch = header.match(/behind (\d+)/);
  const changes = lines.slice(1).map((line) => {
    const rawStatus = line.slice(0, 2).padEnd(2, " ");
    const indexStatus = rawStatus[0] || " ";
    const workTreeStatus = rawStatus[1] || " ";
    const rawPath = decodeGitStatusPath(line.slice(3));
    const filePath = rawPath.includes(" -> ") ? rawPath.split(" -> ").at(-1)!.trim() : rawPath;
    const untracked = rawStatus === "??";
    return {
      status: rawStatus.trim() || "?",
      path: filePath,
      indexStatus,
      workTreeStatus,
      staged: !untracked && indexStatus !== " ",
      unstaged: untracked || workTreeStatus !== " ",
      untracked,
      conflicted: /^(AA|AU|DD|DU|UA|UD|UU)$/.test(rawStatus)
    };
  }).filter((item) => item.path);
  const commits = logOut.split(/\r?\n/).filter(Boolean).map((line) => {
    const [hash = "", shortHash = "", subject = "", author = "", relativeDate = "", refs = ""] = line.split("\x1f");
    return {
      hash,
      shortHash,
      subject,
      author,
      relativeDate,
      refs: refs.split(",").map((item) => item.trim()).filter(Boolean)
    };
  });
  return {
    branch,
    upstream: upstreamMatch?.[1],
    ahead: Number(aheadMatch?.[1] || 0),
    behind: Number(behindMatch?.[1] || 0),
    dirty: changes.length > 0,
    changes: changes.slice(0, 200),
    commits
  };
}

function safeGitPath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").trim();
  if (!normalized || path.posix.isAbsolute(normalized) || normalized.split("/").includes("..")) throw new Error("invalid_git_path");
  return normalized;
}

export interface GitFileDiff {
  path: string;
  scope: "worktree" | "staged";
  status: string;
  original: string;
  modified: string;
  binary: boolean;
  added: boolean;
  deleted: boolean;
  additions: number;
  deletions: number;
}

function looksBinary(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0) return true;
    if (code < 32 && code !== 9 && code !== 10 && code !== 13) return true;
  }
  return false;
}

function countDiffLines(original: string, modified: string): { additions: number; deletions: number } {
  const beforeLines = original.split(/\r?\n/);
  const afterLines = modified.split(/\r?\n/);
  const beforeCounts = new Map<string, number>();
  for (const line of beforeLines) beforeCounts.set(line, (beforeCounts.get(line) || 0) + 1);
  const afterCounts = new Map<string, number>();
  for (const line of afterLines) afterCounts.set(line, (afterCounts.get(line) || 0) + 1);
  let additions = 0;
  let deletions = 0;
  for (const [line, count] of afterCounts) {
    const seen = beforeCounts.get(line) || 0;
    if (count > seen) additions += count - seen;
  }
  for (const [line, count] of beforeCounts) {
    const seen = afterCounts.get(line) || 0;
    if (count > seen) deletions += count - seen;
  }
  return { additions, deletions };
}

async function readGitBlob(projectRoot: string, revision: string, filePath: string): Promise<string> {
  try {
    const objectName = revision === ":" ? `:${filePath}` : `${revision}:${filePath}`;
    return await run("git", ["show", objectName], projectRoot, 15_000);
  } catch {
    return "";
  }
}

export async function readGitDiff(projectRoot: string, filePath: string, scope: "worktree" | "staged" = "worktree"): Promise<GitFileDiff> {
  const target = safeGitPath(filePath);
  const status = await readGitStatus(projectRoot);
  const change = status.changes.find((item) => item.path === target);
  if (!change) throw new Error("git_change_not_found");

  const original = change.untracked
    ? ""
    : await readGitBlob(projectRoot, scope === "staged" ? "HEAD" : ":", target);
  let modified = "";
  if (scope === "staged") {
    modified = await readGitBlob(projectRoot, ":", target);
  } else {
    try {
      modified = fs.readFileSync(path.join(projectRoot, target), "utf8");
    } catch {
      modified = "";
    }
  }

  const binary = looksBinary(original) || looksBinary(modified);
  const { additions, deletions } = countDiffLines(original, modified);
  return {
    path: target,
    scope,
    status: change.status,
    original: binary ? "" : original,
    modified: binary ? "" : modified,
    binary,
    added: change.untracked || (!original && Boolean(modified)),
    deleted: Boolean(original) && !modified && (scope === "staged" ? change.indexStatus === "D" : change.workTreeStatus === "D"),
    additions,
    deletions
  };
}


export type GitMutateAction = "stage" | "unstage" | "discard" | "stage-all" | "unstage-all" | "discard-all";

export async function mutateGitProject(projectRoot: string, action: GitMutateAction, filePath?: string): Promise<{ ok: true; output: string; status: GitStatus }> {
  let output = "";
  if (action === "stage-all") output = await run("git", ["add", "-A"], projectRoot, 30_000);
  else if (action === "unstage-all") output = await run("git", ["restore", "--staged", "."], projectRoot, 30_000);
  else if (action === "discard-all") {
    const before = await readGitStatus(projectRoot);
    if (before.changes.some((item) => item.staged)) {
      output += await run("git", ["restore", "--staged", "."], projectRoot, 30_000);
    }
    const unstaged = await readGitStatus(projectRoot);
    if (unstaged.changes.some((item) => !item.untracked)) {
      output += await run("git", ["restore", "--worktree", "."], projectRoot, 30_000);
    }
    for (const change of unstaged.changes.filter((item) => item.untracked)) {
      output += await run("git", ["clean", "-f", "--", change.path], projectRoot, 30_000);
    }
  } else {
    const target = safeGitPath(filePath || "");
    const current = await readGitStatus(projectRoot);
    const change = current.changes.find((item) => item.path === target);
    if (!change) throw new Error("git_change_not_found");
    if (action === "stage") output = await run("git", ["add", "--", target], projectRoot, 30_000);
    else if (action === "unstage") output = await run("git", ["restore", "--staged", "--", target], projectRoot, 30_000);
    else if (change.untracked) output = await run("git", ["clean", "-f", "--", target], projectRoot, 30_000);
    else output = await run("git", ["restore", "--worktree", "--", target], projectRoot, 30_000);
  }
  return { ok: true, output: output.trim(), status: await readGitStatus(projectRoot) };
}

function gitConflictPlan(status: GitStatus, error: string): string {
  const conflicted = status.changes.filter((item) => /^(AA|AU|DD|DU|UA|UD|UU)$/.test(item.status));
  const changed = conflicted.length ? conflicted : status.changes;
  const files = changed.length ? changed.map((item) => `- [${item.status}] ${item.path}`).join("\n") : "- 未识别出具体文件，请先读取完整 Git 状态";
  return [
    "请帮我解决当前 Maker 项目的 Git 同步问题。不要丢弃任何本地修改，也不要使用 git reset --hard 或强制推送。",
    `当前分支：${status.branch}`,
    `远端差异：ahead ${status.ahead} / behind ${status.behind}`,
    `Git 错误：${error}`,
    "涉及文件：",
    files,
    "请先检查每个冲突文件的两侧意图，给出合并方案；经我确认后再修改文件、标记冲突并继续提交。"
  ].join("\n");
}

export async function pullGitProject(projectRoot: string): Promise<GitActionResult> {
  try {
    const before = await readGitStatus(projectRoot);
    if (before.dirty) {
      const error = "工作区存在未提交修改；为避免覆盖本地内容，本次没有拉取。";
      return { ok: false, action: "pull", error, conflictPlan: gitConflictPlan(before, error), status: before };
    }
    const output = await run("git", ["pull", "--ff-only"], projectRoot, 120_000);
    return { ok: true, action: "pull", output: output.trim(), status: await readGitStatus(projectRoot) };
  } catch (pullError) {
    const error = pullError instanceof Error ? pullError.message : String(pullError);
    const status = await readGitStatus(projectRoot);
    return { ok: false, action: "pull", error, conflictPlan: gitConflictPlan(status, error), status };
  }
}

export async function commitGitProject(projectRoot: string, message: string, push = false): Promise<GitActionResult> {
  const cleanMessage = message.trim();
  if (!cleanMessage) throw new Error("commit_message_required");
  const action = push ? "commit-push" as const : "commit" as const;
  try {
    const before = await readGitStatus(projectRoot);
    let output = "";
    if (before.dirty) {
      if (!before.changes.some((item) => item.staged)) await run("git", ["add", "-A"], projectRoot, 30_000);
      output += await run("git", ["commit", "-m", cleanMessage], projectRoot, 120_000);
    }
    if (push) {
      const current = await readGitStatus(projectRoot);
      output += current.upstream
        ? await run("git", ["push"], projectRoot, 180_000)
        : await run("git", ["push", "-u", "--", "origin", current.branch], projectRoot, 180_000);
    }
    return { ok: true, action, output: output.trim() || "工作区没有需要提交的修改。", status: await readGitStatus(projectRoot) };
  } catch (commitError) {
    const error = commitError instanceof Error ? commitError.message : String(commitError);
    const status = await readGitStatus(projectRoot);
    return { ok: false, action, error, conflictPlan: gitConflictPlan(status, error), status };
  }
}

const NO_PREVIEW_LOGS = "暂无 Runtime 日志。请先启动预览，或确认 Maker supervisor 日志路径。";

function previewDirLogCandidates(previewDir: string): string[] {
  const candidates = [path.join(previewDir, "supervisor.log")];
  try {
    const sessionDir = path.join(previewDir, "sessions");
    for (const id of fs.readdirSync(sessionDir).sort().reverse().slice(0, 3)) {
      candidates.push(path.join(sessionDir, id, "0", "prepare.log"), path.join(sessionDir, id, "runtime.log"), path.join(sessionDir, id, "0", "runtime.log"));
    }
  } catch {
    // no session logs yet
  }
  return candidates;
}

function readLogTail(filename: string, maxLines: number): string[] {
  if (maxLines <= 0) return [];
  const fd = fs.openSync(filename, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) return [];
    const chunks: Buffer[] = [];
    let end = stat.size;
    let lines = 0;
    let hasText = false;
    let nextByte = -1;
    // Read backwards and stop at a complete line boundary, so UTF-8 can be decoded once.
    while (end > 0 && lines < maxLines) {
      const start = Math.max(0, end - 64 * 1024);
      const buffer = Buffer.allocUnsafe(end - start);
      const size = fs.readSync(fd, buffer, 0, buffer.length, start);
      let offset = 0;
      for (let i = size - 1; i >= 0; i--) {
        if (buffer[i] === 10) {
          if (hasText && ++lines === maxLines) { offset = i + 1; break; }
          hasText = false;
        } else if (buffer[i] !== 13 || nextByte !== 10) {
          hasText = true;
        }
        nextByte = buffer[i]!;
      }
      chunks.push(buffer.subarray(offset, size));
      end = start;
    }
    return Buffer.concat(chunks.reverse()).toString("utf8").split(/\r?\n/).filter(Boolean).slice(-maxLines);
  } finally {
    fs.closeSync(fd);
  }
}

function readFirstLog(candidates: string[], maxLines: number): { lines: string[]; source?: string } {
  for (const candidate of candidates) {
    try {
      const lines = readLogTail(candidate, maxLines);
      if (lines.length) return { lines, source: candidate };
    } catch {
      // try next candidate
    }
  }
  return { lines: [NO_PREVIEW_LOGS] };
}

export function readPreviewDirLogs(previewDir: string, supervisorLogPath?: string, maxLines = 200): { lines: string[]; source?: string } {
  return readFirstLog([...(supervisorLogPath ? [supervisorLogPath] : []), ...previewDirLogCandidates(previewDir)], maxLines);
}

export function readMakerPreviewLogs(supervisorLogPath?: string, maxLines = 200): { lines: string[]; source?: string } {
  const candidates: string[] = supervisorLogPath ? [supervisorLogPath] : [];
  const previewRoots = [
    path.join(os.homedir(), ".taptap-maker", "preview"),
    ...listAccountHomes().map((home) => path.join(home, "preview"))
  ];
  for (const previewRoot of new Set(previewRoots)) {
    try {
      const recentSessions = fs.readdirSync(previewRoot, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => path.join(previewRoot, entry.name))
        .sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)
        .slice(0, 5);
      for (const previewDir of recentSessions) candidates.push(...previewDirLogCandidates(previewDir));
    } catch {
      // ignore preview scan errors
    }
  }
  return readFirstLog(candidates, maxLines);
}

export function projectHasRuntimeAdapter(projectRoot: string): {
  installed: boolean;
  paths: string[];
  backend?: "yoga" | "nanovg";
} {
  const candidates = [
    "scripts/tapmakerwork/TapMakerWorkNanoVGBridge.lua",
    "scripts/tapmakerwork/TapMakerWorkBridge.lua",
    "scripts/TapMakerWorkBridge.lua",
    "scripts/ui/TapMakerWorkBridge.lua",
    "scripts/core/TapMakerWorkBridge.lua",
    "runtime/lua/TapMakerWorkBridge.lua",
    "runtime/lua/TapMakerWorkNanoVGBridge.lua"
  ];
  const paths = candidates.filter((relative) => fs.existsSync(path.join(projectRoot, relative)));
  const hasNano = paths.some((item) => item.includes("NanoVG"));
  const hasYoga = paths.some((item) => !item.includes("NanoVG"));
  let backend: "yoga" | "nanovg" | undefined;
  if (hasNano && hasYoga) {
    // Defer to project markers when both adapter files exist (e.g. after a backend switch).
    backend = detectUiBackend(projectRoot);
  } else if (hasNano) backend = "nanovg";
  else if (hasYoga) backend = "yoga";
  return { installed: paths.length > 0, paths, ...(backend ? { backend } : {}) };
}
