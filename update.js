#!/usr/bin/env node
/**
 * Antigravity Plugins remote installer / updater (macOS / Windows / Linux)
 * NOTE: Keep this file 100% pure ASCII (escape non-ASCII via \uXXXX) so Windows PowerShell 5.1
 *       `irm <url> | node` never corrupts source bytes via default ASCII/OEM $OutputEncoding.
 *
 * Strategy:
 *   1. Prefer incremental git pull / shallow clone into ~/.antigravity-plugins (fast, 1-2s on updates).
 *   2. Fallback to zero-dependency ZIP download only if git is unavailable or fails.
 *   3. Re-attach real console input (/dev/tty on POSIX, `< CON` via cmd.exe on Windows) when piped
 *      so install.mjs restores interactive plugin selection and Python 3 prompt.
 */

(async () => {
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const zlib = await import("node:zlib");
  const { execFileSync } = await import("node:child_process");

  const REPO = "RunAiWan/antigravity-plugins";
  const BRANCH = "main";
  const GIT_URL = `https://github.com/${REPO}.git`;
  const GIT_MIRROR = `https://ghfast.top/${GIT_URL}`;
  const ZIP_URLS = [
    `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`,
    `https://ghfast.top/https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip`,
  ];
  const CACHE_DIR = path.join(os.homedir(), ".antigravity-plugins");

  const major = Number.parseInt(process.versions.node.split(".")[0], 10);
  if (Number.isFinite(major) && major < 18) {
    console.error(`[\u9519\u8bef] \u9700\u8981 Node.js >= 18\uff0c\u5f53\u524d\u7248\u672c\uff1a${process.version}`);
    process.exit(1);
  }

  const passArgs = process.argv.slice(2);

  function hasGit() {
    try {
      execFileSync("git", ["--version"], { stdio: "ignore", timeout: 5000, windowsHide: true });
      return true;
    } catch {
      return false;
    }
  }

  function runGit(args, cwd, timeout = 15000) {
    execFileSync("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      timeout,
      windowsHide: true,
    });
  }

  function trySyncWithGit() {
    if (!hasGit()) return "";
    const gitDir = path.join(CACHE_DIR, ".git");
    if (fs.existsSync(gitDir)) {
      console.log(`\u6b63\u5728\u901a\u8fc7 git \u589e\u91cf\u66f4\u65b0 ${CACHE_DIR} ...`);
      try {
        runGit(["-C", CACHE_DIR, "pull", "--ff-only"], undefined, 12000);
        return CACHE_DIR;
      } catch {
        console.log("  \u76f4\u8fde\u62c9\u53d6\u5931\u8d25\uff0c\u5c1d\u8bd5\u955c\u50cf\u589e\u91cf\u540c\u6b65...");
        try {
          runGit(["-C", CACHE_DIR, "fetch", "--depth", "1", GIT_MIRROR, BRANCH], undefined, 20000);
          runGit(["-C", CACHE_DIR, "reset", "--hard", "FETCH_HEAD"], undefined, 10000);
          return CACHE_DIR;
        } catch (err) {
          console.warn(`  git \u66f4\u65b0\u5931\u8d25\uff0c\u5c06\u56de\u9000\u5230\u538b\u7f29\u5305\u6a21\u5f0f\uff1a${err.message || err}`);
          return "";
        }
      }
    }
    console.log(`\u9996\u6b21\u8fd0\u884c\uff0c\u6b63\u5728\u514b\u9686\u5230 ${CACHE_DIR}\uff08\u540e\u7eed\u66f4\u65b0\u5c06\u8d70\u589e\u91cf\u79d2\u7ea7\u62c9\u53d6\uff09...`);
    try { fs.rmSync(CACHE_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
    try {
      runGit(["clone", "--depth", "1", GIT_URL, CACHE_DIR], undefined, 20000);
      return CACHE_DIR;
    } catch {
      console.log("  \u76f4\u8fde\u514b\u9686\u5931\u8d25\uff0c\u5c1d\u8bd5\u955c\u50cf\u514b\u9686...");
      try { fs.rmSync(CACHE_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
      try {
        runGit(["clone", "--depth", "1", GIT_MIRROR, CACHE_DIR], undefined, 30000);
        return CACHE_DIR;
      } catch (err) {
        console.warn(`  git \u514b\u9686\u5931\u8d25\uff0c\u5c06\u56de\u9000\u5230\u538b\u7f29\u5305\u6a21\u5f0f\uff1a${err.message || err}`);
        return "";
      }
    }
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

    const firstParts = new Set(entries.map((e) => e.rawName.split("/")[0]).filter(Boolean));
    const stripPrefix = firstParts.size === 1 && entries.every((e) => e.rawName.includes("/"))
      ? `${[...firstParts][0]}/`
      : "";

    for (const entry of entries) {
      const relName = stripPrefix ? entry.rawName.slice(stripPrefix.length) : entry.rawName;
      if (!relName || relName.endsWith("/")) continue;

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
          signal: AbortSignal.timeout(12000),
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

  function quoteWinCmdArg(s) {
    return `"${String(s).replace(/"/g, "\\\"")}"`;
  }

  function runInstallScript(workDir, installScript) {
    // 1. Direct interactive TTY already available
    if (process.stdin.isTTY) {
      execFileSync(process.execPath, [installScript, ...passArgs], {
        cwd: workDir,
        stdio: "inherit",
      });
      return;
    }

    // 2. Windows piped mode: Node libuv fs.openSync("CONIN$") can fail on Win32 console devices,
    //    so delegate stdin re-attachment to cmd.exe `< CON` when stdout is attached to a console.
    if (process.platform === "win32" && process.stdout.isTTY) {
      const cmdLine = [
        quoteWinCmdArg(process.execPath),
        quoteWinCmdArg(installScript),
        ...passArgs.map(quoteWinCmdArg),
      ].join(" ");
      execFileSync("cmd.exe", ["/d", "/s", "/c", `"${cmdLine} < CON"`], {
        cwd: workDir,
        stdio: "inherit",
        windowsVerbatimArguments: true,
      });
      return;
    }

    // 3. macOS / Linux piped mode: re-attach /dev/tty
    let ttyFd = null;
    if (process.platform !== "win32") {
      for (const flag of ["r+", "r"]) {
        try {
          ttyFd = fs.openSync("/dev/tty", flag);
          break;
        } catch { /* fallback */ }
      }
    }
    try {
      const stdio = ttyFd !== null ? [ttyFd, "inherit", "inherit"] : "inherit";
      execFileSync(process.execPath, [installScript, ...passArgs], {
        cwd: workDir,
        stdio,
      });
    } finally {
      if (ttyFd !== null) {
        try { fs.closeSync(ttyFd); } catch { /* ignore */ }
      }
    }
  }

  let tmpDir = "";
  try {
    console.log(`\n\u6b63\u5728\u83b7\u53d6 ${REPO} (${BRANCH}) \u6700\u65b0\u4ee3\u7801...`);
    let workDir = trySyncWithGit();

    if (!workDir) {
      if (passArgs.includes("--symlink")) {
        console.error("[\u9519\u8bef] \u8fdc\u7a0b\u4e34\u65f6\u89e3\u538b\u6a21\u5f0f\u4e0d\u652f\u6301 --symlink\uff08\u5b89\u88c5\u540e\u4e34\u65f6\u76ee\u5f55\u4f1a\u88ab\u6e05\u7406\uff09\u3002");
        console.error(`       \u8bf7\u5148 git clone ${GIT_URL} \u540e\u672c\u5730\u6267\u884c node install.mjs --symlink`);
        process.exit(1);
      }
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agp-update-"));
      const zipBuf = await downloadZip();
      extractZipBuffer(zipBuf, tmpDir);
      workDir = tmpDir;
    }

    const installScript = path.join(workDir, "install.mjs");
    if (!fs.existsSync(installScript)) {
      throw new Error("\u672a\u627e\u5230 install.mjs");
    }

    runInstallScript(workDir, installScript);
  } catch (err) {
    console.error(`\n[\u9519\u8bef] \u5b89\u88c5/\u66f4\u65b0\u5931\u8d25\uff1a${err.message || err}`);
    process.exitCode = 1;
  } finally {
    if (tmpDir) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  }
})();
