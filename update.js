#!/usr/bin/env node
/**
 * Antigravity Plugins zero-dependency remote installer / updater (macOS / Windows / Linux)
 * NOTE: Keep this file 100% pure ASCII (escape non-ASCII via \uXXXX) so Windows PowerShell 5.1
 *       `irm <url> | node` never corrupts source bytes via default ASCII/OEM $OutputEncoding.
 *
 * macOS / Linux:
 *   curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node
 *
 * Windows (PowerShell):
 *   irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node
 *
 * Args example (--only / --skip / --all / --uninstall):
 *   curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node - --only=git-branches,ai-gateway-bridge
 */

(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const zlib = await import("node:zlib");
  const { execFileSync } = await import("node:child_process");

  const REPO = "RunAiWan/antigravity-plugins";
  const BRANCH = "main";
  const ZIP_URLS = [
    `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`,
    `https://ghfast.top/https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip`,
  ];

  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (Number.isFinite(major) && major < 18) {
    console.error(`[\u9519\u8bef] \u9700\u8981 Node.js >= 18\uff0c\u5f53\u524d\u7248\u672c\uff1a${process.version}`);
    process.exit(1);
  }

  const passArgs = process.argv.slice(2);
  if (passArgs.includes("--symlink")) {
    console.error("[\u9519\u8bef] \u8fdc\u7a0b\u4e34\u65f6\u89e3\u538b\u6a21\u5f0f\u4e0d\u652f\u6301 --symlink\uff08\u5b89\u88c5\u540e\u4e34\u65f6\u76ee\u5f55\u4f1a\u88ab\u6e05\u7406\uff09\u3002");
    console.error(`       \u8bf7\u5148 git clone https://github.com/${REPO}.git \u540e\u672c\u5730\u6267\u884c node install.mjs --symlink`);
    process.exit(1);
  }

  function extractZipBuffer(buf, destDir) {
    const resolvedDest = path.resolve(destDir);
    let eocd = -1;
    const minOffset = Math.max(0, buf.length - 65557);
    for (let i = buf.length - 22; i >= minOffset; i--) {
      if (buf.readUInt32LE(i) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error("\u4e0b\u8f7d\u7684\u538b\u7f29\u5305\u683c\u5f0f\u65e0\u6548\uff08\u672a\u627e\u5230 ZIP EOCD\uff09");

    const cdCount = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (cdCount === 0xffff || cdOffset === 0xffffffff) {
      throw new Error("\u6682\u4e0d\u652f\u6301 ZIP64 \u683c\u5f0f\u538b\u7f29\u5305");
    }

    const entries = [];
    let pos = cdOffset;
    for (let i = 0; i < cdCount; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error(`ZIP Central Directory \u635f\u574f (index=${i})`);
      }
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const externalAttr = buf.readUInt32LE(pos + 38);
      const localOffset = buf.readUInt32LE(pos + 42);
      const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString("utf8").replace(/\\/g, "/");
      pos += 46 + nameLen + extraLen + commentLen;

      if (!rawName || rawName.endsWith("/")) continue;
      if (compSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error(`\u6682\u4e0d\u652f\u6301 ZIP64 \u6761\u76ee\uff1a${rawName}`);
      }
      entries.push({ rawName, method, compSize, externalAttr, localOffset });
    }

    // Strip single top-level directory inside GitHub archive zip (e.g. antigravity-plugins-main/)
    const firstParts = new Set(entries.map((e) => e.rawName.split("/")[0]).filter(Boolean));
    const stripPrefix = firstParts.size === 1 && entries.every((e) => e.rawName.includes("/"))
      ? `${[...firstParts][0]}/`
      : "";

    for (const entry of entries) {
      const relName = stripPrefix ? entry.rawName.slice(stripPrefix.length) : entry.rawName;
      if (!relName || relName.endsWith("/")) continue;

      // Prevent Zip Slip path traversal
      const safePath = path.resolve(resolvedDest, relName);
      if (!safePath.startsWith(resolvedDest + path.sep)) {
        throw new Error(`\u975e\u6cd5\u538b\u7f29\u5305\u8def\u5f84\uff1a${entry.rawName}`);
      }

      if (buf.readUInt32LE(entry.localOffset) !== 0x04034b50) {
        throw new Error(`ZIP Local File Header \u635f\u574f\uff1a${entry.rawName}`);
      }
      const lNameLen = buf.readUInt16LE(entry.localOffset + 26);
      const lExtraLen = buf.readUInt16LE(entry.localOffset + 28);
      const dataStart = entry.localOffset + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(dataStart, dataStart + entry.compSize);

      let out;
      if (entry.method === 0) out = raw;
      else if (entry.method === 8) out = zlib.inflateRawSync(raw);
      else throw new Error(`\u4e0d\u652f\u6301\u7684\u538b\u7f29\u65b9\u5f0f method=${entry.method} (${entry.rawName})`);

      fs.mkdirSync(path.dirname(safePath), { recursive: true });
      fs.writeFileSync(safePath, out);

      if (process.platform !== "win32") {
        const mode = (entry.externalAttr >>> 16) & 0o777;
        if (mode & 0o111) {
          try { fs.chmodSync(safePath, mode); } catch { /* ignore */ }
        }
      }
    }
  }

  async function downloadZip() {
    let lastErr = null;
    for (const url of ZIP_URLS) {
      try {
        console.log(`\u6b63\u5728\u4e0b\u8f7d ${url} ...`);
        const resp = await fetch(url, {
          headers: { "User-Agent": "antigravity-plugins-updater" },
          signal: AbortSignal.timeout(30000),
          redirect: "follow",
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        const arrayBuf = await resp.arrayBuffer();
        return Buffer.from(arrayBuf);
      } catch (err) {
        lastErr = err;
        console.warn(`  \u4e0b\u8f7d\u5931\u8d25\uff1a${err.message || err}`);
      }
    }
    throw lastErr || new Error("\u5168\u90e8\u4e0b\u8f7d\u6e90\u5747\u4e0d\u53ef\u7528");
  }

  function openInteractiveTtyFd() {
    if (process.stdin.isTTY) return null;
    const ttyPath = process.platform === "win32" ? "CONIN$" : "/dev/tty";
    for (const flag of ["r+", "r"]) {
      try {
        return fs.openSync(ttyPath, flag);
      } catch { /* fallback */ }
    }
    return null;
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agp-update-"));
  let ttyFd = null;
  try {
    console.log(`\n\u6b63\u5728\u83b7\u53d6 ${REPO} (${BRANCH}) \u6700\u65b0\u4ee3\u7801...`);
    const zipBuf = await downloadZip();
    extractZipBuffer(zipBuf, tmpDir);

    const installScript = path.join(tmpDir, "install.mjs");
    if (!fs.existsSync(installScript)) {
      throw new Error("\u89e3\u538b\u540e\u7684\u4ed3\u5e93\u4e2d\u672a\u627e\u5230 install.mjs");
    }

    // Re-attach real interactive console (CONIN$ on Windows, /dev/tty on POSIX) when piped
    // so install.mjs restores interactive plugin picker and Python 3 installation prompt.
    ttyFd = openInteractiveTtyFd();
    const stdio = ttyFd !== null ? [ttyFd, "inherit", "inherit"] : "inherit";

    execFileSync(process.execPath, [installScript, ...passArgs], {
      cwd: tmpDir,
      stdio,
    });
  } catch (err) {
    console.error(`\n[\u9519\u8bef] \u5b89\u88c5/\u66f4\u65b0\u5931\u8d25\uff1a${err.message || err}`);
    process.exitCode = 1;
  } finally {
    if (ttyFd !== null) {
      try { fs.closeSync(ttyFd); } catch { /* ignore */ }
    }
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})();
