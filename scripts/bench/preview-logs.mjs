// Run with: node --import tsx scripts/bench/preview-logs.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { readPreviewDirLogs } from "../../packages/bridge/src/ide-tools.ts";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-preview-log-bench-"));
const filename = path.join(root, "supervisor.log");
const block = Array.from({ length: 8192 }, (_, i) => `[2026-12-28] [info] sample frame ${i} 本地预览 ${"x".repeat(64)}\r\n`).join("");
const bytes = Buffer.from(block);
const stats = (series) => {
  series.sort((a, b) => a - b);
  return [0.5, 0.95].map((p) => series[Math.ceil(series.length * p) - 1].toFixed(2)).join(" / ");
};
const time = (fn, series, measure) => {
  const start = performance.now();
  const result = fn();
  if (measure) series.push(performance.now() - start);
  return result;
};
try {
  for (const mib of [16, 64]) {
    const fd = fs.openSync(filename, "w");
    try {
      for (let left = mib * 1024 * 1024; left > 0;) left -= fs.writeSync(fd, bytes, 0, Math.min(bytes.length, left));
    } finally {
      fs.closeSync(fd);
    }
    const baseline = [];
    const tail = [];
    for (let i = 0; i < 23; i++) {
      const full = () => time(() => fs.readFileSync(filename, "utf8").split(/\r?\n/).filter(Boolean).slice(-200), baseline, i >= 3);
      const bounded = () => time(() => readPreviewDirLogs(root, undefined, 200).lines, tail, i >= 3);
      if (i % 2 === 0) assert.deepEqual(full(), bounded());
      else assert.deepEqual(bounded(), full());
    }
    console.log(`${mib} MiB，20 次，p50 / p95（ms）：全读 ${stats(baseline)}；尾读 ${stats(tail)}。`);
  }
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
