import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { readPreviewDirLogs } from "./ide-tools.js";

it("reads the last nonempty lines across buffer boundaries without breaking UTF-8 or CRLF", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "tmw-tail-"));
  try {
    const filename = path.join(root, "supervisor.log");
    const suffix = `${"\r\n".repeat(32_768)}终点 🚀\n未写完`;
    const log = `历史\n开始\r\n${"有内容".repeat(10_000)}\r\n${suffix}`;
    fs.writeFileSync(filename, log);
    for (const limit of [1, 2, 3, 4, 200]) {
      expect(readPreviewDirLogs(root, undefined, limit).lines).toEqual(log.split(/\r?\n/).filter(Boolean).slice(-limit));
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
