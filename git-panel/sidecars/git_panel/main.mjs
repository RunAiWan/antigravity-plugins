// Built by git-panel (Node.js + TypeScript modular sidecar)


// src/server/index.ts
import { readFileSync as readFileSync17 } from "node:fs";
import { join as join17 } from "node:path";
import { Response as Response2 } from "sidecar_sdk";

// src/server/platform/runtime.ts
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve, toNamespacedPath } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
var __dirname = dirname(fileURLToPath(import.meta.url));
var WEBPACK_PRELOAD_PATH = join(__dirname, "webpack_worktree_preload.cjs");
var WIN_HIDE_PRELOAD_PATH = join(__dirname, "win_hide_preload.cjs");
function buildWinWorktreeTerminalEnv(baseEnv = process.env) {
  const env = { ...baseEnv };
  if (process.platform === "win32" && existsSync(WEBPACK_PRELOAD_PATH)) {
    const posixPreload = WEBPACK_PRELOAD_PATH.replace(/\\/g, "/");
    const existing = String(env.NODE_OPTIONS || "").trim();
    if (!existing.includes("webpack_worktree_preload.cjs")) {
      env.NODE_OPTIONS = existing ? `${existing} --require "${posixPreload}"` : `--require "${posixPreload}"`;
    }
    env.GB_WORKTREE_WEBPACK_FIX = "1";
  }
  return env;
}
function uriToPath(input) {
  if (!input || typeof input !== "string") return "";
  const raw = input.replace(/^[\r\n]+|[\r\n]+$/g, "");
  let p = raw.trim();
  if (p.startsWith("file://")) {
    try {
      p = fileURLToPath(p);
    } catch {
      p = decodeURIComponent(p.replace(/^file:\/\//, ""));
      if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(p)) {
        p = p.slice(1);
      }
    }
    return p;
  }
  if (raw !== p && existsSync(raw)) {
    return raw;
  }
  return p;
}
function samePath(a, b) {
  if (!a || !b) return false;
  const na = resolve(stripWinLongPrefix(uriToPath(String(a)))).normalize("NFC");
  const nb = resolve(stripWinLongPrefix(uriToPath(String(b)))).normalize("NFC");
  return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}
function fsPath(p) {
  return process.platform === "win32" ? toNamespacedPath(p) : p;
}
function stripWinLongPrefix(p) {
  if (process.platform !== "win32" || !p) return p;
  if (p.startsWith("\\\\?\\UNC\\")) return "\\\\" + p.slice(8);
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}
function findExecutableInPath(names = []) {
  const pathDirs = String(process.env.PATH || "").split(delimiter).filter(Boolean);
  const exts = process.platform === "win32" ? [".cmd", ".exe", ".bat", ""] : [""];
  for (const dir of pathDirs) {
    for (const name of names) {
      for (const ext of exts) {
        const full = join(dir, name.endsWith(ext) ? name : `${name}${ext}`);
        if (existsSync(full)) return full;
      }
    }
  }
  return "";
}
var cachedWinRegPath = { ts: 0, value: "" };
function expandWindowsEnvVars(rawPath) {
  const envEntries = Object.entries(process.env);
  return String(rawPath || "").replace(/%([^%]+)%/g, (full, name) => {
    const lower = String(name).toLowerCase();
    const hit = envEntries.find(([k]) => k.toLowerCase() === lower);
    return hit && hit[1] ? hit[1] : full;
  });
}
function readWindowsRegistryPath() {
  if (process.platform !== "win32") return [];
  const now = Date.now();
  if (cachedWinRegPath.ts && now - cachedWinRegPath.ts < 3e5) {
    return cachedWinRegPath.value ? cachedWinRegPath.value.split(";").filter(Boolean) : [];
  }
  const keys = [
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment",
    "HKCU\\Environment"
  ];
  const parts = [];
  for (const key of keys) {
    try {
      const res = spawnSync("cmd.exe", ["/d", "/s", "/c", `"chcp 65001 >nul && reg.exe query "${key}" /v Path"`], {
        encoding: "utf-8",
        timeout: 1500,
        windowsHide: true,
        windowsVerbatimArguments: true,
        stdio: ["ignore", "pipe", "ignore"]
      });
      const out = res.status === 0 ? String(res.stdout || "") : "";
      const m = String(out || "").match(/\bPath\s+REG_(?:EXPAND_)?SZ\s+([^\r\n]+)/i);
      if (m && m[1]?.trim()) {
        for (const seg of expandWindowsEnvVars(m[1].trim()).split(";")) {
          const clean = seg.trim();
          if (clean) parts.push(clean);
        }
      }
    } catch {
    }
  }
  cachedWinRegPath = { ts: now, value: parts.join(";") };
  return parts;
}
function buildExtraPath() {
  const home = homedir();
  const winRegEntries = process.platform === "win32" ? readWindowsRegistryPath() : [];
  const entries = process.platform === "win32" ? [
    join(home, ".local", "bin"),
    join(home, "scoop", "shims"),
    process.env.APPDATA ? join(process.env.APPDATA, "npm") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "claude") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "glab") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Microsoft", "WinGet", "Links") : "",
    process.env.ProgramFiles ? join(process.env.ProgramFiles, "glab") : "",
    process.env.ProgramFiles ? join(process.env.ProgramFiles, "GitLab CLI") : "",
    process.env["ProgramFiles(x86)"] ? join(process.env["ProgramFiles(x86)"], "glab") : "",
    process.env["ProgramFiles(x86)"] ? join(process.env["ProgramFiles(x86)"], "GitLab CLI") : "",
    process.env.ProgramData ? join(process.env.ProgramData, "chocolatey", "bin") : "",
    ...winRegEntries
  ] : ["/opt/homebrew/bin", "/usr/local/bin", join(home, ".local", "bin")];
  const sep5 = process.platform === "win32" ? ";" : delimiter;
  const seen = /* @__PURE__ */ new Set();
  const merged = [];
  for (const raw of [...entries, ...(process.env.PATH || "").split(sep5)]) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(clean);
  }
  return merged.join(sep5);
}
function findGlabBin() {
  if (process.platform !== "win32") {
    for (const c of ["/opt/homebrew/bin/glab", "/usr/local/bin/glab", join(homedir(), ".local", "bin", "glab")]) {
      if (existsSync(c)) return c;
    }
    return "glab";
  }
  const extraDirs = buildExtraPath().split(delimiter).map((s) => s.trim()).filter(Boolean);
  const seen = /* @__PURE__ */ new Set();
  for (const dir of extraDirs) {
    const key = dir.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    for (const exe of ["glab.exe", "glab.cmd", "glab.bat"]) {
      const full = join(dir, exe);
      try {
        if (existsSync(full)) return full;
      } catch {
      }
    }
  }
  return "glab.exe";
}
function findClaudeBin() {
  const home = homedir();
  const candidates = process.platform === "win32" ? [
    process.env.APPDATA ? join(process.env.APPDATA, "npm", "claude.cmd") : "",
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "Programs", "claude", "claude.exe") : "",
    join(home, ".local", "bin", "claude.exe")
  ] : [
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    join(home, ".local", "bin", "claude")
  ];
  for (const c of candidates) {
    if (c && existsSync(c)) return c;
  }
  return "claude";
}
var ztJsonFileCache = /* @__PURE__ */ new Map();
function readJsonSafe(filePath, { bypassCache = false } = {}) {
  if (!filePath) return null;
  const now = Date.now();
  const cached = ztJsonFileCache.get(filePath);
  const statCooldownMs = process.platform === "win32" ? 1500 : 300;
  if (!bypassCache && cached && now - cached.checkedAt < statCooldownMs) {
    return cached.data;
  }
  try {
    const st = statSync(filePath);
    if (!bypassCache && cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
      cached.checkedAt = now;
      return cached.data;
    }
    const data = JSON.parse(readFileSync(filePath, "utf-8"));
    ztJsonFileCache.set(filePath, { checkedAt: now, mtimeMs: st.mtimeMs, size: st.size, data });
    return data;
  } catch {
    ztJsonFileCache.delete(filePath);
    return null;
  }
}
function writeJsonFileSafe(filePath, payload) {
  const jsonText = JSON.stringify(payload, null, 2);
  const writeOpts = process.platform === "win32" ? { encoding: "utf-8" } : { encoding: "utf-8", mode: 384 };
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    writeFileSync(tmpPath, jsonText, writeOpts);
    let renamed = false;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        renameSync(tmpPath, filePath);
        renamed = true;
        break;
      } catch (err) {
        if (process.platform !== "win32" || !["EPERM", "EBUSY", "EACCES"].includes(err?.code)) {
          break;
        }
        const until = Date.now() + 15 * (attempt + 1);
        while (Date.now() < until) {
        }
      }
    }
    if (!renamed) {
      try {
        unlinkSync(tmpPath);
      } catch {
      }
      writeFileSync(filePath, jsonText, writeOpts);
    }
    ztJsonFileCache.delete(filePath);
    return true;
  } catch {
    try {
      unlinkSync(tmpPath);
    } catch {
    }
    try {
      writeFileSync(filePath, jsonText, writeOpts);
      ztJsonFileCache.delete(filePath);
      return true;
    } catch {
      return false;
    }
  }
}
async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let cursor = 0;
  const runOne = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      try {
        results[idx] = await worker(items[idx], idx);
      } catch {
        results[idx] = null;
      }
    }
  };
  const workers = Array.from({ length: Math.min(limit, Math.max(1, items.length)) }, runOne);
  await Promise.all(workers);
  return results;
}
function killChildTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === "win32") {
    try {
      execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {
      });
    } catch {
    }
  }
  try {
    child.kill("SIGKILL");
  } catch {
  }
}
function decodeCliBuffer(buf) {
  if (!Buffer.isBuffer(buf)) return String(buf || "");
  const utf8 = buf.toString("utf8");
  if (process.platform === "win32" && utf8.includes("�")) {
    try {
      return new TextDecoder("gbk").decode(buf);
    } catch {
    }
  }
  return utf8;
}
function copyTextToOsClipboard(text) {
  return new Promise((resolve15, reject) => {
    const str = String(text ?? "");
    let cmds;
    if (process.platform === "darwin") {
      cmds = [["pbcopy", []]];
    } else if (process.platform === "win32") {
      const psCmd = ["powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "[Console]::InputEncoding=[System.Text.Encoding]::UTF8; Set-Clipboard -Value ([Console]::In.ReadToEnd())"]];
      const clipCmd = ["clip.exe", []];
      cmds = /^[\x20-\x7e\t\r\n]+$/.test(str) ? [clipCmd, psCmd] : [psCmd, clipCmd];
    } else {
      cmds = [
        ["wl-copy", []],
        ["xclip", ["-selection", "clipboard"]],
        ["xsel", ["--clipboard", "--input"]]
      ];
    }
    const tryNext = (idx) => {
      if (idx >= cmds.length) return reject(new Error("当前系统剪贴板命令不可用"));
      const [bin, args] = cmds[idx];
      let settled = false;
      let timer = null;
      const done = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (err) tryNext(idx + 1);
        else resolve15(true);
      };
      try {
        const child = spawn(bin, args, { windowsHide: true, stdio: ["pipe", "ignore", "ignore"] });
        timer = setTimeout(() => {
          killChildTree(child);
          done(new Error("clipboard timeout"));
        }, 5e3);
        child.on("error", () => done(new Error("spawn error")));
        child.on("close", (code) => done(code === 0 ? null : new Error(`exit ${code}`)));
        child.stdin.on("error", () => {
        });
        child.stdin.end(str, "utf8");
      } catch (e) {
        done(e);
      }
    };
    tryNext(0);
  });
}
function openUrlInBrowser(url) {
  if (!url) return;
  try {
    if (process.platform === "darwin") {
      spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    } else if (process.platform === "win32") {
      const child = spawn("rundll32.exe", ["url.dll,FileProtocolHandler", url], {
        detached: true,
        stdio: "ignore",
        windowsHide: true
      });
      child.on("error", () => {
        try {
          const escaped = String(url).replace(/%/g, "%%").replace(/&/g, "^&");
          spawn("cmd.exe", ["/d", "/c", "start", '""', escaped], {
            detached: true,
            stdio: "ignore",
            windowsHide: true
          }).unref();
        } catch {
        }
      });
      child.unref();
    } else {
      spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
    }
  } catch {
  }
}

// src/server/app.ts
import { SidecarApp } from "sidecar_sdk";

// src/server/routes/repo.ts
import { closeSync, existsSync as existsSync10, openSync, readFileSync as readFileSync9, readSync, statSync as statSync5 } from "node:fs";
import { join as join9 } from "node:path";

// src/server/git/state.ts
import { createHash } from "node:crypto";
import { existsSync as existsSync7, readFileSync as readFileSync6 } from "node:fs";
import { basename as basename5, join as join6, resolve as resolve7 } from "node:path";

// src/server/git/core.ts
import { execFile as execFile4 } from "node:child_process";
import { existsSync as existsSync5, readdirSync as readdirSync2, readFileSync as readFileSync4, statSync as statSync3 } from "node:fs";
import { basename as basename4, dirname as dirname5, isAbsolute as isAbsolute3, join as join4, resolve as resolve5 } from "node:path";

// src/server/worktree/deps.ts
import { execFile as execFile3 } from "node:child_process";
import { constants as fsConstants, copyFileSync, cpSync, existsSync as existsSync4, lstatSync, mkdirSync as mkdirSync2, promises as fsp, readdirSync, readFileSync as readFileSync3, rmdirSync, statSync as statSync2, symlinkSync, unlinkSync as unlinkSync2, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir3 } from "node:os";
import { basename as basename3, dirname as dirname4, isAbsolute as isAbsolute2, join as join3, relative, resolve as resolve4 } from "node:path";
import { pathToFileURL as pathToFileURL2 } from "node:url";

// src/server/gitlab/index.ts
import { execFile as execFile2, execFileSync, spawn as spawn2 } from "node:child_process";
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { basename, dirname as dirname2, isAbsolute, join as join2, resolve as resolve2 } from "node:path";
import { homedir as homedir2 } from "node:os";
var PROTECTED_REMOTE_BRANCHES = /* @__PURE__ */ new Set(["master", "main", "uat", "test", "demo", "stage", "pre_prod"]);
var PROTECTED_BRANCH_CACHE_TTL_MS = 30 * 60 * 1e3;
var protectedBranchCache = /* @__PURE__ */ new Map();
function getProtectedBranchCacheKey(wtPath, targetEnv) {
  const mainRoot = inferMainRepoFromWorktreePath(wtPath) || wtPath;
  return `${wtPathKey(mainRoot)}|${String(targetEnv || "").trim()}`;
}
function isKnownProtectedBranch(wtPath, targetEnv) {
  const key = getProtectedBranchCacheKey(wtPath, targetEnv);
  const at = protectedBranchCache.get(key);
  if (!at) return false;
  if (Date.now() - at > PROTECTED_BRANCH_CACHE_TTL_MS) {
    protectedBranchCache.delete(key);
    return false;
  }
  return true;
}
function rememberProtectedBranch(wtPath, targetEnv) {
  protectedBranchCache.set(getProtectedBranchCacheKey(wtPath, targetEnv), Date.now());
}
function formatPushError(errMsg, targetBranch = "") {
  const raw = String(errMsg || "");
  if (/not allowed to push code to protected branches/i.test(raw)) {
    const label = targetBranch ? `「${targetBranch}」` : "";
    return `受保护分支${label}不允许当前账号直接推送，请推送到临时分支后在 GitLab 提 MR 合入`;
  }
  if (/fetch first|non-fast-forward|Updates were rejected/i.test(raw)) {
    return "远端分支已有新提交（non-fast-forward），请先 Fetch / Pull 或基于最新远端重新合并后再推送";
  }
  return raw;
}
function parseGitRemoteWebUrl(remoteUrl) {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return "";
  if (/^https?:\/\//i.test(raw)) {
    return raw.replace(/\.git$/i, "").replace(/\/+$/, "");
  }
  const sshMatch = raw.match(/^git@([^:]+):(.+?)(?:\.git)?$/i);
  if (sshMatch) {
    return `https://${sshMatch[1]}/${sshMatch[2].replace(/\/+$/, "")}`;
  }
  const sshProtoMatch = raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?$/i);
  if (sshProtoMatch) {
    return `https://${sshProtoMatch[1]}/${sshProtoMatch[2].replace(/\/+$/, "")}`;
  }
  return "";
}
async function buildGitLabMrNewUrl(repoRoot, sourceBranch, targetBranch) {
  try {
    const { stdout } = await runGit(repoRoot, ["remote", "get-url", "origin"]);
    const webBase = parseGitRemoteWebUrl(stdout);
    if (!webBase) return "";
    const params = new URLSearchParams();
    params.set("merge_request[source_branch]", sourceBranch);
    if (targetBranch) params.set("merge_request[target_branch]", targetBranch);
    return `${webBase}/-/merge_requests/new?${params.toString()}`;
  } catch {
    return "";
  }
}
function parseGitLabRemoteInfo(remoteUrl) {
  const raw = String(remoteUrl || "").trim();
  if (!raw) return null;
  let protocol = "https";
  let host = "";
  let projectPath = "";
  const httpM = raw.match(/^(https?):\/\/(?:[^@/\s]+@)?([^/\s]+)\/(.+?)(?:\.git)?\/?$/i);
  if (httpM) {
    protocol = httpM[1].toLowerCase();
    host = httpM[2];
    projectPath = httpM[3].replace(/\/+$/, "");
  } else {
    const sshM = raw.match(/^git@([^:]+):(.+?)(?:\.git)?\/?$/i);
    if (sshM) {
      host = sshM[1];
      projectPath = sshM[2].replace(/\/+$/, "");
    } else {
      const sshProtoM = raw.match(/^ssh:\/\/git@([^/]+)\/(.+?)(?:\.git)?\/?$/i);
      if (sshProtoM) {
        host = sshProtoM[1].replace(/:\d+$/, "");
        projectPath = sshProtoM[2].replace(/\/+$/, "");
      }
    }
  }
  if (!host || !projectPath) return null;
  return { protocol, host, projectPath };
}
var cachedWinRegToken = { ts: 0, value: "" };
function readWindowsRegistryGitLabToken() {
  if (process.platform !== "win32") return "";
  const now = Date.now();
  if (cachedWinRegToken.ts && now - cachedWinRegToken.ts < 3e5) {
    return cachedWinRegToken.value;
  }
  const keys = [
    "HKCU\\Environment",
    "HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment"
  ];
  const varNames = ["GITLAB_TOKEN", "GL_TOKEN", "GITLAB_PRIVATE_TOKEN"];
  let found = "";
  for (const key of keys) {
    try {
      const out = execFileSync("reg.exe", ["query", key], {
        encoding: "utf-8",
        timeout: 1500,
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"]
      });
      for (const varName of varNames) {
        const m = String(out || "").match(new RegExp(`^\\s*${varName}\\s+REG_(?:EXPAND_)?SZ\\s+([^\\r\\n]+)$`, "im"));
        if (m && m[1]?.trim()) {
          found = m[1].trim();
          break;
        }
      }
    } catch {
    }
    if (found) break;
  }
  cachedWinRegToken = { ts: now, value: found };
  return found;
}
function isUsableConfigToken(val) {
  const s = String(val || "").trim();
  if (!s) return false;
  if (/^(keyring|empty|none|null|\*+)$/i.test(s) || /^keyring:/i.test(s)) return false;
  return true;
}
function readGlabHostAuth(targetHost) {
  const procEnvToken = String(process.env.GITLAB_TOKEN || process.env.GL_TOKEN || process.env.GITLAB_PRIVATE_TOKEN || "").trim();
  const winRegToken = !procEnvToken ? readWindowsRegistryGitLabToken() : "";
  const envToken = procEnvToken || winRegToken;
  const home = homedir2();
  const cfgCandidates = [
    process.env.GLAB_CONFIG_DIR ? join2(process.env.GLAB_CONFIG_DIR, "config.yml") : "",
    process.env.APPDATA ? join2(process.env.APPDATA, "glab-cli", "config.yml") : "",
    process.env.LOCALAPPDATA ? join2(process.env.LOCALAPPDATA, "glab-cli", "config.yml") : "",
    process.env.XDG_CONFIG_HOME ? join2(process.env.XDG_CONFIG_HOME, "glab-cli", "config.yml") : "",
    join2(home, ".config", "glab-cli", "config.yml")
  ].filter(Boolean);
  const normHost = String(targetHost || "").toLowerCase();
  const hostNoPort = normHost.replace(/:\d+$/, "");
  for (const cfgPath of cfgCandidates) {
    try {
      if (!existsSync2(cfgPath)) continue;
      const raw = readFileSync2(cfgPath, "utf-8");
      const lines = raw.split(/\r?\n/);
      let inHosts = false;
      let hostIndent = -1;
      let curHost = "";
      let matched = null;
      let firstEntry = null;
      const entries = {};
      for (const line of lines) {
        if (/^hosts:\s*(?:#.*)?$/.test(line)) {
          inHosts = true;
          hostIndent = -1;
          continue;
        }
        if (!inHosts) continue;
        if (!line.trim() || /^\s*#/.test(line)) continue;
        const indentMatch = line.match(/^([ \t]+)/);
        if (!indentMatch) {
          inHosts = false;
          curHost = "";
          continue;
        }
        const indentLen = indentMatch[1].replace(/\t/g, "  ").length;
        if (hostIndent < 0) hostIndent = indentLen;
        if (indentLen <= hostIndent) {
          const hm = line.trim().match(/^([^:\s][^]*?):\s*(?:#.*)?$/);
          if (hm) {
            curHost = hm[1].trim().replace(/^['"]|['"]$/g, "");
            entries[curHost] = entries[curHost] || {
              host: curHost,
              token: "",
              apiProtocol: "",
              apiHost: "",
              isOauth2: false,
              useKeyring: false
            };
            if (!firstEntry) firstEntry = entries[curHost];
          }
          continue;
        }
        if (!curHost) continue;
        const kv = line.trim().match(/^([a-zA-Z0-9_]+):\s*(.*)$/);
        if (!kv) continue;
        const k = kv[1];
        const v = kv[2].replace(/\s+#.*$/, "").trim().replace(/^['"]|['"]$/g, "");
        if (k === "token" && isUsableConfigToken(v)) entries[curHost].token = v;
        else if (k === "api_protocol" && v) entries[curHost].apiProtocol = v;
        else if (k === "api_host" && v) entries[curHost].apiHost = v;
        else if (k === "is_oauth2" && /^true$/i.test(v)) entries[curHost].isOauth2 = true;
        else if (k === "oauth2_refresh_token" && v) entries[curHost].isOauth2 = true;
        else if (k === "use_keyring" && /^true$/i.test(v)) entries[curHost].useKeyring = true;
      }
      for (const [h, info] of Object.entries(entries)) {
        const lh = h.toLowerCase();
        if (lh === normHost || lh === hostNoPort || lh.replace(/:\d+$/, "") === hostNoPort) {
          matched = info;
          break;
        }
      }
      const nonEmptyEntries = Object.values(entries).filter((e) => e.token);
      const picked = matched && (matched.token || envToken) ? matched : nonEmptyEntries.length === 1 ? nonEmptyEntries[0] : Object.keys(entries).length === 1 ? firstEntry : null;
      if (picked && (picked.token || envToken)) {
        const candidates = [];
        if (envToken) {
          candidates.push({ token: envToken, isOauth2: false, fromEnv: true });
        }
        if (picked.token && picked.token !== envToken) {
          candidates.push({ token: picked.token, isOauth2: Boolean(picked.isOauth2), fromEnv: false });
        }
        return {
          token: envToken || picked.token,
          isOauth2: envToken ? false : Boolean(picked.isOauth2),
          useKeyring: Boolean(picked.useKeyring),
          candidates,
          winRegToken,
          apiProtocol: picked.apiProtocol || "",
          apiHost: picked.apiHost || picked.host || ""
        };
      }
    } catch {
    }
  }
  if (envToken) {
    return {
      token: envToken,
      isOauth2: false,
      useKeyring: false,
      candidates: [{ token: envToken, isOauth2: false, fromEnv: true }],
      winRegToken,
      apiProtocol: "",
      apiHost: ""
    };
  }
  return null;
}
async function closeGitLabMrsByUrls(repoPath, urls) {
  const list = [...new Set((urls || []).map((u) => String(u || "").trim()).filter(Boolean))];
  const closed = [];
  const failed = [];
  if (!list.length) return { ok: true, closed, failed };
  let remote = null;
  let auth = null;
  try {
    const { stdout } = await runGit(repoPath, ["remote", "get-url", "origin"]);
    remote = parseGitLabRemoteInfo(stdout);
    if (remote?.host) auth = readGlabHostAuth(remote.host);
  } catch {
  }
  for (const url of list) {
    const m = url.match(/\/([^/\s]+\/[^/\s]+?)\/-\/merge_requests\/(\d+)/) || url.match(/\/merge_requests\/(\d+)/);
    const iid = m ? m[2] || m[1] : "";
    const projectPath = m && m[2] ? m[1] : remote?.projectPath || "";
    if (!iid) {
      failed.push({ url, error: "无法解析 MR 编号" });
      continue;
    }
    let done = false;
    let errMsg = "";
    if (auth?.token && projectPath) {
      try {
        const uObj = new URL(url);
        const proto = auth.apiProtocol || uObj.protocol.replace(":", "") || remote?.protocol || "https";
        const host = auth.apiHost || uObj.host || remote?.host;
        const apiUrl = `${proto}://${host}/api/v4/projects/${encodeURIComponent(projectPath)}/merge_requests/${iid}`;
        const buildHeaders = (useBearer) => ({
          ...useBearer ? { Authorization: `Bearer ${auth.token}` } : { "PRIVATE-TOKEN": auth.token },
          "Content-Type": "application/json",
          Accept: "application/json"
        });
        let resp = await fetch(apiUrl, {
          method: "PUT",
          headers: buildHeaders(Boolean(auth.isOauth2)),
          body: JSON.stringify({ state_event: "close" })
        });
        if (resp.status === 401) {
          resp = await fetch(apiUrl, {
            method: "PUT",
            headers: buildHeaders(!auth.isOauth2),
            body: JSON.stringify({ state_event: "close" })
          });
        }
        if (resp.ok) {
          done = true;
        } else {
          errMsg = `HTTP ${resp.status}`;
        }
      } catch (e) {
        errMsg = e?.message || "API 请求失败";
      }
    }
    if (!done && existsSync2(repoPath)) {
      const cliRes = await runGlab(repoPath, ["mr", "close", String(iid)], 15e3);
      if (cliRes.ok) {
        done = true;
      } else if (!errMsg) {
        errMsg = cliRes.output || "glab mr close 失败";
      }
    }
    if (done) closed.push(url);
    else failed.push({ url, error: errMsg || "关闭失败" });
  }
  return { ok: closed.length > 0 || failed.length === 0, closed, failed };
}
async function tryAutoCreateAndMergeGitLabApi(wtPath, tempBranch, targetEnv, title) {
  try {
    const { stdout: remoteOut } = await runGit(wtPath, ["remote", "get-url", "origin"]);
    const remote = parseGitLabRemoteInfo(remoteOut);
    if (!remote) return { created: false, merged: false, mrUrl: "", mrIid: "", error: "", noToken: true };
    const auth = readGlabHostAuth(remote.host);
    const candidates = auth?.candidates?.length ? auth.candidates : auth?.token ? [{ token: auth.token, isOauth2: Boolean(auth.isOauth2) }] : [];
    if (!candidates.length) return { created: false, merged: false, mrUrl: "", mrIid: "", error: "", noToken: true };
    const apiProto = auth.apiProtocol || remote.protocol || "https";
    const apiHost = auth.apiHost || remote.host;
    const apiBase = `${apiProto}://${apiHost}/api/v4/projects/${encodeURIComponent(remote.projectPath)}`;
    const headerAttempts = [];
    for (const c of candidates) {
      const primaryBearer = Boolean(c.isOauth2);
      headerAttempts.push({
        fromEnv: c.fromEnv,
        headers: {
          ...primaryBearer ? { Authorization: `Bearer ${c.token}` } : { "PRIVATE-TOKEN": c.token },
          "Content-Type": "application/json",
          Accept: "application/json"
        }
      });
      headerAttempts.push({
        fromEnv: c.fromEnv,
        headers: {
          ...!primaryBearer ? { Authorization: `Bearer ${c.token}` } : { "PRIVATE-TOKEN": c.token },
          "Content-Type": "application/json",
          Accept: "application/json"
        }
      });
    }
    let activeHeaders = headerAttempts[0].headers;
    const reqJsonWithHeaders = async (url, reqHeaders, init = {}) => {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 2e4);
      try {
        const resp = await fetch(url, { ...init, headers: reqHeaders, signal: ctrl.signal });
        const text = await resp.text();
        let json = null;
        try {
          json = JSON.parse(text);
        } catch {
        }
        return { ok: resp.ok, status: resp.status, json, text };
      } finally {
        clearTimeout(timer);
      }
    };
    const reqJson = (url, init = {}) => reqJsonWithHeaders(url, activeHeaders, init);
    let mrIid = "";
    let mrUrl = "";
    let createRes = null;
    let createErrStr = "";
    let envTokenInvalid = false;
    for (const attemptItem of headerAttempts) {
      activeHeaders = attemptItem.headers;
      createRes = await reqJson(`${apiBase}/merge_requests`, {
        method: "POST",
        body: JSON.stringify({
          source_branch: tempBranch,
          target_branch: targetEnv,
          title,
          remove_source_branch: true
        })
      });
      createErrStr = Array.isArray(createRes.json?.message) ? createRes.json.message.join("; ") : String(createRes.json?.message || createRes.json?.error || "");
      const isTokenErr = createRes.status === 401 || /invalid_token|token is expired|401 unauthorized/i.test(createErrStr);
      if (isTokenErr) {
        if (attemptItem.fromEnv) envTokenInvalid = true;
        continue;
      }
      break;
    }
    if (createRes?.ok && createRes.json?.iid) {
      mrIid = String(createRes.json.iid);
      mrUrl = String(createRes.json.web_url || "");
    } else if (createRes?.status === 409 || /already exists/i.test(createErrStr)) {
      const listRes = await reqJson(
        `${apiBase}/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`
      );
      if (listRes.ok && Array.isArray(listRes.json) && listRes.json[0]?.iid) {
        mrIid = String(listRes.json[0].iid);
        mrUrl = String(listRes.json[0].web_url || "");
      }
    }
    if (!mrIid) {
      const isUnauthorized = createRes?.status === 401 || /invalid_token|token is expired|unauthorized/i.test(createErrStr);
      const isForbidden = createRes?.status === 403 && !isUnauthorized;
      return {
        created: false,
        merged: false,
        mrUrl: "",
        mrIid: "",
        isUnauthorized,
        envTokenInvalid,
        winRegToken: auth?.winRegToken || "",
        isForbidden,
        error: createErrStr || `HTTP ${createRes?.status || "ERR"}`
      };
    }
    const initialDelayMs = 1500;
    const maxRetries = 7;
    let lastMergeErr = "";
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const delay = attempt === 0 ? initialDelayMs : Math.min(Math.round(initialDelayMs * Math.pow(1.6, attempt)), 8e3);
      await new Promise((r) => setTimeout(r, delay));
      if (attempt > 0) {
        const detailRes = await reqJson(`${apiBase}/merge_requests/${mrIid}`);
        if (detailRes.ok && detailRes.json) {
          const info = detailRes.json;
          if (!mrUrl && info.web_url) mrUrl = String(info.web_url);
          if (info.state === "merged") {
            return { created: true, merged: true, mrUrl, mrIid, error: "" };
          }
          if (info.has_conflicts === true || info.merge_status === "cannot_be_merged" || info.detailed_merge_status === "conflict") {
            return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: "GitLab 检测到分支存在新冲突" };
          }
        }
      }
      const mergeRes = await reqJson(`${apiBase}/merge_requests/${mrIid}/merge`, {
        method: "PUT",
        body: JSON.stringify({ should_remove_source_branch: true })
      });
      if (mergeRes.ok || mergeRes.json?.state === "merged") {
        return { created: true, merged: true, mrUrl: mergeRes.json?.web_url || mrUrl, mrIid, error: "" };
      }
      lastMergeErr = String(mergeRes.json?.message || mergeRes.json?.error || `HTTP ${mergeRes.status}`);
      if (mergeRes.status === 401 || /invalid_token|token is expired/i.test(lastMergeErr)) {
        return { created: true, merged: false, mrUrl, mrIid, isUnauthorized: true, envTokenInvalid, error: lastMergeErr };
      }
      if (mergeRes.status === 403) {
        return { created: true, merged: false, mrUrl, mrIid, isForbidden: true, error: `无权合并受保护分支（${lastMergeErr}）` };
      }
      const isChecking = [405, 406, 409, 422].includes(mergeRes.status) || /cannot be merged|checking|unchecked|preparing|not mergeable/i.test(lastMergeErr);
      if (!isChecking) break;
    }
    const finalRes = await reqJson(`${apiBase}/merge_requests/${mrIid}`);
    if (finalRes.ok && finalRes.json?.state === "merged") {
      return { created: true, merged: true, mrUrl: finalRes.json.web_url || mrUrl, mrIid, error: "" };
    }
    return { created: true, merged: false, mrUrl, mrIid, error: lastMergeErr };
  } catch (err) {
    return { created: false, merged: false, mrUrl: "", mrIid: "", error: String(err?.message || "") };
  }
}
function formatGlabError(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const msgMatch = s.match(/\{message:\s*\[?([^\]}]+)\]?\}/i);
  if (msgMatch && msgMatch[1]) {
    return msgMatch[1].replace(/['"]/g, "").trim();
  }
  const lines = s.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("Creating merge request") && !l.startsWith("Failed to create merge request") && !l.startsWith("Run the command again") && l !== "ERROR");
  return lines.join(" ") || s;
}
function isGlabUnavailableResult(res) {
  if (res.code === "ENOENT") return true;
  return /ENOENT|not recognized as an internal or external command|command not found|cannot find the file/i.test(res.output || "");
}
function isGlabTokenErrorText(text) {
  return /\b401\b|invalid_token|token is expired|401 unauthorized|not logged in|glab auth login|no token provided|oauth2/i.test(text || "");
}
function isGlabForbiddenErrorText(text) {
  if (isGlabTokenErrorText(text)) return false;
  return /\b403\b|403 forbidden|you are not allowed to|insufficient_scope/i.test(text || "");
}
function isGlabConflictErrorText(text) {
  return /conflict|Merge conflicts exist|cannot be merged due to conflict|resolve the conflict/i.test(text || "");
}
async function runGlab(cwd, args, timeoutMs = 3e4, opts = {}) {
  const bin = findGlabBin();
  const env = { ...process.env, PATH: buildExtraPath() };
  if (opts.stripEnvToken) {
    delete env.GITLAB_TOKEN;
    delete env.GL_TOKEN;
    delete env.GITLAB_PRIVATE_TOKEN;
  } else if (opts.injectToken && !env.GITLAB_TOKEN && !env.GL_TOKEN) {
    env.GITLAB_TOKEN = opts.injectToken;
  }
  return new Promise((resolve15) => {
    const onDone = (err, stdout, stderr) => {
      resolve15({
        ok: !err,
        stdout: String(stdout || ""),
        stderr: String(stderr || ""),
        output: `${stdout || ""}
${stderr || ""}`.trim() || (err ? String(err.message || "") : ""),
        code: err?.code
      });
    };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(bin), ...args.map(quoteWinArg)].join(" ");
      execFile2(
        "cmd.exe",
        ["/d", "/s", "/c", `"chcp 65001 >nul && ${cmdLine}"`],
        { cwd, timeout: timeoutMs, windowsVerbatimArguments: true, windowsHide: true, env },
        onDone
      );
      return;
    }
    execFile2(bin, args, { cwd, timeout: timeoutMs, windowsHide: true, env }, onDone);
  });
}
async function resolveConflictAutoMergeFlow(wtPath, tempBranch, targetEnv, title, deps) {
  const sleep2 = deps.sleepFn || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const initialDelayMs = deps.initialDelayMs ?? 700;
  const maxRetries = deps.maxRetries ?? 8;
  const glabCwd = await deps.resolveGlabCwdFn(wtPath);
  let glabOpts = {};
  let glabUnavailable = false;
  let glabAuthFailed = false;
  let glabCreated = false;
  let mrUrl = "";
  let mrIid = "";
  let glabError = "";
  const runGlabWithEnvRetry = async (args, timeoutMs) => {
    let res = await deps.runGlabFn(glabCwd, args, timeoutMs, glabOpts);
    if (!res.ok && !glabOpts.stripEnvToken && deps.hasEnvTokenFn() && isGlabTokenErrorText(res.output)) {
      glabOpts = { stripEnvToken: true };
      res = await deps.runGlabFn(glabCwd, args, timeoutMs, glabOpts);
    }
    return res;
  };
  const createArgs = [
    "mr",
    "create",
    "--source-branch",
    tempBranch,
    "--target-branch",
    targetEnv,
    "--title",
    title,
    "--yes"
  ];
  const createRes = await runGlabWithEnvRetry(createArgs, 3e4);
  if (createRes.ok) {
    glabCreated = true;
    const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
    const iidMatch = createRes.output.match(/\/merge_requests\/(\d+)/) || createRes.output.match(/!(\d+)/);
    mrUrl = urlMatch ? urlMatch[0] : "";
    mrIid = iidMatch ? iidMatch[1] : "";
  } else if (/(?:Another open[\s\S]*merge request already exists|already exists for this source branch|已存在)/i.test(createRes.output)) {
    glabCreated = true;
    const iidMatch = createRes.output.match(/!(\d+)/) || createRes.output.match(/\/merge_requests\/(\d+)/);
    mrIid = iidMatch ? iidMatch[1] : "";
    const urlMatch = createRes.output.match(/https?:\/\/[^\s]+/);
    mrUrl = urlMatch ? urlMatch[0] : "";
  } else if (isGlabUnavailableResult(createRes)) {
    glabUnavailable = true;
    glabError = formatGlabError(createRes.output) || "未检测到 glab CLI";
  } else if (isGlabTokenErrorText(createRes.output)) {
    glabAuthFailed = true;
    glabError = formatGlabError(createRes.output);
  } else {
    glabError = formatGlabError(createRes.output) || "glab 创建 MR 失败";
    return {
      created: false,
      merged: false,
      mrUrl,
      mrIid,
      isForbidden: isGlabForbiddenErrorText(createRes.output),
      error: glabError
    };
  }
  if (!glabUnavailable && !glabAuthFailed) {
    if (!mrIid) {
      const qUrl = `projects/:id/merge_requests?state=opened&source_branch=${encodeURIComponent(tempBranch)}&target_branch=${encodeURIComponent(targetEnv)}`;
      const listRes = await runGlabWithEnvRetry(["api", qUrl], 15e3);
      if (listRes.ok) {
        try {
          const arr = JSON.parse(listRes.stdout);
          if (Array.isArray(arr) && arr[0]?.iid) {
            mrIid = String(arr[0].iid);
            if (!mrUrl && arr[0].web_url) mrUrl = String(arr[0].web_url);
          }
        } catch {
        }
      }
    }
    const mergeTarget = mrIid || tempBranch;
    let lastMergeOut = "";
    for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
      const delay = attempt === 0 ? initialDelayMs : Math.min(Math.round(initialDelayMs * Math.pow(1.6, attempt)), 8e3);
      await sleep2(delay);
      if (attempt > 0 && mrIid) {
        const detailRes = await runGlabWithEnvRetry(["api", `projects/:id/merge_requests/${mrIid}`], 15e3);
        if (detailRes.ok) {
          try {
            const info = JSON.parse(detailRes.stdout);
            if (!mrUrl && info.web_url) mrUrl = String(info.web_url);
            if (info.state === "merged") {
              return { created: true, merged: true, mrUrl, mrIid, error: "" };
            }
            if (info.has_conflicts === true || info.merge_status === "cannot_be_merged" || info.detailed_merge_status === "conflict") {
              return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: "GitLab 检测到分支存在新冲突" };
            }
          } catch {
          }
        }
      }
      let mergeRes = await runGlabWithEnvRetry(["mr", "merge", mergeTarget, "--yes", "--auto-merge=false"], 3e4);
      if (!mergeRes.ok && /unknown flag|bad flag/i.test(mergeRes.output)) {
        mergeRes = await runGlabWithEnvRetry(["mr", "merge", mergeTarget, "--yes"], 3e4);
      }
      if (mergeRes.ok) {
        return { created: true, merged: true, mrUrl, mrIid, error: "" };
      }
      lastMergeOut = mergeRes.output || "";
      if (isGlabConflictErrorText(lastMergeOut)) {
        return { created: true, merged: false, mrUrl, mrIid, isConflict: true, error: "GitLab 检测到分支存在新冲突" };
      }
      const isAsyncChecking = /\b(422|405|406|409)\b|cannot be merged|checking|unchecked|preparing|not mergeable yet/i.test(lastMergeOut);
      if (!isAsyncChecking) {
        if (isGlabTokenErrorText(lastMergeOut)) {
          glabAuthFailed = true;
          glabError = formatGlabError(lastMergeOut);
        }
        break;
      }
    }
    if (mrIid) {
      const finalRes = await runGlabWithEnvRetry(["api", `projects/:id/merge_requests/${mrIid}`], 15e3);
      if (finalRes.ok) {
        try {
          const info = JSON.parse(finalRes.stdout);
          if (info.state === "merged") {
            return { created: true, merged: true, mrUrl: info.web_url || mrUrl, mrIid, error: "" };
          }
        } catch {
        }
      }
    }
    if (!glabAuthFailed) {
      return {
        created: glabCreated,
        merged: false,
        mrUrl,
        mrIid,
        isForbidden: isGlabForbiddenErrorText(lastMergeOut),
        error: formatGlabError(lastMergeOut) || "glab 自动合并未成功"
      };
    }
  }
  const apiRes = await deps.runApiFn(wtPath, tempBranch, targetEnv, title).catch((e) => ({
    created: false,
    merged: false,
    mrUrl: "",
    mrIid: "",
    error: String(e?.message || "")
  }));
  if (apiRes.merged || apiRes.isConflict) {
    return apiRes;
  }
  return {
    created: Boolean(glabCreated || apiRes.created),
    merged: false,
    mrUrl: mrUrl || apiRes.mrUrl || "",
    mrIid: mrIid || apiRes.mrIid || "",
    isForbidden: Boolean(apiRes.isForbidden && !apiRes.isUnauthorized),
    // 优先透传 glab 真实报错，避免被 REST API 的 bare invalid_token 掩盖
    error: !glabUnavailable && glabError ? glabError : apiRes.error || glabError || "自动创建/合并 MR 失败"
  };
}
async function tryAutoCreateAndMergeGlabMr(wtPath, tempBranch, targetEnv, title) {
  return resolveConflictAutoMergeFlow(wtPath, tempBranch, targetEnv, title, {
    runGlabFn: runGlab,
    runApiFn: tryAutoCreateAndMergeGitLabApi,
    resolveGlabCwdFn: async (p) => {
      const inferred = inferMainRepoFromWorktreePath(p);
      if (inferred && existsSync2(inferred)) return inferred;
      const worktrees = await getWorktreesBasic(p).catch(() => []);
      return worktrees[0]?.path && existsSync2(worktrees[0].path) ? worktrees[0].path : p;
    },
    hasEnvTokenFn: () => Boolean(
      String(process.env.GITLAB_TOKEN || process.env.GL_TOKEN || process.env.GITLAB_PRIVATE_TOKEN || "").trim()
    )
  });
}
async function syncConflictWorktreeWithRemote(wtPath, targetEnv) {
  await fetchRemoteBranch(wtPath, `origin/${targetEnv}`).catch(
    () => runGit(wtPath, ["fetch", "origin", targetEnv], 3e4)
  );
  const alreadyMerged = await runGit(wtPath, ["merge-base", "--is-ancestor", "HEAD", `origin/${targetEnv}`]).then(() => true).catch(() => false);
  if (alreadyMerged) return { alreadyMerged: true, mergedRemote: false };
  const remoteIncluded = await runGit(wtPath, ["merge-base", "--is-ancestor", `origin/${targetEnv}`, "HEAD"]).then(() => true).catch(() => false);
  if (remoteIncluded) return { alreadyMerged: false, mergedRemote: false };
  const stRes = await runGit(wtPath, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "dirty" }));
  const gdRes = await runGit(wtPath, ["rev-parse", "--git-dir"]).catch(() => ({ stdout: "" }));
  const gdRaw = gdRes.stdout.trim();
  const gdAbs = gdRaw ? isAbsolute(gdRaw) ? gdRaw : join2(wtPath, gdRaw) : "";
  const isMergingNow = Boolean(gdAbs && existsSync2(join2(gdAbs, "MERGE_HEAD")));
  if (String(stRes.stdout || "").trim() || isMergingNow) {
    return { alreadyMerged: false, mergedRemote: false, dirty: true };
  }
  try {
    await runGit(
      wtPath,
      [
        ...NO_HOOKS_ARGS,
        "merge",
        "--no-edit",
        "-m",
        `Merge remote-tracking branch 'origin/${targetEnv}' into ${targetEnv}`,
        `origin/${targetEnv}`
      ],
      6e4
    );
    return { alreadyMerged: false, mergedRemote: true };
  } catch (mergeErr) {
    const mergingAfter = Boolean(gdAbs && existsSync2(join2(gdAbs, "MERGE_HEAD")));
    if (mergingAfter) {
      const err = new Error(
        `远端 origin/${targetEnv} 在解冲突期间有新提交，自动拉取合并时产生新冲突，请点击「AI 解决冲突」后再推送`
      );
      err.isNewConflict = true;
      throw err;
    }
    throw mergeErr;
  }
}
async function pushConflictWorktreeWithMrFallback(wtPath, targetEnv) {
  const MAX_SYNC_RETRIES = 2;
  let syncedRemote = false;
  const runProtectedMrFallback = async () => {
    const preSync = await syncConflictWorktreeWithRemote(wtPath, targetEnv).catch((syncErr) => {
      if (syncErr?.isNewConflict) throw syncErr;
      return { alreadyMerged: false, mergedRemote: false };
    });
    if (preSync.alreadyMerged) {
      return { ok: true, alreadyMerged: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
    }
    if (preSync.mergedRemote) syncedRemote = true;
    const tempBranch = basename(wtPath) || `resolve-${targetEnv}-${Date.now()}`;
    const canForceTemp = tempBranch !== targetEnv && !PROTECTED_REMOTE_BRANCHES.has(tempBranch);
    const pushTempArgs = canForceTemp ? ["push", "--force", "origin", `HEAD:refs/heads/${tempBranch}`] : ["push", "origin", `HEAD:refs/heads/${tempBranch}`];
    await runGit(wtPath, pushTempArgs, 6e4);
    const meta = await readWorktreeConflictMeta(wtPath).catch(() => null);
    const mrTitle = meta?.sourceBranch ? `Merge branch '${meta.sourceBranch}' into ${targetEnv}` : `Merge ${tempBranch} into ${targetEnv}`;
    const glabRes = await tryAutoCreateAndMergeGlabMr(wtPath, tempBranch, targetEnv, mrTitle).catch((e) => ({
      created: false,
      merged: false,
      mrUrl: "",
      mrIid: "",
      error: String(e?.message || "")
    }));
    if (glabRes.merged) {
      return {
        ok: true,
        usedMrFallback: true,
        mrCreated: true,
        mrMerged: true,
        mrIid: glabRes.mrIid,
        mrUrl: glabRes.mrUrl,
        tempBranch,
        syncedRemote,
        targetEnv,
        needsBackgroundFetchPrune: true
      };
    }
    const mrUrl = glabRes.mrUrl || await buildGitLabMrNewUrl(wtPath, tempBranch, targetEnv);
    return {
      ok: true,
      usedMrFallback: true,
      mrCreated: glabRes.created,
      mrMerged: false,
      mrIid: glabRes.mrIid,
      mrError: String(glabRes.error || "").split(/\r?\n/)[0].slice(0, 140),
      tempBranch,
      syncedRemote,
      targetEnv,
      mrUrl
    };
  };
  if (isKnownProtectedBranch(wtPath, targetEnv)) {
    return await runProtectedMrFallback();
  }
  for (let attempt = 0; attempt <= MAX_SYNC_RETRIES; attempt += 1) {
    try {
      await runGit(wtPath, ["push", "origin", `HEAD:refs/heads/${targetEnv}`], 6e4);
      return { ok: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
    } catch (pushErr) {
      const rawMsg = String(pushErr?.message || "");
      if (/fetch first|non-fast-forward|Updates were rejected/i.test(rawMsg)) {
        const syncRes = await syncConflictWorktreeWithRemote(wtPath, targetEnv);
        if (syncRes.alreadyMerged) {
          return { ok: true, alreadyMerged: true, usedMrFallback: false, mrMerged: false, syncedRemote, targetEnv };
        }
        if (syncRes.mergedRemote && attempt < MAX_SYNC_RETRIES) {
          syncedRemote = true;
          continue;
        }
        throw pushErr;
      }
      if (!/not allowed to push code to protected branches/i.test(rawMsg)) {
        throw pushErr;
      }
      rememberProtectedBranch(wtPath, targetEnv);
      return await runProtectedMrFallback();
    }
  }
  throw new Error(`推送到 origin/${targetEnv} 失败：远端分支持续有新提交，请稍后重试`);
}
function resolvePushArgs(curState) {
  const up = String(curState.upstream || "");
  const upBranch = up.includes("/") ? up.split("/").slice(1).join("/") : up;
  const curInfo = (curState.localBranches || []).find((b) => b.name === curState.currentBranch);
  const isGone = Boolean(curInfo?.gone);
  const needsPublish = !up || isGone || upBranch !== curState.currentBranch;
  return {
    needsPublish,
    args: needsPublish ? ["push", "-u", "origin", curState.currentBranch] : ["push"]
  };
}
function stripAnsi(s) {
  return String(s || "").replace(/\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g, "").replace(/\x1B\[[0-9;]*[a-zA-Z]/g, "");
}
function appendOutputWithCarriageReturn(prev, rawChunk) {
  const normalized = stripAnsi(rawChunk).replace(/\r\n/g, "\n");
  if (!normalized.includes("\r")) {
    return prev + normalized;
  }
  let out = prev;
  const parts = normalized.split("\r");
  out += parts[0];
  for (let i = 1; i < parts.length; i += 1) {
    const seg = parts[i];
    if (seg === "" && i === parts.length - 1) continue;
    const lastNl = out.lastIndexOf("\n");
    const prefix = lastNl >= 0 ? out.slice(0, lastNl + 1) : "";
    out = prefix + seg;
  }
  return out;
}
function resolveJenkinsMeta(repoRoot, scriptPath, env) {
  const cleanEnv = String(env || "").trim();
  const scriptRoot = scriptPath ? resolve2(dirname2(scriptPath), "..") : "";
  const mainRepoRoot = repoRoot ? inferMainRepoFromWorktreePath(repoRoot) : "";
  const homeDir = homedir2();
  const cfgCandidates = [...new Set([
    scriptRoot ? join2(scriptRoot, ".jenkins.local.json") : "",
    repoRoot ? join2(repoRoot, ".jenkins.local.json") : "",
    mainRepoRoot ? join2(mainRepoRoot, ".jenkins.local.json") : "",
    homeDir ? join2(homeDir, ".jenkins.local.json") : ""
  ].filter(Boolean))];
  let cfg = null;
  for (const p of cfgCandidates) {
    if (!existsSync2(p)) continue;
    try {
      const raw = readFileSync2(p, "utf-8").replace(/^\uFEFF/, "");
      const parsed = JSON.parse(raw);
      if (parsed && (parsed.token || parsed.apiToken)) {
        cfg = parsed;
        break;
      }
    } catch {
    }
  }
  let scriptContent = "";
  if (scriptPath && existsSync2(scriptPath)) {
    try {
      scriptContent = readFileSync2(scriptPath, "utf-8").replace(/^\uFEFF/, "");
    } catch {
    }
  }
  let host = String(cfg?.host || "").trim().replace(/\/+$/, "");
  if (!host && scriptContent) {
    const hm = scriptContent.match(/JENKINS_DEFAULT_HOST\s*=\s*['"]([^'"]+)['"]/);
    if (hm) host = hm[1].trim().replace(/\/+$/, "");
  }
  const escEnv = cleanEnv.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  let jobName = "";
  let viewName = "";
  let webUrl = "";
  const customJob = cfg?.jobMap?.[cleanEnv];
  if (customJob) {
    const jm = String(customJob).match(/\/job\/([^/]+)/);
    jobName = jm ? jm[1] : String(customJob).replace(/^\/+|\/+$/g, "");
  }
  if (scriptContent && cleanEnv) {
    const specMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bname\\s*:\\s*['"]([^'"]+)['"]`));
    if (!jobName && specMatch) jobName = specMatch[1].trim();
    const viewMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bview\\s*:\\s*['"]([^'"]+)['"]`));
    if (viewMatch) viewName = viewMatch[1].trim();
    const webMatch = scriptContent.match(new RegExp(`\\b${escEnv}\\s*:\\s*\\{[\\s\\S]{0,450}?\\bwebUrl\\s*:\\s*['"]([^'"]+)['"]`));
    if (webMatch) webUrl = webMatch[1].trim();
  }
  if (!webUrl && host && jobName) {
    webUrl = viewName ? `${host}/view/${encodeURIComponent(viewName)}/job/${encodeURIComponent(jobName)}/` : `${host}/job/${encodeURIComponent(jobName)}/`;
  }
  if (!cfg) {
    return { ok: false, error: "未找到本地 Jenkins 凭据 (.jenkins.local.json)", partial: { host, jobName, viewName, webUrl } };
  }
  if (!host) {
    return { ok: false, error: "未配置 Jenkins 服务地址 (host)", partial: { host, jobName, viewName, webUrl } };
  }
  const username = String(cfg.username || "").replace(/[\r\n]+/g, "").trim();
  const token = String(cfg.token || cfg.apiToken || "").replace(/[\r\n]+/g, "").trim();
  if (!username || !token) {
    return { ok: false, error: "Jenkins 凭据缺少 username 或 token", partial: { host, jobName, viewName, webUrl } };
  }
  return { ok: true, meta: { host, username, token, jobName, viewName, webUrl } };
}
function resolveJenkinsWebUrl(repoRoot, scriptPath, env, buildNumber) {
  const res = resolveJenkinsMeta(repoRoot, scriptPath, env);
  const info = res.ok ? res.meta : res.partial;
  if (!info) return "";
  const num = String(buildNumber || "").trim();
  if (num && info.webUrl) {
    return `${info.webUrl.replace(/\/+$/, "")}/${encodeURIComponent(num)}/`;
  }
  if (num && info.host && info.jobName) {
    return info.viewName ? `${info.host}/view/${encodeURIComponent(info.viewName)}/job/${encodeURIComponent(info.jobName)}/${encodeURIComponent(num)}/` : `${info.host}/job/${encodeURIComponent(info.jobName)}/${encodeURIComponent(num)}/`;
  }
  return info.webUrl || "";
}
function parseJenkinsBuildsFromJob(job) {
  const text = String(job?.output || "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const states = /* @__PURE__ */ new Map();
  const triggerStartRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\./g;
  let m;
  while ((m = triggerStartRe.exec(text)) !== null) {
    const env = (m[1] || "").trim();
    if (env && !states.has(env)) {
      states.set(env, { state: "queued", detail: "正在触发构建…" });
    }
  }
  const queuedRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\.\s*✅\s*已进入构建队列(?:\s*\(#(\d+)\))?[^\n]*/g;
  while ((m = queuedRe.exec(text)) !== null) {
    const env = (m[1] || "").trim();
    const queueId = (m[2] || "").trim() || void 0;
    if (env) {
      states.set(env, {
        state: "queued",
        detail: queueId ? `已进入构建队列 (#${queueId})` : "已进入构建队列",
        queueId
      });
    }
  }
  const triggerErrRe = /正在触发\s*\[([^\]]+)\](?:\s*\([^)]*\))?\s*构建\.\.\.\s*❌\s*触发失败([^\n]*)/g;
  while ((m = triggerErrRe.exec(text)) !== null) {
    const env = (m[1] || "").trim();
    if (env) {
      states.set(env, { state: "error", detail: `触发失败${(m[2] || "").trim()}` });
    }
  }
  const statusRe = /\[([^\]\n:]+):\s*(排队中|正在构建|构建成功|构建失败|排队已取消|触发失败)([^\]\n]*)\]/g;
  while ((m = statusRe.exec(text)) !== null) {
    const env = (m[1] || "").trim();
    const kw = (m[2] || "").trim();
    const tail = (m[3] || "").trim();
    if (!env) continue;
    let state = "building";
    let detail = `${kw}${tail ? ` ${tail}` : ""}`;
    if (kw === "排队中") {
      state = "queued";
    } else if (kw === "正在构建") {
      state = "building";
    } else if (kw === "构建成功") {
      state = "success";
    } else if (kw === "排队已取消") {
      state = "aborted";
      detail = "排队已取消";
    } else if (kw === "构建失败" && /\bABORTED\b/i.test(tail)) {
      state = "aborted";
      const cleanTail = tail.replace(/ABORTED\s*,?\s*/i, "").trim();
      detail = `构建已终止${cleanTail ? ` ${cleanTail}` : ""}`;
    } else {
      state = "error";
    }
    const prev = states.get(env);
    const numMatch = tail.match(/#(\d+)/);
    const buildNumber = numMatch ? numMatch[1] : prev?.buildNumber;
    states.set(env, {
      state,
      detail,
      queueId: prev?.queueId,
      buildNumber
    });
  }
  const dismissed = job?.dismissedJenkinsEnvs instanceof Set ? job.dismissedJenkinsEnvs : /* @__PURE__ */ new Set();
  const list = [];
  for (const [env, info] of states.entries()) {
    if (dismissed.has(env)) continue;
    let finalState = info.state;
    let finalDetail = info.detail;
    const isOngoing = info.state === "queued" || info.state === "building";
    if (isOngoing && !job.running) {
      if (job.jenkinsTimedOut) {
        finalState = "timeout";
        finalDetail = info.buildNumber ? `监控超时 (#${info.buildNumber})，请前往 Jenkins 查看进度` : "监控超时，请前往 Jenkins 查看进度";
      } else if (/已跳过终端实时监控/.test(text)) {
        finalState = "timeout";
        finalDetail = info.buildNumber ? `已转后台 (#${info.buildNumber})，请前往 Jenkins 查看进度` : "已转后台，请前往 Jenkins 查看进度";
      }
    }
    const url = resolveJenkinsWebUrl(job.repoRoot, job.scriptPath, env, info.buildNumber);
    list.push({
      id: `${job.id}:${env}`,
      jobId: job.id,
      repoRoot: job.repoRoot,
      env,
      state: finalState,
      detail: finalDetail,
      queueId: info.queueId,
      buildNumber: info.buildNumber,
      url: url || void 0,
      startedAt: Number(job.jenkinsStartedAt || job.startedAt || Date.now()),
      finishedAt: job.running ? void 0 : Number(job.finishedAt || Date.now()),
      active: Boolean(job.running && (finalState === "queued" || finalState === "building"))
    });
  }
  return list;
}
function getJenkinsBuildsForRepo(repoRoot) {
  const norm = resolve2(String(repoRoot || "")).toLowerCase();
  const mainNorm = resolve2(inferMainRepoFromWorktreePath(repoRoot) || repoRoot).toLowerCase();
  const result = [];
  for (const job of mrJobs.values()) {
    if (!job.inJenkinsPhase) continue;
    const jNorm = resolve2(String(job.repoRoot || "")).toLowerCase();
    const jMain = resolve2(inferMainRepoFromWorktreePath(job.repoRoot) || job.repoRoot).toLowerCase();
    if (jNorm !== norm && jMain !== mainNorm) continue;
    result.push(...parseJenkinsBuildsFromJob(job));
  }
  result.sort((a, b) => Number(b.active) - Number(a.active) || b.startedAt - a.startedAt);
  return result;
}
function dismissJenkinsBuild(jobId, env) {
  const job = mrJobs.get(String(jobId || ""));
  if (!job) return false;
  if (!(job.dismissedJenkinsEnvs instanceof Set)) {
    job.dismissedJenkinsEnvs = /* @__PURE__ */ new Set();
  }
  if (env) {
    job.dismissedJenkinsEnvs.add(String(env).trim());
    return true;
  }
  return false;
}
var mrJobs = /* @__PURE__ */ new Map();
var nextMrJobId = 1;
var MR_PHASE_TIMEOUT_MS = 18e4;
var JENKINS_WATCH_TIMEOUT_MS = 3e5;
function spawnMrJob({
  repoRoot,
  scriptPath,
  pkg,
  sourceBranch,
  targets,
  autoMerge,
  toMaster,
  jenkins,
  title,
  onFinish
}) {
  const scriptArgs = [
    scriptPath,
    "--pkg",
    pkg,
    "--targets",
    targets.join(","),
    autoMerge !== false ? "--auto-merge" : "--no-merge",
    toMaster ? "--to-master" : "--no-master"
  ];
  if (sourceBranch) scriptArgs.push("--source", sourceBranch);
  if (!jenkins) scriptArgs.push("--no-jenkins");
  if (title) scriptArgs.push("--title", title);
  const args = process.platform === "win32" && existsSync2(WIN_HIDE_PRELOAD_PATH) ? ["-r", WIN_HIDE_PRELOAD_PATH, ...scriptArgs] : scriptArgs;
  const jobId = `mr_${Date.now()}_${nextMrJobId++}`;
  const job = {
    id: jobId,
    repoRoot,
    scriptPath,
    running: true,
    code: null,
    output: "",
    waitingConflictChoice: false,
    waitingJenkinsChoice: false,
    jenkinsChoices: [],
    pendingPrompt: "",
    promptTimer: null,
    child: null,
    timer: null,
    inJenkinsPhase: false,
    mrPhaseDone: false,
    jenkinsTimedOut: false,
    startedAt: Date.now(),
    jenkinsStartedAt: 0,
    finishedAt: 0,
    dismissedJenkinsEnvs: /* @__PURE__ */ new Set()
  };
  const child = spawn2(process.execPath, args, {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    env: {
      ...process.env,
      PATH: buildExtraPath(),
      FORCE_COLOR: "0",
      NO_COLOR: "1"
    }
  });
  job.child = child;
  const answeredPrompts = /* @__PURE__ */ new Set();
  let finishNotified = false;
  const notifyFinish = () => {
    if (finishNotified) return;
    finishNotified = true;
    try {
      onFinish?.(jobId);
    } catch {
    }
  };
  const clearPromptState = () => {
    clearTimeout(job.promptTimer);
    job.promptTimer = null;
    job.pendingPrompt = "";
    job.waitingConflictChoice = false;
    job.waitingJenkinsChoice = false;
    job.jenkinsChoices = [];
  };
  const enterJenkinsPhaseIfNeeded = () => {
    if (job.inJenkinsPhase) return;
    if (/正在触发\s*\[[^\]]+\](?:\s*\([^)]*\))?\s*构建\.\.\.|Jenkins 实时构建监控/.test(job.output)) {
      job.inJenkinsPhase = true;
      job.mrPhaseDone = true;
      job.jenkinsStartedAt = Date.now();
      clearTimeout(job.timer);
      job.timer = setTimeout(() => {
        if (!job.running) return;
        job.jenkinsTimedOut = true;
        const builds = parseJenkinsBuildsFromJob(job);
        const ongoing = builds.filter((b) => b.state === "queued" || b.state === "building" || b.state === "timeout");
        const linkLines = ongoing.filter((b) => b.url).map((b) => `   • ${b.env}${b.buildNumber ? ` #${b.buildNumber}` : ""}: ${b.url}`);
        job.output += `
⏳ Jenkins 构建监控已超过 ${Math.round(JENKINS_WATCH_TIMEOUT_MS / 6e4)} 分钟，Jenkins 仍在服务器后台继续构建，请前往 Jenkins 页面查看进度${linkLines.length ? `：
${linkLines.join("\n")}` : ""}
`;
        killChildTree(child);
        job.running = false;
        job.code = 0;
        job.finishedAt = Date.now();
        clearPromptState();
        notifyFinish();
      }, JENKINS_WATCH_TIMEOUT_MS);
    }
  };
  const append = (chunk) => {
    job.output = appendOutputWithCarriageReturn(job.output, chunk.toString("utf-8"));
    if (job.output.length > 2e5) {
      job.output = job.output.slice(-18e4);
    }
    clearPromptState();
    enterJenkinsPhaseIfNeeded();
    const tail = job.output.slice(-300);
    if (!answeredPrompts.has("title") && /请输入 MR 标题[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add("title");
      try {
        child.stdin.write(`${title || ""}
`);
      } catch {
      }
      return;
    }
    if (!answeredPrompts.has("desc") && /请输入 MR 描述[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add("desc");
      try {
        child.stdin.write("\n");
      } catch {
      }
      return;
    }
    const lastNewline = job.output.lastIndexOf("\n");
    const lastLine = (lastNewline >= 0 ? job.output.slice(lastNewline + 1) : job.output).trim();
    if (jenkins && !answeredPrompts.has("jenkins") && /请选择需要构建的环境[^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add("jenkins");
      const secIdx = job.output.lastIndexOf("已就绪构建环境:");
      const section = secIdx >= 0 ? job.output.slice(secIdx) : job.output.slice(-1500);
      const choices = [];
      for (const m of section.matchAll(/^\s*\[(\d+)\]\s+([a-zA-Z0-9_-]+)/gm)) {
        choices.push({ index: m[1], env: m[2] });
      }
      job.waitingJenkinsChoice = true;
      job.jenkinsChoices = choices;
      job.pendingPrompt = lastLine || "请选择需要构建的环境 [勾选分支/跳过构建]:";
      return;
    }
    if (!answeredPrompts.has("conflict") && /是否需要关闭冲突 MR[？?][^\n]*:\s*$/.test(tail)) {
      answeredPrompts.add("conflict");
      job.waitingConflictChoice = true;
      job.pendingPrompt = lastLine || "是否需要关闭冲突 MR？[输入序号/直接回车跳过关闭]:";
      return;
    }
    if (lastLine && /[:：?？]$/.test(lastLine) && /(输入|选择|回车|是否|Token|用户名|密码|序号)/i.test(lastLine)) {
      job.promptTimer = setTimeout(() => {
        if (!job.running) return;
        job.pendingPrompt = lastLine;
      }, 150);
    }
  };
  child.stdout.on("data", append);
  child.stderr.on("data", append);
  child.on("error", (err) => {
    job.output += `
❌ 启动失败: ${err.message}
`;
    job.running = false;
    job.code = -1;
    job.finishedAt = Date.now();
    clearPromptState();
    clearTimeout(job.timer);
    notifyFinish();
  });
  child.on("close", (code) => {
    if (!job.jenkinsTimedOut) {
      job.running = false;
      job.code = code ?? 0;
      job.finishedAt = Date.now();
    }
    clearPromptState();
    clearTimeout(job.timer);
    notifyFinish();
  });
  job.timer = setTimeout(() => {
    if (!job.running) return;
    job.output += "\n[超时] 脚本运行超过 180 秒已终止\n";
    killChildTree(child);
    job.running = false;
    job.code = -1;
    job.finishedAt = Date.now();
    notifyFinish();
  }, MR_PHASE_TIMEOUT_MS);
  mrJobs.set(jobId, job);
  if (mrJobs.size > 20) {
    for (const [k, v] of mrJobs.entries()) {
      if (!v.running) {
        mrJobs.delete(k);
        if (mrJobs.size <= 20) break;
      }
    }
  }
  return job;
}
async function stopJenkinsBuild({
  repoRoot,
  scriptPath,
  env,
  queueId,
  buildNumber
}) {
  const cleanEnv = String(env || "").trim();
  if (!cleanEnv) return { ok: false, error: "未指定环境名称" };
  const metaRes = resolveJenkinsMeta(repoRoot, scriptPath, cleanEnv);
  if (!metaRes.ok || !metaRes.meta) {
    return { ok: false, error: metaRes.error || "未能解析 Jenkins 配置" };
  }
  const { host, username, token, jobName, viewName } = metaRes.meta;
  const authHeader = `Basic ${Buffer.from(`${username}:${token}`).toString("base64")}`;
  const baseHeaders = { Authorization: authHeader };
  try {
    const crumbRes = await fetch(`${host}/crumbIssuer/api/json`, {
      method: "GET",
      headers: { Authorization: authHeader },
      signal: AbortSignal.timeout(6e3)
    });
    if (crumbRes.ok) {
      const crumbData = await crumbRes.json().catch(() => null);
      if (crumbData?.crumbRequestField && crumbData?.crumb) {
        baseHeaders[crumbData.crumbRequestField] = crumbData.crumb;
      }
    }
  } catch {
  }
  const postStopBuild = async (num) => {
    if (!jobName) return { ok: false, status: 0, error: `未能解析环境 [${cleanEnv}] 对应的 Jenkins 任务名` };
    const paths = [
      ...viewName ? [`/view/${encodeURIComponent(viewName)}/job/${encodeURIComponent(jobName)}/${encodeURIComponent(num)}/stop`] : [],
      `/job/${encodeURIComponent(jobName)}/${encodeURIComponent(num)}/stop`
    ];
    let lastStatus = 0;
    let lastErr = "";
    for (const p of paths) {
      try {
        const res = await fetch(`${host}${p}`, {
          method: "POST",
          headers: baseHeaders,
          redirect: "manual",
          signal: AbortSignal.timeout(8e3)
        });
        lastStatus = res.status;
        if (res.status === 200 || res.status === 201 || res.status === 204 || res.status === 302) {
          return { ok: true, status: res.status };
        }
        if (res.status !== 404) {
          lastErr = `HTTP ${res.status}`;
          break;
        }
      } catch (e) {
        lastErr = e?.message || "网络请求失败";
      }
    }
    return { ok: false, status: lastStatus, error: lastErr || `HTTP ${lastStatus || "ERR"}` };
  };
  const bNum = String(buildNumber || "").trim();
  const qId = String(queueId || "").trim();
  if (bNum) {
    const r = await postStopBuild(bNum);
    return r.ok ? { ok: true, mode: "build", target: `#${bNum}` } : { ok: false, error: `终止构建 #${bNum} 失败：${r.error}` };
  }
  if (qId) {
    try {
      const qRes = await fetch(`${host}/queue/cancelItem?id=${encodeURIComponent(qId)}`, {
        method: "POST",
        headers: baseHeaders,
        redirect: "manual",
        signal: AbortSignal.timeout(8e3)
      });
      if (qRes.status === 200 || qRes.status === 204 || qRes.status === 302) {
        return { ok: true, mode: "queue", target: `队列 #${qId}` };
      }
      const infoRes = await fetch(`${host}/queue/item/${encodeURIComponent(qId)}/api/json`, {
        method: "GET",
        headers: { Authorization: authHeader },
        signal: AbortSignal.timeout(6e3)
      });
      if (infoRes.ok) {
        const info = await infoRes.json().catch(() => null);
        if (info?.cancelled) {
          return { ok: true, mode: "queue", target: `队列 #${qId}` };
        }
        if (info?.executable?.number) {
          const num = String(info.executable.number);
          const r = await postStopBuild(num);
          return r.ok ? { ok: true, mode: "build", target: `#${num}` } : { ok: false, error: `终止构建 #${num} 失败：${r.error}` };
        }
      }
      return { ok: false, error: `取消队列 #${qId} 失败：HTTP ${qRes.status}` };
    } catch (e) {
      return { ok: false, error: `取消队列 #${qId} 失败：${e?.message || "网络异常"}` };
    }
  }
  return { ok: false, error: `尚未获取到 [${cleanEnv}] 的队列号或构建编号，请稍后再试` };
}
var mrCheckFetchInFlight = /* @__PURE__ */ new Map();
var mrCheckFetchQueue = /* @__PURE__ */ new Map();
function runSerializedRepoFetch(commonDirKey, fn) {
  const prev = mrCheckFetchQueue.get(commonDirKey) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.finally(() => {
    if (mrCheckFetchQueue.get(commonDirKey) === tail) {
      mrCheckFetchQueue.delete(commonDirKey);
    }
  });
  mrCheckFetchQueue.set(commonDirKey, tail);
  return next;
}

// src/server/worktree/session.ts
import { randomUUID } from "node:crypto";
import http from "node:http";
import { existsSync as existsSync3 } from "node:fs";
import { basename as basename2, dirname as dirname3, resolve as resolve3 } from "node:path";
import { pathToFileURL } from "node:url";
var PROJECTS_CACHE_TTL_MS = 12e4;
var WORKSPACE_SESSION_CACHE_TTL_MS = 10 * 60 * 1e3;
var WORKSPACE_SESSION_VERIFY_AGE_MS = 45e3;
var PREWARM_COOLDOWN_MS = 9e4;
var projectsCache = { ts: 0, projects: [] };
var projectRecordCache = /* @__PURE__ */ new Map();
var workspaceSessionCache = /* @__PURE__ */ new Map();
var workspaceSessionInflight = /* @__PURE__ */ new Map();
var prewarmAttemptedAt = /* @__PURE__ */ new Map();
var listProjectsInflight = null;
var prewarmTimer = null;
var prewarmRunning = false;
var lsHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 3e4,
  maxSockets: 6,
  scheduling: "lifo"
});
var lsPreferredHost = null;
function invalidateProjectsCache() {
  projectsCache = { ts: 0, projects: [] };
}
function invalidateWorkspaceSessionCache(wtPath = "") {
  if (!wtPath) {
    workspaceSessionCache.clear();
    prewarmAttemptedAt.clear();
    return;
  }
  const k = wtPathKey(wtPath);
  workspaceSessionCache.delete(k);
  prewarmAttemptedAt.delete(k);
}
function parseLsEndpoint(lsAddr) {
  const raw = String(lsAddr || "").trim();
  const hasProto = /^https?:\/\//i.test(raw);
  const u = new URL(hasProto ? raw : `http://${raw}`);
  return {
    protocol: u.protocol,
    hostname: u.hostname.replace(/^\[|\]$/g, ""),
    port: u.port ? Number(u.port) : u.protocol === "https:" ? 443 : 80,
    hostHeader: u.host
  };
}
function postLsHttpJson(hostname, port, hostHeader, reqPath, csrf, bodyStr, timeoutMs = 15e3) {
  return new Promise((resolvePromise, rejectPromise) => {
    const bodyBuf = Buffer.from(bodyStr, "utf-8");
    const req = http.request(
      {
        hostname,
        port,
        path: reqPath,
        method: "POST",
        agent: lsHttpAgent,
        family: hostname === "127.0.0.1" ? 4 : void 0,
        timeout: timeoutMs,
        headers: {
          Host: hostHeader,
          "Content-Type": "application/json",
          "Content-Length": bodyBuf.length,
          "Connect-Protocol-Version": "1",
          "x-antigravity-csrf-token": csrf
        }
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          const status = res.statusCode || 0;
          resolvePromise({
            status,
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString("utf-8")
          });
        });
        res.on("error", rejectPromise);
      }
    );
    req.on("timeout", () => {
      req.destroy(new Error(`Antigravity 接口超时 (${timeoutMs}ms)`));
    });
    req.on("error", rejectPromise);
    req.end(bodyBuf);
  });
}
async function listProjectsCached(force = false) {
  const now = Date.now();
  if (!force && projectsCache.projects.length && now - projectsCache.ts < PROJECTS_CACHE_TTL_MS) {
    return projectsCache.projects;
  }
  if (!force && listProjectsInflight) {
    return listProjectsInflight;
  }
  const run = (async () => {
    const { projectIds = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ListProjects", {});
    const validIds = projectIds.filter((id) => id && id !== "default-cli-project" && id !== "outside-of-project");
    const validSet = new Set(validIds);
    for (const id of projectRecordCache.keys()) {
      if (!validSet.has(id)) projectRecordCache.delete(id);
    }
    const missingIds = force ? validIds : validIds.filter((id) => !projectRecordCache.has(id));
    if (missingIds.length) {
      const res = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ReadProjects", { ids: missingIds });
      const fetched = Array.isArray(res?.projects) ? res.projects : [];
      for (const p of fetched) {
        if (p?.id) projectRecordCache.set(p.id, p);
      }
    }
    const projects = validIds.map((id) => projectRecordCache.get(id)).filter(Boolean);
    projectsCache = { ts: Date.now(), projects };
    return projects;
  })();
  listProjectsInflight = run;
  try {
    return await run;
  } finally {
    if (listProjectsInflight === run) listProjectsInflight = null;
  }
}
async function callAntigravityLs(methodPath, payload = {}) {
  const lsAddr = process.env.ANTIGRAVITY_LS_ADDRESS;
  const csrf = process.env.ANTIGRAVITY_CSRF_TOKEN;
  if (!lsAddr || !csrf) {
    throw new Error("未检测到 Antigravity 服务环境");
  }
  const cleanMethod = methodPath.replace(/^\/+/, "");
  const bodyStr = JSON.stringify(payload);
  const endpoint = parseLsEndpoint(lsAddr);
  let resp;
  if (endpoint.protocol === "https:") {
    const url = `${endpoint.protocol}//${endpoint.hostHeader}/${cleanMethod}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrf
      },
      body: bodyStr
    });
    resp = { status: res.status, ok: res.ok, text: await res.text() };
  } else {
    const reqPath = `/${cleanMethod}`;
    const isLocalhost = endpoint.hostname.toLowerCase() === "localhost";
    const targetHost = lsPreferredHost || (isLocalhost ? "127.0.0.1" : endpoint.hostname);
    try {
      resp = await postLsHttpJson(targetHost, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
      if (!lsPreferredHost) lsPreferredHost = targetHost;
    } catch (err) {
      if (err?.code === "ECONNRESET" || err?.code === "EPIPE") {
        resp = await postLsHttpJson(targetHost, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
      } else if (!lsPreferredHost && isLocalhost && targetHost === "127.0.0.1" && ["ECONNREFUSED", "EHOSTUNREACH", "ENETUNREACH", "EADDRNOTAVAIL"].includes(err?.code)) {
        resp = await postLsHttpJson(endpoint.hostname, endpoint.port, endpoint.hostHeader, reqPath, csrf, bodyStr);
        lsPreferredHost = endpoint.hostname;
      } else {
        throw err;
      }
    }
  }
  let json = null;
  try {
    json = JSON.parse(resp.text);
  } catch {
    throw new Error(`Antigravity 接口返回异常 (${resp.status})`);
  }
  if (!resp.ok) {
    throw new Error(json?.message || `Antigravity 接口报错 (${resp.status})`);
  }
  if (/CreateProject$/.test(cleanMethod)) {
    const createdProj = json?.project || payload?.project;
    if (createdProj?.id) {
      projectRecordCache.set(createdProj.id, createdProj);
      if (projectsCache.ts > 0) {
        const nextList = projectsCache.projects.filter((p) => p?.id !== createdProj.id);
        nextList.push(createdProj);
        projectsCache = { ts: projectsCache.ts, projects: nextList };
      }
    } else {
      invalidateProjectsCache();
    }
  } else if (/UpdateProject$/.test(cleanMethod)) {
    const updatedProj = json?.project || payload?.project;
    if (updatedProj?.id) {
      const prev = projectRecordCache.get(updatedProj.id) || {};
      const merged = { ...prev, ...updatedProj };
      projectRecordCache.set(updatedProj.id, merged);
      if (projectsCache.projects.length) {
        projectsCache = {
          ts: projectsCache.ts,
          projects: projectsCache.projects.map((p) => p?.id === merged.id ? merged : p)
        };
      }
    }
  } else if (/DeleteProject$/.test(cleanMethod)) {
    const delId = payload?.id || payload?.projectId || "";
    if (delId) {
      projectRecordCache.delete(delId);
      if (projectsCache.projects.length) {
        projectsCache = {
          ts: projectsCache.ts,
          projects: projectsCache.projects.filter((p) => p?.id !== delId)
        };
      }
    } else {
      invalidateProjectsCache();
    }
  }
  return json;
}
function isWorktreePathPattern(p) {
  return /[/\\][^/\\]+-worktrees[/\\][^/\\]+[/\\]?$/.test(String(p || ""));
}
var subWorktreeNameGuardTimers = /* @__PURE__ */ new Map();
function scheduleSubWorktreeProjectNameGuard(projectId, expectedProjName) {
  if (!projectId || !expectedProjName) return;
  const prevTimers = subWorktreeNameGuardTimers.get(projectId);
  if (Array.isArray(prevTimers)) {
    prevTimers.forEach((t) => clearTimeout(t));
  }
  const timers = [3e3, 8e3].map((delayMs) => {
    const timer = setTimeout(async () => {
      try {
        const { projects = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ReadProjects", { ids: [projectId] });
        const proj = projects.find((p) => p?.id === projectId);
        if (!proj) return;
        projectRecordCache.set(projectId, proj);
        const curName = String(proj.name || "").trim();
        if (!/^(?:🌿|⚡)/.test(curName)) {
          await callAntigravityLs("exa.language_server_pb.LanguageServerService/UpdateProject", {
            project: {
              id: proj.id,
              name: expectedProjName,
              projectResources: proj.projectResources
            }
          }).catch(() => {
          });
        }
      } catch {
      }
    }, delayMs);
    if (typeof timer.unref === "function") timer.unref();
    return timer;
  });
  subWorktreeNameGuardTimers.set(projectId, timers);
}
function findMatchingProjectForPath(projects, targetAbs) {
  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    for (const r of resources) {
      const uri = r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || "";
      if (!uri) continue;
      try {
        if (samePath(uriToPath(uri), targetAbs)) {
          return proj;
        }
      } catch {
      }
    }
  }
  return null;
}
function verifyCachedSessionInBackground(sessKey, cachedSess) {
  if (!cachedSess?.projectId || !cachedSess?.conversationId) return;
  callAntigravityLs("product.v1.ConversationService/ListConversations", {
    projectId: cachedSess.projectId,
    pageSize: 5,
    includeArchived: false
  }).then((listRes) => {
    const existing = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
    const cur = workspaceSessionCache.get(sessKey);
    if (!cur || cur.projectId !== cachedSess.projectId) return;
    if (existing.some((c) => c?.id === cur.conversationId)) {
      workspaceSessionCache.set(sessKey, { ...cur, ts: Date.now() });
    } else if (existing[0]?.id) {
      workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId: cur.projectId, conversationId: existing[0].id });
    } else {
      workspaceSessionCache.delete(sessKey);
    }
  }).catch(() => {
  });
}
function schedulePrewarmWorktreeSessions(worktrees) {
  if (!Array.isArray(worktrees) || worktrees.length < 2) return;
  if (!process.env.ANTIGRAVITY_LS_ADDRESS || !process.env.ANTIGRAVITY_CSRF_TOKEN) return;
  const targets = worktrees.filter((w) => w?.exists && w?.path).sort((a, b) => Number(Boolean(a.isActive)) - Number(Boolean(b.isActive))).map((w) => resolve3(w.path));
  if (!targets.length) return;
  const now = Date.now();
  const needPrewarm = targets.filter((absPath) => {
    const key = wtPathKey(absPath);
    const cached = workspaceSessionCache.get(key);
    if (cached && now - cached.ts < WORKSPACE_SESSION_CACHE_TTL_MS && cached.conversationId) return false;
    const lastTry = prewarmAttemptedAt.get(key) || 0;
    return now - lastTry >= PREWARM_COOLDOWN_MS;
  });
  if (!needPrewarm.length) return;
  if (prewarmTimer) clearTimeout(prewarmTimer);
  prewarmTimer = setTimeout(async () => {
    prewarmTimer = null;
    if (prewarmRunning) return;
    prewarmRunning = true;
    try {
      const projects = await listProjectsCached(false);
      if (!projects.length) return;
      const tsNow = Date.now();
      for (const absPath of needPrewarm) {
        const key = wtPathKey(absPath);
        prewarmAttemptedAt.set(key, tsNow);
        const existingCache = workspaceSessionCache.get(key);
        if (existingCache && tsNow - existingCache.ts < WORKSPACE_SESSION_CACHE_TTL_MS && existingCache.conversationId) {
          continue;
        }
        const matchedProj = findMatchingProjectForPath(projects, absPath);
        if (!matchedProj?.id) continue;
        const listRes = await callAntigravityLs("product.v1.ConversationService/ListConversations", {
          projectId: matchedProj.id,
          pageSize: 1,
          includeArchived: false
        }).catch(() => ({ conversations: [] }));
        const convId = listRes?.conversations?.[0]?.id;
        if (convId) {
          workspaceSessionCache.set(key, { ts: Date.now(), projectId: matchedProj.id, conversationId: convId });
        }
      }
    } catch {
    } finally {
      prewarmRunning = false;
    }
  }, 350);
  if (typeof prewarmTimer.unref === "function") prewarmTimer.unref();
}
async function ensureConversationForWorkspace(wtPath, titleHint = "", forceNew = false, options = {}) {
  const targetAbs = resolve3(wtPath);
  const sessKey = wtPathKey(targetAbs);
  const bypassCache = Boolean(options.bypassCache);
  if (!forceNew && !bypassCache) {
    const cachedSess = workspaceSessionCache.get(sessKey);
    if (cachedSess && Date.now() - cachedSess.ts < WORKSPACE_SESSION_CACHE_TTL_MS && cachedSess.conversationId) {
      if (Date.now() - cachedSess.ts > WORKSPACE_SESSION_VERIFY_AGE_MS) {
        verifyCachedSessionInBackground(sessKey, cachedSess);
      }
      return { projectId: cachedSess.projectId, conversationId: cachedSess.conversationId, created: false, cached: true };
    }
    const inflight = workspaceSessionInflight.get(sessKey);
    if (inflight) return inflight;
  }
  const runLookup = async () => {
    const folderName = basename2(targetAbs);
    const parentName = basename2(dirname3(targetAbs));
    const cleanHint = String(titleHint || "").trim();
    const inferredMain = inferMainRepoFromWorktreePath(targetAbs);
    const isSubWt = options.isMain === false || Boolean(inferredMain) || isWorktreePathPattern(targetAbs);
    const repoTag = String(options.mainRepoName || (inferredMain ? basename2(inferredMain) : "")).trim();
    let expectedProjName = "";
    if (isSubWt) {
      const prefix = options.isConflict ? "⚡" : "🌿";
      const coreName = cleanHint && cleanHint !== folderName ? `${folderName} (${cleanHint})` : cleanHint || folderName;
      expectedProjName = repoTag && !coreName.includes(repoTag) ? `${prefix} ${coreName} · ${repoTag}` : `${prefix} ${coreName}`;
    } else {
      expectedProjName = `${parentName}/${folderName}`;
    }
    const projects = await listProjectsCached(bypassCache);
    let projectId = "";
    let justCreatedProject = false;
    const matchedProj = projects.length ? findMatchingProjectForPath(projects, targetAbs) : null;
    if (matchedProj?.id) {
      projectId = matchedProj.id;
      const curName = String(matchedProj.name || "").trim();
      const dupMatch = curName.match(/^(.+?)\s*\(\1\)$/);
      const missingWtBadge = isSubWt && !/^(?:🌿|⚡)/.test(curName);
      if (missingWtBadge || dupMatch) {
        const nextName = missingWtBadge ? expectedProjName : dupMatch[1].trim();
        callAntigravityLs("exa.language_server_pb.LanguageServerService/UpdateProject", {
          project: {
            id: matchedProj.id,
            name: nextName,
            projectResources: matchedProj.projectResources
          }
        }).catch(() => {
        });
      }
    }
    if (!projectId) {
      projectId = randomUUID();
      justCreatedProject = true;
      await callAntigravityLs("exa.language_server_pb.LanguageServerService/CreateProject", {
        project: {
          id: projectId,
          name: expectedProjName,
          projectResources: {
            resources: [
              {
                gitFolder: {
                  folderUri: pathToFileURL(targetAbs).href
                }
              }
            ]
          }
        }
      });
    }
    if (isSubWt) {
      scheduleSubWorktreeProjectNameGuard(projectId, expectedProjName);
    }
    let existing = [];
    if (!justCreatedProject) {
      const listRes = await callAntigravityLs("product.v1.ConversationService/ListConversations", {
        projectId,
        pageSize: forceNew ? 50 : 1,
        includeArchived: false
      }).catch(() => ({ conversations: [] }));
      existing = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
    }
    if (!forceNew && existing.length > 0 && existing[0]?.id) {
      workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId, conversationId: existing[0].id });
      return { projectId, conversationId: existing[0].id, created: false, cached: false };
    }
    const createPayload = { projectId };
    if (options.isConflict) {
      const rawTitle = String(titleHint || "").trim() || basename2(targetAbs);
      const baseTitle = !/^(?:🌿|⚡)/.test(rawTitle) ? `⚡ ${rawTitle}` : rawTitle;
      const existingTitles = new Set(existing.map((c) => String(c?.annotations?.title || "").trim()).filter(Boolean));
      let finalTitle = baseTitle;
      if (existingTitles.has(finalTitle)) {
        let seq = 2;
        while (existingTitles.has(`${baseTitle} #${seq}`)) seq += 1;
        finalTitle = `${baseTitle} #${seq}`;
      }
      createPayload.title = finalTitle;
    }
    let zentaoPrompted = false;
    let zentaoItem = null;
    if (!options.isConflict && typeof options.resolveInitialPrompt === "function") {
      const promptMeta = await options.resolveInitialPrompt().catch(() => null);
      if (promptMeta?.prompt) {
        createPayload.prompt = [{ text: promptMeta.prompt }];
        createPayload.model = "pro";
        createPayload.tags = ["zentao"];
        if (!createPayload.title && promptMeta.title) {
          createPayload.title = promptMeta.title;
        }
        zentaoPrompted = true;
        zentaoItem = promptMeta.item || null;
      }
    }
    const createRes = await callAntigravityLs("product.v1.ConversationService/CreateConversation", createPayload);
    const conversationId = createRes?.conversation?.id;
    if (!conversationId) {
      throw new Error("创建 Antigravity 会话失败");
    }
    workspaceSessionCache.set(sessKey, { ts: Date.now(), projectId, conversationId });
    return { projectId, conversationId, created: true, cached: false, zentaoPrompted, zentaoItem };
  };
  if (!forceNew && !bypassCache) {
    const promise = runLookup();
    workspaceSessionInflight.set(sessKey, promise);
    try {
      return await promise;
    } finally {
      if (workspaceSessionInflight.get(sessKey) === promise) {
        workspaceSessionInflight.delete(sessKey);
      }
    }
  }
  return runLookup();
}
async function pruneOrphanWorktreeProjects() {
  const { projectIds = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ListProjects", {});
  const validIds = projectIds.filter((id) => id && id !== "default-cli-project" && id !== "outside-of-project");
  if (!validIds.length) return { removedProjects: 0, removedConversations: 0 };
  const { projects = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ReadProjects", { ids: validIds });
  let removedProjects = 0;
  let removedConversations = 0;
  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    if (!resources.length) continue;
    const paths = resources.map((r) => r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || "").filter(Boolean).map((u) => {
      try {
        return resolve3(uriToPath(u));
      } catch {
        return "";
      }
    }).filter(Boolean);
    if (!paths.length) continue;
    const allOrphanWorktrees = paths.every((p) => isWorktreePathPattern(p) && !existsSync3(p));
    if (!allOrphanWorktrees || !proj?.id) continue;
    try {
      const listRes = await callAntigravityLs("product.v1.ConversationService/ListConversations", {
        projectId: proj.id,
        pageSize: 100,
        includeArchived: true
      });
      const convs = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
      for (const c of convs) {
        if (!c?.id) continue;
        await callAntigravityLs("product.v1.ConversationService/DeleteConversation", { conversationId: c.id }).catch(() => {
        });
        removedConversations += 1;
      }
    } catch {
    }
    try {
      await callAntigravityLs("exa.language_server_pb.LanguageServerService/DeleteProject", { id: proj.id });
      removedProjects += 1;
    } catch {
      try {
        await callAntigravityLs("exa.language_server_pb.LanguageServerService/DeleteProject", { projectId: proj.id });
        removedProjects += 1;
      } catch {
      }
    }
  }
  return { removedProjects, removedConversations };
}
async function deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot) {
  const targetAbs = resolve3(wtPath);
  const mainAbs = resolve3(mainRepoRoot || "");
  if (!targetAbs || samePath(targetAbs, mainAbs)) return { deletedProjectIds: [], deletedConversationIds: [] };
  const { projectIds = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ListProjects", {});
  const validIds = projectIds.filter((id) => id && id !== "default-cli-project" && id !== "outside-of-project");
  if (!validIds.length) return { deletedProjectIds: [], deletedConversationIds: [] };
  const { projects = [] } = await callAntigravityLs("exa.language_server_pb.LanguageServerService/ReadProjects", { ids: validIds });
  const matchedIds = [];
  for (const proj of projects) {
    const resources = proj?.projectResources?.resources || [];
    const hit = resources.some((r) => {
      const uri = r?.gitFolder?.folderUri || r?.folder?.folderUri || r?.folderUri || r?.uri || "";
      if (!uri) return false;
      try {
        return samePath(uriToPath(uri), targetAbs);
      } catch {
        return false;
      }
    });
    if (hit && proj?.id) matchedIds.push(proj.id);
  }
  const deletedConversationIds = [];
  const deletedProjectIds = [];
  for (const projectId of matchedIds) {
    try {
      const listRes = await callAntigravityLs("product.v1.ConversationService/ListConversations", {
        projectId,
        pageSize: 100,
        includeArchived: true
      });
      const convs = Array.isArray(listRes?.conversations) ? listRes.conversations : [];
      for (const c of convs) {
        if (!c?.id) continue;
        await callAntigravityLs("product.v1.ConversationService/DeleteConversation", { conversationId: c.id }).catch(() => {
        });
        deletedConversationIds.push(c.id);
      }
    } catch {
    }
    try {
      await callAntigravityLs("exa.language_server_pb.LanguageServerService/DeleteProject", { id: projectId });
      deletedProjectIds.push(projectId);
    } catch {
      try {
        await callAntigravityLs("exa.language_server_pb.LanguageServerService/DeleteProject", { projectId });
        deletedProjectIds.push(projectId);
      } catch {
      }
    }
  }
  invalidateWorkspaceSessionCache(targetAbs);
  return { deletedProjectIds, deletedConversationIds };
}

// src/server/orca/host.ts
var orcaWorker = null;
var workspaceListCache = { ts: 0, rows: [] };
var WORKSPACE_LIST_TTL_MS = 1e3;
function isOrcaHost() {
  return orcaWorker !== null;
}
async function listOrcaWorkspaces(force = false) {
  if (!orcaWorker) return [];
  const now = Date.now();
  if (!force && workspaceListCache.rows.length && now - workspaceListCache.ts < WORKSPACE_LIST_TTL_MS) {
    return workspaceListCache.rows;
  }
  try {
    const res = await orcaWorker.host.call("workspace.list", void 0);
    const rows = Array.isArray(res?.workspaces) ? res.workspaces.filter((w) => w && typeof w.path === "string" && w.path).map((w) => ({
      id: String(w.id || ""),
      kind: w.kind,
      name: String(w.name || ""),
      project: w.project ?? null,
      projectId: w.projectId ?? null,
      path: uriToPath(String(w.path)),
      branch: w.branch ?? null,
      hostId: w.hostId ?? null
    })) : [];
    workspaceListCache = { ts: now, rows };
    return rows;
  } catch {
    return workspaceListCache.rows;
  }
}
async function findOrcaWorkspaceByPath(workspacePath) {
  const target = stripWinLongPrefix(uriToPath(String(workspacePath || "")));
  if (!target) return null;
  const rows = await listOrcaWorkspaces(false);
  return rows.find((row) => samePath(row.path, target)) || null;
}
async function listOrcaProjects(force = true) {
  if (!orcaWorker) return [];
  try {
    const res = await orcaWorker.host.call("project.list", void 0);
    if (!Array.isArray(res?.projects)) return [];
    return res.projects.filter((p) => p && typeof p.path === "string" && p.path && p.id).map((p) => ({
      id: String(p.id),
      name: String(p.name || ""),
      kind: p.kind,
      hostId: p.hostId ?? null,
      path: uriToPath(String(p.path))
    }));
  } catch {
    return [];
  }
}
async function resolveOrcaProjectForPath(worktreePath, mainRepoRoot) {
  const projects = await listOrcaProjects();
  if (!projects.length) return null;
  const candidates = [mainRepoRoot, inferMainRepoFromWorktreePath(worktreePath), worktreePath].map((p) => p ? stripWinLongPrefix(uriToPath(String(p))) : "").filter(Boolean);
  for (const candidate of candidates) {
    const gitHit = projects.find((p) => p.kind !== "folder" && samePath(p.path, candidate));
    if (gitHit) return gitHit;
    const anyHit = projects.find((p) => samePath(p.path, candidate));
    if (anyHit) return anyHit;
  }
  return null;
}
async function orcaAttachWorktree(args) {
  if (!orcaWorker) return { ok: false, error: "当前不在 SevMind 插件环境" };
  const wtPath = stripWinLongPrefix(uriToPath(String(args.worktreePath || "")));
  if (!wtPath) return { ok: false, error: "未指定工作树路径" };
  const mode = args.mode || "open";
  const prompt = String(args.prompt || "").trim().slice(0, 4096);
  try {
    if (orcaWorker.host.has("workspace.openExternalWorktree")) {
      const project = await resolveOrcaProjectForPath(wtPath, args.mainRepoRoot);
      if (project) {
        const res = await orcaWorker.host.call("workspace.openExternalWorktree", {
          projectId: project.id,
          worktreePath: wtPath,
          mode,
          ...prompt ? { prompt } : {},
          ...args.conflict ? { conflict: true } : {},
          ...project.hostId ? { hostId: project.hostId } : {}
        });
        return {
          ok: true,
          workspaceId: res?.workspaceId ? String(res.workspaceId) : void 0,
          imported: Boolean(res?.imported),
          linked: true
        };
      }
    }
    if (mode === "open") {
      const row = await findOrcaWorkspaceByPath(wtPath);
      if (row?.id) {
        await orcaWorker.host.call("workspace.open", { workspaceId: row.id });
        return { ok: true, workspaceId: row.id, linked: true };
      }
    }
    return { ok: false, error: "未在 SevMind 项目中找到对应仓库，无法联动左侧分支树" };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

// src/server/worktree/deps.ts
function pathEntryExists(targetPath) {
  try {
    lstatSync(targetPath);
    return true;
  } catch {
    return false;
  }
}
function sanitizeSlug(input) {
  const clean = String(input || "").trim().replace(/^origin\//, "").replace(/[\\/:*?"<>|\s\x00-\x1f]+/g, "-").replace(/-+/g, "-").replace(/^[.-]+|[.-]+$/g, "");
  return (clean || "wt").slice(0, 48);
}
function resolveAutoWorktreePath(mainRepoRoot, rawSlug) {
  const baseDir = join3(dirname4(mainRepoRoot), `${basename3(mainRepoRoot)}-worktrees`);
  const slug = sanitizeSlug(rawSlug);
  let candidate = join3(baseDir, slug);
  let idx = 2;
  while (pathEntryExists(candidate)) {
    candidate = join3(baseDir, `${slug}-${idx}`);
    idx += 1;
  }
  return candidate;
}
var NODE_MODULES_SCAN_SKIP = /* @__PURE__ */ new Set([
  ".git",
  "node_modules",
  "dist",
  "build",
  "target",
  "out",
  ".next",
  ".nuxt",
  ".cache",
  ".idea",
  ".vscode",
  "vendor",
  "logs",
  "__pycache__",
  ".venv",
  "venv"
]);
var discoveredNmDirsCache = /* @__PURE__ */ new Map();
function toPosixRel(relPath) {
  return String(relPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
}
function discoverNodeModulesRelDirs(rootDir, modsName = "", { bypassCache = false, maxDepth = 2 } = {}) {
  if (!rootDir || !existsSync4(rootDir)) return [];
  const cacheKey = `${wtPathKey(rootDir)}|${toPosixRel(modsName)}|${maxDepth}`;
  const now = Date.now();
  const cached = discoveredNmDirsCache.get(cacheKey);
  const cacheTtlMs = process.platform === "win32" ? 3e4 : 5e3;
  if (!bypassCache && cached && now - cached.ts < cacheTtlMs) {
    return cached.dirs.slice();
  }
  const found = [];
  const seen = /* @__PURE__ */ new Set();
  const addIfExists = (relDir) => {
    const clean = toPosixRel(relDir);
    const key = process.platform === "win32" ? clean.toLowerCase() : clean;
    if (seen.has(key)) return;
    const nmAbs = clean ? join3(rootDir, clean, "node_modules") : join3(rootDir, "node_modules");
    if (pathEntryExists(nmAbs) && existsSync4(nmAbs)) {
      seen.add(key);
      found.push(clean);
    }
  };
  addIfExists("");
  if (modsName) addIfExists(modsName);
  const scanDir = (relBase, depth) => {
    if (depth > maxDepth) return;
    const absBase = relBase ? join3(rootDir, relBase) : rootDir;
    let entries = [];
    try {
      entries = readdirSync(absBase, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const name = String(ent.name || "");
      if (!name || name.startsWith(".") || NODE_MODULES_SCAN_SKIP.has(name)) continue;
      if (!ent.isDirectory()) continue;
      const childRel = relBase ? `${relBase}/${name}` : name;
      addIfExists(childRel);
      if (depth < maxDepth) {
        scanDir(childRel, depth + 1);
      }
    }
  };
  scanDir("", 1);
  discoveredNmDirsCache.set(cacheKey, { ts: now, dirs: found.slice() });
  return found;
}
function resolveNodeModulesPath(rootDir, relDir) {
  const clean = toPosixRel(relDir);
  return clean ? join3(rootDir, clean, "node_modules") : join3(rootDir, "node_modules");
}
function inspectWorktreeNodeModules(wtPath, mainRepoRoot, modsName = "") {
  const expectedDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName);
  const applicableDirs = expectedDirs.filter((relDir) => {
    if (!relDir) return true;
    return existsSync4(join3(wtPath, relDir));
  });
  const targetDirs = applicableDirs.length ? applicableDirs : discoverNodeModulesRelDirs(wtPath, modsName);
  if (!targetDirs.length) {
    return {
      hasDepsTargets: false,
      depsDirs: [],
      hasNodeModules: false,
      isNodeModulesSymlink: false,
      nodeModulesMode: ""
    };
  }
  let presentCount = 0;
  let anySymlink = false;
  let mode = "";
  for (const relDir of targetDirs) {
    const nmPath = resolveNodeModulesPath(wtPath, relDir);
    try {
      const st = lstatSync(fsPath(nmPath));
      const isSym = st.isSymbolicLink();
      const ok = existsSync4(nmPath);
      if (!ok) continue;
      presentCount += 1;
      if (isSym) {
        anySymlink = true;
        mode = "symlink";
      } else {
        const metaPath = join3(nmPath, ".gb-deps-meta.json");
        let curMode = "independent";
        if (existsSync4(metaPath)) {
          try {
            const meta = JSON.parse(readFileSync3(metaPath, "utf-8"));
            curMode = meta?.mode === "cow" || meta?.mode === "hardlink" ? meta.mode : "cloned";
          } catch {
            curMode = "cloned";
          }
        }
        if (!mode || mode === "independent") mode = curMode;
      }
    } catch {
    }
  }
  const allPresent = presentCount === targetDirs.length && presentCount > 0;
  return {
    hasDepsTargets: true,
    depsDirs: targetDirs.filter(Boolean),
    hasNodeModules: allPresent,
    isNodeModulesSymlink: allPresent && anySymlink,
    nodeModulesMode: allPresent ? anySymlink ? "symlink" : mode : ""
  };
}
function ensureExcludeNodeModules(mainRepoRoot, modsName = "", extraEntries = []) {
  try {
    const excludeFile = join3(mainRepoRoot, ".git", "info", "exclude");
    mkdirSync2(dirname4(excludeFile), { recursive: true });
    const existing = existsSync4(excludeFile) ? readFileSync3(excludeFile, "utf-8") : "";
    const lines = existing.split(/\r?\n/).map((l) => l.trim());
    const entries = ["node_modules", ...extraEntries];
    if (modsName) entries.push(`${toPosixRel(modsName)}/node_modules`);
    for (const relDir of discoverNodeModulesRelDirs(mainRepoRoot, modsName)) {
      if (relDir) entries.push(`${relDir}/node_modules`);
    }
    const missing = [...new Set(entries)].filter((e) => e && !lines.includes(e));
    if (!missing.length) return;
    const prefix = existing && !existing.endsWith("\n") ? "\n" : "";
    writeFileSync2(excludeFile, `${existing}${prefix}${missing.join("\n")}
`, "utf-8");
  } catch {
  }
}
var LOCAL_SYMLINK_DIRS = [".agents", ".claude", ".gemini"];
var LOCAL_COPY_FILES = [".env.local", ".env.development.local", ".mcp.json"];
function prepareWorktreeJenkinsConfig(mainRepoRoot, wtPath) {
  if (!mainRepoRoot || !wtPath || samePath(mainRepoRoot, wtPath)) return null;
  const src = join3(mainRepoRoot, ".jenkins.local.json");
  const dst = join3(wtPath, ".jenkins.local.json");
  const srcFs = fsPath(src);
  const dstFs = fsPath(dst);
  if (!existsSync4(srcFs)) return null;
  let srcBuf;
  try {
    srcBuf = readFileSync3(srcFs);
  } catch {
    return null;
  }
  const existed = pathEntryExists(dstFs);
  if (existed) {
    try {
      const dstStat = lstatSync(dstFs);
      if (dstStat.isFile() && !dstStat.isSymbolicLink()) {
        const dstBuf = readFileSync3(dstFs);
        const srcStat = statSync2(srcFs);
        if (!dstBuf.equals(srcBuf) && srcStat.mtimeMs >= dstStat.mtimeMs) {
          copyFileSync(srcFs, dstFs);
        }
      }
    } catch {
    }
    return null;
  }
  try {
    copyFileSync(srcFs, dstFs);
    ensureExcludeNodeModules(mainRepoRoot, "", [".jenkins.local.json"]);
  } catch {
    return null;
  }
  return () => {
    try {
      if (!pathEntryExists(dstFs)) return;
      const dstStat = lstatSync(dstFs);
      if (!dstStat.isFile() || dstStat.isSymbolicLink()) return;
      const curBuf = readFileSync3(dstFs);
      if (!curBuf.equals(srcBuf)) {
        try {
          writeFileSync2(srcFs, curBuf);
        } catch {
        }
      }
      unlinkSync2(dstFs);
    } catch {
    }
  };
}
function syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath) {
  const linkType = process.platform === "win32" ? "junction" : "dir";
  const synced = [];
  for (const dirName of LOCAL_SYMLINK_DIRS) {
    const src = join3(mainRepoRoot, dirName);
    const dst = join3(wtPath, dirName);
    if (existsSync4(src) && !pathEntryExists(dst)) {
      try {
        symlinkSync(src, dst, linkType);
        synced.push(dirName);
      } catch {
      }
    }
  }
  for (const fileName of LOCAL_COPY_FILES) {
    const src = join3(mainRepoRoot, fileName);
    const dst = join3(wtPath, fileName);
    if (existsSync4(src) && !pathEntryExists(dst)) {
      try {
        copyFileSync(src, dst);
        synced.push(fileName);
      } catch {
      }
    }
  }
  if (synced.length) {
    ensureExcludeNodeModules(mainRepoRoot, "", synced);
  }
  return synced;
}
async function renameWithRetry(src, dst, retries = 4) {
  let lastErr;
  for (let i = 0; i < retries; i += 1) {
    try {
      await fsp.rename(fsPath(src), fsPath(dst));
      return;
    } catch (err) {
      lastErr = err;
      if (process.platform !== "win32" || err?.code !== "EPERM" && err?.code !== "EBUSY" && err?.code !== "EACCES") {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 150 * (i + 1)));
    }
  }
  throw lastErr;
}
function removeSymlinkSync(target) {
  const p = fsPath(target);
  try {
    unlinkSync2(p);
  } catch {
    rmdirSync(p);
  }
}
async function removeDirFast(target) {
  if (!target) return;
  try {
    const st = lstatSync(fsPath(target));
    if (st.isSymbolicLink()) {
      removeSymlinkSync(target);
      return;
    }
  } catch {
    return;
  }
  if (process.platform !== "win32") {
    const rmOk = await new Promise((resolveDone) => {
      execFile3("rm", ["-rf", target], { timeout: 12e4, windowsHide: true }, (err) => resolveDone(!err));
    });
    if (rmOk) return;
  }
  await fsp.rm(fsPath(target), { recursive: true, force: true, maxRetries: 3, retryDelay: 100 }).catch(() => {
  });
}
async function cloneDirDarwinCow(src, dst) {
  const safePyPaths = [
    "/Library/Developer/CommandLineTools/usr/bin/python3",
    "/opt/homebrew/bin/python3",
    "/usr/local/bin/python3"
  ];
  const pyBin = safePyPaths.find((p) => existsSync4(p));
  if (pyBin) {
    const pyScript = [
      "import ctypes, sys",
      'libc = ctypes.CDLL("/usr/lib/libSystem.B.dylib")',
      "rc = libc.clonefile(sys.argv[1].encode(), sys.argv[2].encode(), 0)",
      "sys.exit(0 if rc == 0 else 1)"
    ].join("\n");
    const ok = await new Promise((resolveDone) => {
      execFile3(pyBin, ["-c", pyScript, src, dst], { timeout: 6e4, windowsHide: true }, (err) => resolveDone(!err));
    });
    if (ok) return true;
    await removeDirFast(dst);
  }
  return new Promise((resolveDone) => {
    execFile3("/bin/cp", ["-cR", src, dst], { timeout: 18e4, windowsHide: true }, (err) => resolveDone(!err));
  });
}
function cloneDirLinuxCow(src, dst) {
  return new Promise((resolveDone) => {
    execFile3("cp", ["-a", "--reflink=always", src, dst], { timeout: 18e4, windowsHide: true }, (err) => resolveDone(!err));
  });
}
function remapSymlinkTarget(rawTarget, srcRoot, dstRoot) {
  const cleanTarget = stripWinLongPrefix(rawTarget);
  if (!cleanTarget || !isAbsolute2(cleanTarget)) return cleanTarget;
  const normSrc = resolve4(stripWinLongPrefix(srcRoot));
  const normTarget = resolve4(cleanTarget);
  const cmpSrc = process.platform === "win32" ? normSrc.toLowerCase() : normSrc;
  const cmpTarget = process.platform === "win32" ? normTarget.toLowerCase() : normTarget;
  const sep5 = process.platform === "win32" ? "\\" : "/";
  if (cmpTarget === cmpSrc) return resolve4(dstRoot);
  if (cmpTarget.startsWith(cmpSrc + sep5)) {
    return join3(resolve4(dstRoot), normTarget.slice(normSrc.length + 1));
  }
  return cleanTarget;
}
async function cloneDirZeroCopyTree(srcRoot, dstRoot, finalDstRoot = dstRoot) {
  const CONCURRENCY = process.platform === "win32" ? 24 : 48;
  const effectiveDstRoot = finalDstRoot || dstRoot;
  let fileMode = "";
  let probePromise = null;
  let fatalErr = null;
  await fsp.mkdir(fsPath(dstRoot), { recursive: true });
  async function cloneSingleFile(srcFile, dstFile) {
    const nsSrc = fsPath(srcFile);
    const nsDst = fsPath(dstFile);
    if (!fileMode) {
      if (!probePromise) {
        probePromise = (async () => {
          try {
            await fsp.copyFile(nsSrc, nsDst, fsConstants.COPYFILE_FICLONE_FORCE);
            fileMode = "cow";
            return true;
          } catch {
            await fsp.unlink(nsDst).catch(() => {
            });
            fileMode = "hardlink";
            return false;
          }
        })();
        const handledFirst = await probePromise;
        if (handledFirst) return;
      } else {
        await probePromise;
      }
    }
    if (fileMode === "cow") {
      try {
        await fsp.copyFile(nsSrc, nsDst, fsConstants.COPYFILE_FICLONE_FORCE);
        return;
      } catch {
      }
    }
    try {
      await fsp.link(nsSrc, nsDst);
    } catch (err) {
      if (err && (err.code === "EXDEV" || err.code === "ENOTSUP" || err.code === "ENOSYS")) {
        const fatal = new Error(`clone unsupported: ${err.code}`);
        fatal.cloneUnsupported = true;
        throw fatal;
      }
      await fsp.copyFile(nsSrc, nsDst);
    }
  }
  async function cloneSingleSymlink(srcEntry, dstEntry) {
    try {
      const rawTarget = await fsp.readlink(fsPath(srcEntry));
      const remapped = remapSymlinkTarget(rawTarget, srcRoot, effectiveDstRoot);
      if (process.platform === "win32") {
        const isDir = await fsp.stat(fsPath(srcEntry)).then((s) => s.isDirectory()).catch(() => false);
        if (isDir) {
          const finalEntryDir = join3(effectiveDstRoot, relative(dstRoot, dirname4(dstEntry)));
          const junctionTarget = isAbsolute2(remapped) ? remapped : resolve4(finalEntryDir, remapped);
          await fsp.symlink(junctionTarget, fsPath(dstEntry), "junction");
          return;
        }
        try {
          await fsp.symlink(remapped, fsPath(dstEntry), "file");
          return;
        } catch {
          const realSrc = isAbsolute2(rawTarget) ? stripWinLongPrefix(rawTarget) : resolve4(dirname4(srcEntry), rawTarget);
          try {
            await fsp.link(fsPath(realSrc), fsPath(dstEntry));
          } catch {
            await fsp.copyFile(fsPath(realSrc), fsPath(dstEntry)).catch(() => {
            });
          }
          return;
        }
      }
      await fsp.symlink(remapped, dstEntry);
    } catch {
    }
  }
  const queue = [{ type: "dir", src: srcRoot, dst: dstRoot, depth: 0 }];
  let inFlight = 0;
  await new Promise((resolveAll, rejectAll) => {
    const pump = () => {
      if (fatalErr) {
        if (inFlight === 0) rejectAll(fatalErr);
        return;
      }
      while (inFlight < CONCURRENCY && queue.length > 0 && !fatalErr) {
        const task = queue.shift();
        inFlight += 1;
        (async () => {
          if (task.type === "dir") {
            if (task.depth > 0) {
              await fsp.mkdir(fsPath(task.dst), { recursive: true });
            }
            const entries = await fsp.readdir(fsPath(task.src), { withFileTypes: true });
            for (const entry of entries) {
              if (task.depth === 0 && entry.name === ".cache") continue;
              const s = join3(task.src, entry.name);
              const d = join3(task.dst, entry.name);
              if (entry.isDirectory()) {
                queue.push({ type: "dir", src: s, dst: d, depth: task.depth + 1 });
              } else if (entry.isSymbolicLink()) {
                queue.push({ type: "symlink", src: s, dst: d });
              } else if (entry.isFile()) {
                queue.push({ type: "file", src: s, dst: d });
              }
            }
          } else if (task.type === "file") {
            await cloneSingleFile(task.src, task.dst);
          } else if (task.type === "symlink") {
            await cloneSingleSymlink(task.src, task.dst);
          }
        })().catch((err) => {
          if (err?.cloneUnsupported && !fatalErr) {
            fatalErr = err;
          }
        }).finally(() => {
          inFlight -= 1;
          if (fatalErr) {
            if (inFlight === 0) rejectAll(fatalErr);
          } else if (queue.length === 0 && inFlight === 0) {
            resolveAll();
          } else {
            pump();
          }
        });
      }
      if (queue.length === 0 && inFlight === 0) {
        if (fatalErr) rejectAll(fatalErr);
        else resolveAll();
      }
    };
    pump();
  });
  return { mode: fileMode || "hardlink" };
}
var activeDepsClones = /* @__PURE__ */ new Map();
var activeWorktreeCreates = /* @__PURE__ */ new Set();
var activeConflictFinishes = /* @__PURE__ */ new Set();
var conflictFinishEvents = /* @__PURE__ */ new Map();
var conflictFinishEventSeq = 1;
var CONFLICT_EVENT_TERMINAL_TTL_MS = 12e4;
var CONFLICT_EVENT_ACTIVE_TTL_MS = 3e5;
function wtPathKey(p) {
  const raw = stripWinLongPrefix(uriToPath(String(p || "")) || String(p || ""));
  const norm = resolve4(raw).normalize("NFC");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}
function resolveConflictEventRepoKey(repoRoot) {
  if (!repoRoot) return "";
  const raw = stripWinLongPrefix(uriToPath(String(repoRoot)) || String(repoRoot));
  const inferred = inferMainRepoFromWorktreePath(raw);
  return wtPathKey(inferred || raw);
}
function setConflictFinishEvent(repoRoot, targetEnv, patch = {}, startNew = false) {
  const env = String(targetEnv || "").trim();
  const repoKey = resolveConflictEventRepoKey(repoRoot);
  if (!repoKey || !env) return null;
  let envMap = conflictFinishEvents.get(repoKey);
  if (!envMap) {
    envMap = /* @__PURE__ */ new Map();
    conflictFinishEvents.set(repoKey, envMap);
  }
  const now = Date.now();
  const prev = !startNew ? envMap.get(env) : null;
  const next = {
    id: prev?.id || `cf_${now}_${conflictFinishEventSeq++}`,
    targetEnv: env,
    sourceBranch: patch.sourceBranch !== void 0 ? String(patch.sourceBranch) : prev?.sourceBranch || "",
    phase: patch.phase || prev?.phase || "pushing",
    detail: patch.detail !== void 0 ? String(patch.detail) : prev?.detail || "",
    mrUrl: patch.mrUrl !== void 0 ? String(patch.mrUrl || "") : prev?.mrUrl || "",
    mrCreated: patch.mrCreated !== void 0 ? Boolean(patch.mrCreated) : Boolean(prev?.mrCreated),
    tempBranch: patch.tempBranch !== void 0 ? String(patch.tempBranch || "") : prev?.tempBranch || "",
    error: patch.error !== void 0 ? String(patch.error || "") : prev?.error || "",
    startedAt: prev?.startedAt || now,
    updatedAt: now
  };
  envMap.set(env, next);
  return next;
}
function getConflictFinishEvents(repoRoot) {
  const repoKey = resolveConflictEventRepoKey(repoRoot);
  if (!repoKey) return [];
  const envMap = conflictFinishEvents.get(repoKey);
  if (!envMap || !envMap.size) return [];
  const now = Date.now();
  const list = [];
  for (const [env, ev] of envMap.entries()) {
    const isTerminal = ev.phase === "done" || ev.phase === "mr_fallback" || ev.phase === "aborted" || ev.phase === "error";
    const ttl = isTerminal ? CONFLICT_EVENT_TERMINAL_TTL_MS : CONFLICT_EVENT_ACTIVE_TTL_MS;
    if (now - ev.updatedAt > ttl) {
      envMap.delete(env);
      continue;
    }
    list.push({ ...ev });
  }
  if (!envMap.size) conflictFinishEvents.delete(repoKey);
  return list;
}
function cancelActiveDepsClone(wtPath) {
  const key = wtPathKey(wtPath);
  const job = activeDepsClones.get(key);
  if (job) {
    job.cancelled = true;
    activeDepsClones.delete(key);
  }
}
async function evictDirInBackground(target, trashParentDir = "") {
  if (!target) return;
  try {
    const st = lstatSync(fsPath(target));
    if (st.isSymbolicLink()) {
      removeSymlinkSync(target);
      return;
    }
  } catch {
    return;
  }
  const baseParent = trashParentDir || dirname4(target);
  const trashPath = join3(baseParent, `.gb-trash-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await renameWithRetry(target, trashPath);
    removeDirFast(trashPath).catch(() => {
    });
    return;
  } catch {
    await removeDirFast(target);
  }
}
async function stageCloneNodeModules(src, stagingParentDir, finalDstRoot = "") {
  if (!existsSync4(src)) return { ok: false, tmpDst: "", mode: "" };
  mkdirSync2(stagingParentDir, { recursive: true });
  const tmpDst = join3(stagingParentDir, `.gb-nm-clone-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  let clonedMode = "";
  try {
    if (process.platform === "darwin") {
      const ok = await cloneDirDarwinCow(src, tmpDst);
      if (ok) {
        clonedMode = "cow";
        await evictDirInBackground(join3(tmpDst, ".cache"), stagingParentDir);
      }
    } else if (process.platform === "linux") {
      const ok = await cloneDirLinuxCow(src, tmpDst);
      if (ok) {
        clonedMode = "cow";
        await evictDirInBackground(join3(tmpDst, ".cache"), stagingParentDir);
      }
    }
    if (!clonedMode) {
      await removeDirFast(tmpDst);
      const res = await cloneDirZeroCopyTree(src, tmpDst, finalDstRoot || tmpDst);
      clonedMode = res.mode;
    }
    try {
      writeFileSync2(
        fsPath(join3(tmpDst, ".gb-deps-meta.json")),
        JSON.stringify({ mode: clonedMode, source: src, createdAt: (/* @__PURE__ */ new Date()).toISOString() }),
        "utf-8"
      );
    } catch {
    }
    return { ok: true, tmpDst, mode: clonedMode };
  } catch {
    await evictDirInBackground(tmpDst, stagingParentDir);
    return { ok: false, tmpDst: "", mode: "" };
  }
}
async function cloneSingleNodeModules(src, dst, { preferSymlink = false, upgradeSymlink = false } = {}) {
  if (!existsSync4(src)) return { ok: false, mode: "", upgraded: false, error: "主仓库 node_modules 不存在" };
  const linkType = process.platform === "win32" ? "junction" : "dir";
  let existingIsSymlink = false;
  if (pathEntryExists(dst)) {
    try {
      existingIsSymlink = lstatSync(fsPath(dst)).isSymbolicLink();
    } catch {
    }
    if (!upgradeSymlink || !existingIsSymlink) {
      return { ok: false, mode: "", upgraded: false };
    }
  }
  if (preferSymlink) {
    if (existingIsSymlink) return { ok: false, mode: "", upgraded: false };
    try {
      symlinkSync(src, dst, linkType);
      return { ok: true, mode: "symlink", upgraded: false };
    } catch {
      return { ok: false, mode: "", upgraded: false };
    }
  }
  const stagingParent = dirname4(dst);
  const staged = await stageCloneNodeModules(src, stagingParent, dst);
  if (staged.ok && staged.tmpDst) {
    try {
      if (existingIsSymlink) {
        removeSymlinkSync(dst);
      }
      await renameWithRetry(staged.tmpDst, dst);
      return { ok: true, mode: staged.mode, upgraded: existingIsSymlink };
    } catch (err) {
      await evictDirInBackground(staged.tmpDst, stagingParent);
      if (upgradeSymlink && existingIsSymlink) {
        return {
          ok: false,
          mode: "",
          upgraded: false,
          error: `升级克隆失败（${err?.code || "目录被占用"}），请先停止该工作树的 dev 服务或终端占用后再试`
        };
      }
    }
  } else if (upgradeSymlink && existingIsSymlink) {
    return {
      ok: false,
      mode: "",
      upgraded: false,
      error: "零拷贝/硬链克隆失败（可能跨磁盘分区或权限受限）"
    };
  }
  if (!pathEntryExists(dst) && !upgradeSymlink) {
    try {
      symlinkSync(src, dst, linkType);
      return { ok: true, mode: "symlink", upgraded: false };
    } catch {
    }
  }
  return { ok: false, mode: "", upgraded: false };
}
async function linkSharedNodeModules(mainRepoRoot, wtPath, modsName = "", options = {}) {
  let count = 0;
  let mode = "";
  let upgraded = false;
  let error = "";
  const relDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName, { bypassCache: true });
  if (!relDirs.length) {
    return { count: 0, mode: "", upgraded: false, error: "主仓库未检测到 node_modules" };
  }
  for (const relDir of relDirs) {
    const mainModules = resolveNodeModulesPath(mainRepoRoot, relDir);
    const wtBaseDir = relDir ? join3(wtPath, relDir) : wtPath;
    const wtModules = resolveNodeModulesPath(wtPath, relDir);
    if (!existsSync4(mainModules) || !existsSync4(wtBaseDir)) continue;
    const res = await cloneSingleNodeModules(mainModules, wtModules, options);
    if (res.ok) {
      count += 1;
      if (!mode) mode = res.mode;
      if (res.upgraded) upgraded = true;
      if (res.upgraded && relDir && existsSync4(join3(wtBaseDir, ".cache"))) {
        await removeDirFast(join3(wtBaseDir, ".cache"));
      }
    } else if (!error && res.error) {
      error = res.error;
    }
  }
  if (count > 0 || relDirs.some((d) => pathEntryExists(resolveNodeModulesPath(wtPath, d)))) {
    ensureExcludeNodeModules(mainRepoRoot, modsName);
  }
  return { count, mode, upgraded, error };
}
function unlinkOnlySymlinksInWorktree(wtPath, modsName = "", mainRepoRoot = "") {
  const relDirs = /* @__PURE__ */ new Set([""]);
  if (modsName) relDirs.add(toPosixRel(modsName));
  if (mainRepoRoot) {
    for (const d of discoverNodeModulesRelDirs(mainRepoRoot, modsName)) relDirs.add(d);
  }
  for (const d of discoverNodeModulesRelDirs(wtPath, modsName, { bypassCache: true })) relDirs.add(d);
  const candidates = [
    ...Array.from(relDirs).map((d) => resolveNodeModulesPath(wtPath, d)),
    ...LOCAL_SYMLINK_DIRS.map((d) => join3(wtPath, d))
  ];
  for (const target of candidates) {
    try {
      const st = lstatSync(fsPath(target));
      if (st.isSymbolicLink()) {
        removeSymlinkSync(target);
      }
    } catch {
    }
  }
}
async function pruneStaleWorktreeRegistration(mainRepoRoot, targetWtPath = "") {
  if (!mainRepoRoot) return;
  await runGit(mainRepoRoot, ["worktree", "prune", "--expire", "now"], 3e4).catch(() => {
  });
  if (!targetWtPath || existsSync4(targetWtPath)) return;
  const stillListed = await getWorktreesBasic(mainRepoRoot).then((list) => list.some((w) => samePath(w.path, targetWtPath))).catch(() => false);
  if (!stillListed) return;
  await runGit(mainRepoRoot, ["worktree", "unlock", targetWtPath], 15e3).catch(() => {
  });
  await runGit(mainRepoRoot, ["worktree", "prune", "--expire", "now"], 3e4).catch(() => {
  });
  const stillAfterUnlock = await getWorktreesBasic(mainRepoRoot).then((list) => list.some((w) => samePath(w.path, targetWtPath))).catch(() => false);
  if (stillAfterUnlock) {
    await runGit(mainRepoRoot, ["worktree", "remove", "--force", "--force", targetWtPath], 3e4).catch(() => {
    });
    await runGit(mainRepoRoot, ["worktree", "prune", "--expire", "now"], 3e4).catch(() => {
    });
  }
}
async function removeWorktreeFast(mainRepoRoot, wtPath, modsName = "", subPaths = [], force = false) {
  if (!wtPath || !mainRepoRoot || samePath(wtPath, mainRepoRoot)) return { partialDirLocked: false };
  cancelActiveDepsClone(wtPath);
  const wtKey = process.platform === "win32" ? resolve4(wtPath).toLowerCase() : resolve4(wtPath);
  repoRootCache.delete(wtKey);
  if (!existsSync4(wtPath)) {
    await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    return { partialDirLocked: false };
  }
  unlinkOnlySymlinksInWorktree(wtPath, modsName, mainRepoRoot);
  const trashPath = join3(dirname4(wtPath), `.gb-trash-wt-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`);
  try {
    await renameWithRetry(wtPath, trashPath);
    await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
    removeDirFast(trashPath).catch(() => {
    });
    return { partialDirLocked: false };
  } catch {
  }
  await cleanupWorktreeDepsAndLinks(wtPath, mainRepoRoot, modsName);
  if (subPaths.length) {
    await runGit(wtPath, ["submodule", "deinit", "--all", "-f"], 3e4).catch(() => {
    });
  }
  const args = ["worktree", "remove"];
  if (force || subPaths.length) args.push("--force", "--force");
  args.push(wtPath);
  try {
    await runGit(mainRepoRoot, args, 6e4);
    return { partialDirLocked: false };
  } catch (rmErr) {
    if (process.platform === "win32") {
      try {
        const dotGit = join3(wtPath, ".git");
        if (existsSync4(dotGit)) {
          try {
            unlinkSync2(fsPath(dotGit));
          } catch {
          }
        }
        await runGit(mainRepoRoot, ["worktree", "prune", "--expire", "now"], 3e4).catch(() => {
        });
        const stillListed = await getWorktreesBasic(mainRepoRoot).then((list) => list.some((w) => samePath(w.path, wtPath))).catch(() => false);
        if (!stillListed || !existsSync4(dotGit)) {
          for (const delay of [1e3, 4e3]) {
            const t = setTimeout(() => {
              removeDirFast(wtPath).catch(() => {
              });
            }, delay);
            if (typeof t.unref === "function") t.unref();
          }
          return { partialDirLocked: true };
        }
      } catch {
      }
    }
    throw rmErr;
  }
}
async function cleanupWorktreeDepsAndLinks(wtPath, mainRepoRoot, modsName = "") {
  if (!wtPath || !mainRepoRoot || samePath(wtPath, mainRepoRoot)) return;
  cancelActiveDepsClone(wtPath);
  const trashParent = dirname4(wtPath);
  const nmTargets = [join3(wtPath, "node_modules")];
  if (modsName) nmTargets.push(join3(wtPath, modsName, "node_modules"));
  for (const target of nmTargets) {
    await evictDirInBackground(target, trashParent);
  }
  for (const d of LOCAL_SYMLINK_DIRS) {
    const target = join3(wtPath, d);
    try {
      const st = lstatSync(fsPath(target));
      if (st.isSymbolicLink()) {
        removeSymlinkSync(target);
      }
    } catch {
    }
  }
  for (const f of LOCAL_COPY_FILES) {
    const p = join3(wtPath, f);
    try {
      if (existsSync4(p) && statSync2(p).isFile()) {
        unlinkSync2(p);
      }
    } catch {
    }
  }
}
async function resolveWorktreeGitDir(wtPath) {
  const fast = readGitDirSyncFast(wtPath);
  if (fast) return fast;
  const { stdout } = await runGit(wtPath, ["rev-parse", "--git-dir"]).catch(() => ({ stdout: "" }));
  const raw = stdout.trim();
  if (!raw) return "";
  return isAbsolute2(raw) ? raw : join3(wtPath, raw);
}
async function readWorktreeConflictMeta(wtPath, knownGitDir = "") {
  try {
    const gd = knownGitDir || await resolveWorktreeGitDir(wtPath);
    if (!gd) return null;
    const f = join3(gd, "gb-conflict-target.json");
    if (!existsSync4(f)) return null;
    return JSON.parse(readFileSync3(f, "utf-8"));
  } catch {
    return null;
  }
}
async function writeWorktreeConflictMeta(wtPath, meta) {
  try {
    const gd = await resolveWorktreeGitDir(wtPath);
    if (!gd) return;
    writeFileSync2(join3(gd, "gb-conflict-target.json"), JSON.stringify(meta), "utf-8");
  } catch {
  }
}
var WORKTREE_NOTES_FILE = join3(homedir3(), ".gemini", "git-branches-worktree-notes.json");
function readWorktreeNotesMap() {
  const data = readJsonSafe(WORKTREE_NOTES_FILE);
  const notes = data && typeof data === "object" && data.notes && typeof data.notes === "object" ? data.notes : {};
  return notes;
}
function setWorktreeNote(wtPath, note) {
  const key = wtPathKey(wtPath);
  if (!key) return { ok: false, note: "" };
  const cleaned = String(note || "").replace(/\r?\n/g, " ").trim().slice(0, 200);
  const raw = readJsonSafe(WORKTREE_NOTES_FILE, { bypassCache: true });
  const notes = raw && typeof raw === "object" && raw.notes && typeof raw.notes === "object" ? { ...raw.notes } : {};
  if (cleaned) {
    notes[key] = cleaned;
  } else {
    delete notes[key];
  }
  const ok = writeJsonFileSafe(WORKTREE_NOTES_FILE, { notes });
  return { ok, note: cleaned };
}
function deleteWorktreeNote(wtPath) {
  const key = wtPathKey(wtPath);
  if (!key) return;
  const raw = readJsonSafe(WORKTREE_NOTES_FILE, { bypassCache: true });
  if (!raw || typeof raw !== "object" || !raw.notes || !(key in raw.notes)) return;
  const notes = { ...raw.notes };
  delete notes[key];
  writeJsonFileSafe(WORKTREE_NOTES_FILE, { notes });
}
async function detectMainBaseRef(mainRoot) {
  for (const ref of ["refs/remotes/origin/master", "refs/remotes/origin/main", "refs/heads/master", "refs/heads/main"]) {
    const ok = await runGit(mainRoot, ["show-ref", "--verify", "--quiet", ref]).then(() => true).catch(() => false);
    if (ok) {
      const shortName = ref.replace(/^refs\/(remotes|heads)\//, "");
      const { stdout } = await runGit(mainRoot, ["rev-parse", ref]).catch(() => ({ stdout: "" }));
      return { ref: shortName, hash: stdout.trim() };
    }
  }
  return { ref: "", hash: "" };
}
async function getSubmoduleEntries(repoRoot) {
  if (!existsSync4(join3(repoRoot, ".gitmodules"))) return [];
  try {
    const { stdout } = await runGit(repoRoot, [
      "config",
      "--file",
      ".gitmodules",
      "--get-regexp",
      "^submodule\\..*\\.path$"
    ]);
    return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => {
      const m = line.match(/^submodule\.(.+?)\.path\s+(.+)$/);
      return m ? { name: m[1].trim(), path: m[2].trim() } : null;
    }).filter((item) => item && item.path);
  } catch {
    return [];
  }
}
function isDirNonEmpty(dirPath) {
  try {
    return existsSync4(dirPath) && readdirSync(dirPath).some((n) => n !== ".git");
  } catch {
    return false;
  }
}
async function repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath) {
  const mainSub = join3(mainRepoRoot, subPath);
  const wtSub = join3(wtPath, subPath);
  if (!existsSync4(join3(mainSub, ".git")) || !existsSync4(join3(wtSub, ".git"))) return;
  try {
    const wtUrlRes = await runGit(wtSub, ["remote", "get-url", "origin"]).catch(() => ({ stdout: "" }));
    const wtUrl = wtUrlRes.stdout.trim();
    if (wtUrl && !/^file:\/\//i.test(wtUrl)) return;
    const origUrlRes = await runGit(mainSub, ["remote", "get-url", "origin"]).catch(() => ({ stdout: "" }));
    const origUrl = origUrlRes.stdout.trim();
    if (origUrl && !/^file:\/\//i.test(origUrl)) {
      await runGit(wtSub, ["remote", "set-url", "origin", origUrl]).catch(() => {
      });
    }
  } catch {
  }
}
async function initWorktreeSubmodules(mainRepoRoot, wtPath) {
  const entries = await getSubmoduleEntries(mainRepoRoot);
  if (!entries.length) return;
  for (const { name: subName, path: subPath } of entries) {
    const mainSub = join3(mainRepoRoot, subPath);
    const wtSub = join3(wtPath, subPath);
    const hasMainSubGit = existsSync4(join3(mainSub, ".git"));
    if (hasMainSubGit) {
      const mainSubFileUrl = pathToFileURL2(resolve4(mainSub)).href;
      const tryOfflineClone = async () => {
        let targetSha = "";
        const lsRes = await runGit(wtPath, ["ls-tree", "HEAD", "--", subPath]).catch(() => ({ stdout: "" }));
        const mSha = String(lsRes.stdout || "").match(/^\d+\s+commit\s+([0-9a-f]{40})\b/m);
        if (mSha && mSha[1]) targetSha = mSha[1];
        if (existsSync4(wtSub) && !isDirNonEmpty(wtSub)) {
          await removeDirFast(wtSub);
        }
        if (!existsSync4(wtSub)) {
          await runGit(wtPath, [...NO_HOOKS_ARGS, "-c", "protocol.file.allow=always", "-c", "checkout.workers=0", "clone", "--no-hardlinks", "--no-checkout", mainSub, wtSub], 6e4);
          if (targetSha) {
            await runGit(wtSub, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", "checkout", "--detach", targetSha], 6e4).catch(async () => {
              await runGit(wtSub, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", "checkout", "--detach", "HEAD"], 6e4);
            });
          } else {
            await runGit(wtSub, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", "checkout", "--detach", "HEAD"], 6e4);
          }
          const origUrlRes = await runGit(mainSub, ["remote", "get-url", "origin"]).catch(() => ({ stdout: "" }));
          const origUrl = origUrlRes.stdout.trim();
          if (origUrl) {
            await runGit(wtSub, ["remote", "set-url", "origin", origUrl]).catch(() => {
            });
          }
        }
        return isDirNonEmpty(wtSub);
      };
      if (process.platform === "win32") {
        try {
          if (await tryOfflineClone()) {
            await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
            continue;
          }
        } catch {
        }
      }
      try {
        await runGit(wtPath, [...NO_HOOKS_ARGS, "-c", "protocol.file.allow=always", "-c", "checkout.workers=0", "-c", `submodule.${subName}.url=${mainSubFileUrl}`, "submodule", "update", "--init", "--", subPath], 6e4);
        if (isDirNonEmpty(wtSub)) {
          await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
          continue;
        }
      } catch {
      }
      if (process.platform !== "win32") {
        try {
          if (await tryOfflineClone()) {
            await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
            continue;
          }
        } catch {
        }
      }
      try {
        await runGit(wtPath, [...NO_HOOKS_ARGS, "-c", "protocol.file.allow=always", "-c", "checkout.workers=0", "submodule", "update", "--init", "--reference", mainSubFileUrl, "--", subPath], 6e4);
        if (isDirNonEmpty(wtSub)) {
          await repairSubmoduleOrigin(mainRepoRoot, wtPath, subPath);
          continue;
        }
      } catch {
      }
    }
    await runGit(wtPath, [...NO_HOOKS_ARGS, "-c", "protocol.file.allow=always", "-c", "checkout.workers=0", "submodule", "update", "--init", "--", subPath], 6e4).catch(() => {
    });
    if (!isDirNonEmpty(wtSub) && isDirNonEmpty(mainSub)) {
      try {
        mkdirSync2(wtSub, { recursive: true });
        cpSync(fsPath(mainSub), fsPath(wtSub), {
          recursive: true,
          filter: (src) => {
            const rel = relative(mainSub, src);
            if (!rel) return true;
            const firstSeg = rel.split(/[\\/]/)[0];
            return firstSeg !== "node_modules" && firstSeg !== ".cache";
          }
        });
      } catch {
      }
    }
  }
}
async function cleanupConflictWorktreeAfterMerge(wtPath, options = {}) {
  const worktrees = await getWorktreesBasic(wtPath);
  const mainRepoRoot = worktrees[0]?.path || inferMainRepoFromWorktreePath(wtPath);
  if (!mainRepoRoot || samePath(wtPath, mainRepoRoot)) return null;
  const meta = await readWorktreeConflictMeta(wtPath).catch(() => null);
  const sourceWs = meta?.sourceWorkspace && existsSync4(meta.sourceWorkspace) ? meta.sourceWorkspace : "";
  const returnWs = sourceWs && !samePath(sourceWs, wtPath) ? sourceWs : mainRepoRoot;
  const wtBase = basename3(wtPath);
  const wtInfo = worktrees.find((w) => samePath(w.path, wtPath));
  const candidateTempBranches = Array.from(new Set([
    String(options.tempBranch || "").trim(),
    String(wtInfo?.branch || "").trim(),
    /^resolve-/.test(wtBase) ? wtBase : ""
  ].filter((br) => br && !PROTECTED_REMOTE_BRANCHES.has(br) && br !== meta?.sourceBranch && br !== meta?.targetEnv)));
  const modsName = detectMrModsName(mainRepoRoot, []);
  const subPaths = await getSubmodulePaths(mainRepoRoot);
  await removeWorktreeFast(mainRepoRoot, wtPath, modsName, subPaths, true).catch(() => {
  });
  await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
  const remoteDeleteBranches = [];
  for (const tempBranch of candidateTempBranches) {
    const hasLocalTemp = await runGit(mainRepoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${tempBranch}`]).then(() => true).catch(() => false);
    if (hasLocalTemp) {
      await runGit(mainRepoRoot, ["branch", "-D", tempBranch]).catch(() => {
      });
    }
    if (options.deleteRemoteTemp) {
      remoteDeleteBranches.push(tempBranch);
    }
  }
  const needBackgroundFetchPrune = Boolean(options.fetchPruneInBackground);
  if (remoteDeleteBranches.length || needBackgroundFetchPrune) {
    const bgTimer = setTimeout(() => {
      (async () => {
        let shouldFetchPrune = needBackgroundFetchPrune;
        for (const tempBranch of remoteDeleteBranches) {
          const remoteExists = await runGit(mainRepoRoot, ["ls-remote", "--heads", "origin", tempBranch], 15e3).then((r) => Boolean(String(r?.stdout || "").trim())).catch(() => true);
          if (remoteExists) {
            let delOk = await runGit(mainRepoRoot, ["push", "origin", "--delete", tempBranch], 3e4).then(() => true).catch(() => false);
            if (!delOk) {
              await new Promise((r) => setTimeout(r, 700));
              await runGit(mainRepoRoot, ["push", "origin", "--delete", tempBranch], 3e4).catch(() => {
              });
            }
          }
          await runGit(mainRepoRoot, ["update-ref", "-d", `refs/remotes/origin/${tempBranch}`]).catch(() => {
          });
          shouldFetchPrune = true;
        }
        if (shouldFetchPrune) {
          await runGit(mainRepoRoot, ["fetch", "origin", "--prune"], 3e4).catch(() => {
          });
        }
      })().catch(() => {
      });
    }, 1500);
    if (typeof bgTimer.unref === "function") bgTimer.unref();
  }
  let finishEventId = "";
  if (typeof options.beforeSessionSwitch === "function") {
    try {
      const ev = options.beforeSessionSwitch(mainRepoRoot);
      if (ev?.id) finishEventId = String(ev.id);
    } catch {
    }
  }
  let returnConversationId = "";
  if (!isOrcaHost()) {
    try {
      const sess = await ensureConversationForWorkspace(returnWs, "", false, {
        mainRepoRoot,
        isMain: samePath(returnWs, mainRepoRoot)
      });
      returnConversationId = String(sess?.conversationId || "");
    } catch {
    }
  }
  if (!isOrcaHost()) {
    const deleteTimer = setTimeout(() => {
      deleteWorkspaceProjectAndConversations(wtPath, returnWs).catch(() => {
      });
    }, process.platform === "win32" ? 2500 : 1800);
    if (typeof deleteTimer.unref === "function") deleteTimer.unref();
  }
  const currentConvId = String(options.currentConversationId || "").trim();
  const willSwitchConversation = Boolean(
    options.canSwitchConversation && returnConversationId && returnConversationId !== currentConvId
  );
  const state = willSwitchConversation ? null : await getRepoState(returnWs, "", { reuseOtherCache: true }).catch(() => null);
  return {
    switchedTo: returnWs,
    mainRepoRoot,
    returnConversationId,
    finishEventId,
    deletedConversationIds: [],
    skippedStateForSwitch: willSwitchConversation,
    state
  };
}

// src/server/git/core.ts
var GIT_MAX_CONCURRENCY = process.platform === "win32" ? 4 : 16;
var gitActiveCount = 0;
var gitWaitQueue = [];
function acquireGitSlot() {
  if (gitActiveCount < GIT_MAX_CONCURRENCY) {
    gitActiveCount += 1;
    return Promise.resolve();
  }
  return new Promise((resolveSlot) => {
    gitWaitQueue.push(resolveSlot);
  });
}
function releaseGitSlot() {
  if (gitWaitQueue.length > 0) {
    const next = gitWaitQueue.shift();
    next();
  } else {
    gitActiveCount = Math.max(0, gitActiveCount - 1);
  }
}
var NO_HOOKS_ARGS = ["-c", `core.hooksPath=${process.platform === "win32" ? "NUL" : "/dev/null"}`];
async function runGitOnce(cwd, args, timeoutMs = 3e4) {
  await acquireGitSlot();
  try {
    return await new Promise((resolvePromise, rejectPromise) => {
      const gitEnv = {
        ...process.env,
        GIT_TERMINAL_PROMPT: "0",
        GIT_OPTIONAL_LOCKS: "0",
        GCM_INTERACTIVE: "never",
        LANG: "C.UTF-8"
      };
      if (process.platform !== "win32") {
        gitEnv.LC_ALL = "C.UTF-8";
      }
      const gitArgs = ["--no-optional-locks", "-c", "core.quotepath=false"];
      if (process.platform === "win32") {
        gitArgs.push("-c", "core.longpaths=true", "-c", "i18n.logOutputEncoding=utf-8");
      }
      execFile4(
        "git",
        [...gitArgs, ...args],
        {
          cwd,
          timeout: timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
          windowsHide: true,
          env: gitEnv
        },
        (err, stdout, stderr) => {
          if (err) {
            const msg = (stderr || stdout || err.message || "git command failed").trim();
            rejectPromise(new Error(msg));
          } else {
            resolvePromise({ stdout: stdout || "", stderr: stderr || "" });
          }
        }
      );
    });
  } finally {
    releaseGitSlot();
  }
}
var GIT_TRANSIENT_LOCK_RE = /(?:\.lock['"]?:\s*File exists|Unable to write (?:new )?index|Unable to create ['"][^'"]*\.lock['"]|cannot lock ref .*File exists)/i;
var GIT_MUTATING_INDEX_CMDS = /* @__PURE__ */ new Set([
  "merge",
  "checkout",
  "switch",
  "rebase",
  "cherry-pick",
  "revert",
  "stash",
  "reset",
  "commit",
  "add",
  "rm",
  "restore",
  "apply",
  "pull"
]);
async function waitForGitIndexUnlocked(cwd, maxWaitMs = 1500) {
  const gitDir = readGitDirSyncFast(cwd);
  if (!gitDir) return;
  const lockPath = join4(gitDir, "index.lock");
  const deadline = Date.now() + maxWaitMs;
  while (existsSync5(lockPath) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
  }
}
async function runGit(cwd, args, timeoutMs = 3e4) {
  const subCmd = String(args?.[0] || "").toLowerCase();
  const mutatesIndex = GIT_MUTATING_INDEX_CMDS.has(subCmd);
  if (mutatesIndex) {
    await waitForGitIndexUnlocked(cwd, 1500);
  }
  const delays = [400, 900, 1600];
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return await runGitOnce(cwd, args, timeoutMs);
    } catch (err) {
      const msg = String(err?.message || "");
      const isLockErr = GIT_TRANSIENT_LOCK_RE.test(msg) && !/CONFLICT|Automatic merge failed|You have not concluded your merge/i.test(msg);
      if (isLockErr) {
        if (subCmd === "merge") {
          const gitDir = readGitDirSyncFast(cwd);
          if (gitDir && existsSync5(join4(gitDir, "MERGE_HEAD"))) {
            throw err;
          }
        }
        if (attempt < delays.length) {
          await new Promise((r) => setTimeout(r, delays[attempt]));
          await waitForGitIndexUnlocked(cwd, 1500);
          continue;
        }
        throw new Error(`${msg}
（.git 索引正被其他进程占用，常见于 Sourcetree / VS Code 后台刷新，请稍后重试或关闭并发 Git 工具）`);
      }
      throw err;
    }
  }
}
function inferMainRepoFromWorktreePath(p) {
  const clean = stripWinLongPrefix(uriToPath(String(p || ""))).replace(/[/\\]+$/, "");
  const m = clean.match(/^(.*)[/\\]([^/\\]+)-worktrees[/\\][^/\\]+$/);
  if (m && m[1] && m[2]) {
    const parentBase = /^[a-zA-Z]:$/.test(m[1]) ? `${m[1]}\\` : m[1];
    const candidate = join4(parentBase, m[2]);
    if (existsSync5(candidate)) return candidate;
  }
  return "";
}
var repoRootCache = /* @__PURE__ */ new Map();
async function resolveRepoRoot(workspaceInput) {
  let dir = uriToPath(workspaceInput);
  if (!dir || !existsSync5(dir)) {
    const fallback = inferMainRepoFromWorktreePath(dir);
    if (fallback) {
      dir = fallback;
    } else {
      throw new Error("未检测到有效的工作区目录");
    }
  }
  const target = statSync3(dir).isDirectory() ? dir : dirname5(dir);
  const cacheKey = process.platform === "win32" ? resolve5(target).toLowerCase() : resolve5(target);
  const cached = repoRootCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < 3e4 && existsSync5(cached.root) && existsSync5(join4(cached.root, ".git"))) {
    return cached.root;
  }
  const fastGitDir = readGitDirSyncFast(target);
  if (fastGitDir && existsSync5(fastGitDir)) {
    const fastRoot = resolve5(target);
    repoRootCache.set(cacheKey, { root: fastRoot, ts: Date.now() });
    return fastRoot;
  }
  try {
    const { stdout } = await runGit(target, ["rev-parse", "--show-toplevel"]);
    const root = stdout.trim();
    if (root) repoRootCache.set(cacheKey, { root, ts: Date.now() });
    return root;
  } catch (err) {
    const fallback = inferMainRepoFromWorktreePath(target);
    if (fallback && existsSync5(join4(fallback, ".git"))) {
      const { stdout } = await runGit(fallback, ["rev-parse", "--show-toplevel"]);
      const root = stdout.trim();
      if (root) repoRootCache.set(cacheKey, { root, ts: Date.now() });
      return root;
    }
    try {
      const childRepos = [];
      for (const name of readdirSync2(target)) {
        if (name.startsWith(".")) continue;
        const sub = join4(target, name);
        try {
          if (statSync3(sub).isDirectory() && readGitDirSyncFast(sub)) {
            childRepos.push(resolve5(sub));
            if (childRepos.length > 1) break;
          }
        } catch {
        }
      }
      if (childRepos.length === 1) {
        repoRootCache.set(cacheKey, { root: childRepos[0], ts: Date.now() });
        return childRepos[0];
      }
    } catch {
    }
    throw err;
  }
}
function readGitDirSyncFast(repoPath) {
  try {
    const dotGit = join4(repoPath, ".git");
    if (!existsSync5(dotGit)) return "";
    const st = statSync3(dotGit);
    if (st.isDirectory()) return dotGit;
    if (st.isFile()) {
      const content = readFileSync4(dotGit, "utf-8");
      const m = content.match(/^gitdir:\s*(.+)$/im);
      if (m && m[1]) {
        const raw = m[1].trim();
        return isAbsolute3(raw) ? raw : resolve5(repoPath, raw);
      }
    }
  } catch {
  }
  return "";
}
function readHeadHashSyncFast(gitDirAbs, headRaw) {
  if (!gitDirAbs || !headRaw) return "";
  if (/^[0-9a-f]{40,}$/i.test(headRaw)) return headRaw.slice(0, 7);
  if (!headRaw.startsWith("ref:")) return "";
  const refName = headRaw.slice(4).trim();
  if (!refName) return "";
  const searchDirs = [gitDirAbs];
  try {
    const commonFile = join4(gitDirAbs, "commondir");
    if (existsSync5(commonFile)) {
      const relCommon = readFileSync4(commonFile, "utf-8").trim();
      if (relCommon) {
        const commonDir = isAbsolute3(relCommon) ? relCommon : resolve5(gitDirAbs, relCommon);
        if (commonDir && !samePath(commonDir, gitDirAbs)) searchDirs.push(commonDir);
      }
    }
  } catch {
  }
  for (const dir of searchDirs) {
    try {
      const loose = join4(dir, refName);
      if (existsSync5(loose)) {
        const sha = readFileSync4(loose, "utf-8").trim();
        if (/^[0-9a-f]{7,}$/i.test(sha)) return sha.slice(0, 7);
      }
    } catch {
    }
  }
  for (const dir of searchDirs) {
    try {
      const packed = join4(dir, "packed-refs");
      if (existsSync5(packed)) {
        const lines = readFileSync4(packed, "utf-8").split(/\r?\n/);
        for (const line of lines) {
          if (!line || line.startsWith("#") || line.startsWith("^")) continue;
          const spaceIdx = line.indexOf(" ");
          if (spaceIdx > 6 && line.slice(spaceIdx + 1).trim() === refName) {
            const sha = line.slice(0, spaceIdx).trim();
            if (/^[0-9a-f]{7,}$/i.test(sha)) return sha.slice(0, 7);
          }
        }
      }
    } catch {
    }
  }
  return "";
}
async function readHeadAndGitDir(cwd) {
  let gitDirAbs = readGitDirSyncFast(cwd);
  let currentBranch = null;
  let fastHeadHash = "";
  if (gitDirAbs) {
    try {
      const headRaw = readFileSync4(join4(gitDirAbs, "HEAD"), "utf-8").trim();
      if (headRaw.startsWith("ref: refs/heads/")) {
        currentBranch = headRaw.slice("ref: refs/heads/".length).trim();
      } else if (/^[0-9a-f]{40,}$/i.test(headRaw)) {
        currentBranch = "";
      }
      fastHeadHash = readHeadHashSyncFast(gitDirAbs, headRaw);
    } catch {
    }
  }
  const [gitDirRes, headBranchRes, headHashRes] = await Promise.all([
    gitDirAbs ? Promise.resolve({ stdout: gitDirAbs }) : runGit(cwd, ["rev-parse", "--git-dir"]).catch(() => ({ stdout: ".git" })),
    currentBranch !== null ? Promise.resolve({ stdout: currentBranch }) : runGit(cwd, ["branch", "--show-current"]).catch(() => ({ stdout: "" })),
    fastHeadHash ? Promise.resolve({ stdout: fastHeadHash }) : runGit(cwd, ["rev-parse", "--short", "HEAD"]).catch(() => ({ stdout: "" }))
  ]);
  const gitDirRaw = gitDirRes.stdout.trim() || ".git";
  return {
    gitDirAbs: isAbsolute3(gitDirRaw) ? gitDirRaw : resolve5(cwd, gitDirRaw),
    headHash: headHashRes.stdout.trim(),
    currentBranch: headBranchRes.stdout.trim()
  };
}
async function readAllRefsOnce(cwd) {
  const { stdout } = await runGit(cwd, [
    "for-each-ref",
    "--sort=-committerdate",
    "--format=%(refname)	%(refname:short)	%(objectname:short)	%(committerdate:relative)	%(upstream:short)	%(upstream:track)	%(HEAD)	%(subject)",
    "refs/heads",
    "refs/remotes"
  ]).catch(() => ({ stdout: "" }));
  const localLines = [];
  const remoteLines = [];
  const remoteHashLines = [];
  const remoteShortSet = /* @__PURE__ */ new Set();
  const baseCandidates = /* @__PURE__ */ new Map();
  for (const line of String(stdout || "").split(/\r?\n/)) {
    if (!line) continue;
    const tabIdx = line.indexOf("	");
    if (tabIdx <= 0) continue;
    const fullRef = line.slice(0, tabIdx);
    const rest = line.slice(tabIdx + 1);
    if (fullRef.startsWith("refs/heads/")) {
      localLines.push(rest);
      const cols = rest.split("	");
      if (cols[0] === "master" || cols[0] === "main") {
        baseCandidates.set(fullRef, { ref: cols[0], hash: cols[1] || "" });
      }
    } else if (fullRef.startsWith("refs/remotes/")) {
      const cols = rest.split("	");
      const shortName = cols[0] || "";
      const hash = cols[1] || "";
      const relTime = cols[2] || "";
      const subj = cols.slice(6).join("	");
      remoteLines.push(`${shortName}	${hash}	${relTime}	${subj}`);
      if (shortName) {
        remoteShortSet.add(shortName);
        remoteHashLines.push(`${shortName}=${hash}`);
      }
      if (fullRef === "refs/remotes/origin/master" || fullRef === "refs/remotes/origin/main") {
        baseCandidates.set(fullRef, { ref: shortName, hash });
      }
    }
  }
  const mainBase = baseCandidates.get("refs/remotes/origin/master") || baseCandidates.get("refs/remotes/origin/main") || baseCandidates.get("refs/heads/master") || baseCandidates.get("refs/heads/main") || { ref: "", hash: "" };
  return {
    localStdout: localLines.join("\n"),
    remoteStdout: remoteLines.join("\n"),
    remoteHashSig: remoteHashLines.sort().join("\n"),
    remoteShortSet,
    mainBase
  };
}
function unquoteGitPath(raw) {
  const bytes = [];
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\\" && i + 1 < raw.length) {
      const oct = raw.slice(i + 1, i + 4);
      if (/^[0-7]{3}$/.test(oct)) {
        bytes.push(parseInt(oct, 8));
        i += 3;
        continue;
      }
      const esc = { n: 10, t: 9, r: 13, b: 8, f: 12, "\\": 92, '"': 34 }[raw[i + 1]];
      if (esc !== void 0) {
        bytes.push(esc);
        i += 1;
        continue;
      }
    }
    bytes.push(...Buffer.from(raw[i], "utf8"));
  }
  return Buffer.from(bytes).toString("utf8");
}
function parsePorcelainLine(line) {
  const xy = line.slice(0, 2);
  let file = line.slice(3).trim();
  if (file.includes(" -> ")) {
    file = file.split(" -> ").pop().trim();
  }
  if (file.startsWith('"') && file.endsWith('"')) {
    file = unquoteGitPath(file.slice(1, -1));
  }
  const x = xy[0];
  const y = xy[1];
  const isConflict = xy === "UU" || xy === "AA" || xy === "DD" || xy === "AU" || xy === "UA" || xy === "DU" || xy === "UD";
  const isUntracked = xy === "??";
  const isStaged = !isConflict && !isUntracked && x !== " ";
  const isUnstaged = !isConflict && (isUntracked || y !== " ");
  return {
    xy,
    x,
    y,
    file,
    name: basename4(file),
    dir: dirname5(file) === "." ? "" : dirname5(file),
    isConflict,
    isUntracked,
    isStaged,
    isUnstaged,
    stagedCode: isStaged ? x : "",
    unstagedCode: isUntracked ? "U" : y !== " " ? y : ""
  };
}
function parseGitStatusOutput(stdout) {
  const statusLines = String(stdout || "").split(/\r?\n/).filter(Boolean);
  let ahead = 0;
  let behind = 0;
  let upstream = "";
  const files = [];
  for (const line of statusLines) {
    if (line.startsWith("## ")) {
      const mUp = line.match(/\.\.\.([^\s\[]+)/);
      if (mUp) upstream = mUp[1];
      const mAhead = line.match(/ahead (\d+)/);
      const mBehind = line.match(/behind (\d+)/);
      if (mAhead) ahead = Number(mAhead[1]);
      if (mBehind) behind = Number(mBehind[1]);
      continue;
    }
    files.push(parsePorcelainLine(line));
  }
  const stagedFiles = files.filter((f) => f.isStaged);
  const unstagedFiles = files.filter((f) => f.isUnstaged);
  const conflictFiles = files.filter((f) => f.isConflict);
  return {
    ahead,
    behind,
    upstream,
    files,
    stagedFiles,
    unstagedFiles,
    conflictFiles
  };
}
function fileHasConflictMarkers(absPath) {
  const fp = fsPath(absPath);
  try {
    if (!existsSync5(fp)) return true;
    const st = statSync3(fp);
    if (!st.isFile()) return true;
    if (st.size > 4 * 1024 * 1024) return false;
    const buf = readFileSync4(fp);
    if (buf.includes(0)) return true;
    const text = buf.toString("utf-8");
    return /^<{7}(?:\s|$)|^>{7}(?:\s|$)/m.test(text);
  } catch {
    return true;
  }
}
function refineConflictStatus(repoRoot, statusObj) {
  if (!statusObj || !Array.isArray(statusObj.conflictFiles) || !statusObj.conflictFiles.length) {
    return { ...statusObj, resolvedUnstagedCount: 0 };
  }
  const realConflicts = [];
  const resolvedUnstaged = [];
  for (const item of statusObj.conflictFiles) {
    const absPath = fsPath(join4(repoRoot, item.file));
    const stillConflicted = item.xy === "DD" || item.xy === "AU" || item.xy === "UA" || item.xy === "DU" || item.xy === "UD" ? existsSync5(absPath) ? fileHasConflictMarkers(absPath) : true : fileHasConflictMarkers(absPath);
    if (stillConflicted) {
      realConflicts.push(item);
    } else {
      resolvedUnstaged.push({
        ...item,
        isConflict: false,
        isUnstaged: true,
        resolvedConflict: true,
        unstagedCode: item.unstagedCode || "M"
      });
    }
  }
  if (!resolvedUnstaged.length) {
    return { ...statusObj, resolvedUnstagedCount: 0 };
  }
  const resolvedMap = new Map(resolvedUnstaged.map((r) => [r.file, r]));
  const nextFiles = statusObj.files.map((f) => resolvedMap.get(f.file) || f);
  const nextUnstaged = [...statusObj.unstagedFiles, ...resolvedUnstaged];
  return {
    ...statusObj,
    files: nextFiles,
    unstagedFiles: nextUnstaged,
    conflictFiles: realConflicts,
    resolvedUnstagedCount: resolvedUnstaged.length
  };
}
function parseRepoSnapshotParts({ currentBranch, headHash, statusObj, statusStdout, localStdout, remoteStdout, stashStdout, logStdout }) {
  const {
    ahead,
    behind,
    upstream,
    files,
    stagedFiles,
    unstagedFiles,
    conflictFiles,
    resolvedUnstagedCount = 0
  } = statusObj || parseGitStatusOutput(statusStdout);
  const localBranches = String(localStdout || "").split(/\r?\n/).filter(Boolean).map((line) => {
    const [name, hash, relTime, up, track, head, ...subj] = line.split("	");
    const trackStr = String(track || "");
    const aheadMatch = trackStr.match(/ahead\s+(\d+)/i);
    const behindMatch = trackStr.match(/behind\s+(\d+)/i);
    return {
      name,
      hash,
      relTime,
      upstream: up || "",
      ahead: aheadMatch ? Number(aheadMatch[1]) : 0,
      behind: behindMatch ? Number(behindMatch[1]) : 0,
      gone: /\[gone\]/i.test(trackStr),
      isCurrent: head === "*" || name === currentBranch,
      subject: subj.join("	")
    };
  }).sort((a, b) => {
    const rank = (x) => x.isCurrent ? 0 : x.name === "master" ? 1 : x.name === "main" ? 2 : 3;
    return rank(a) - rank(b);
  });
  const remoteBranches = String(remoteStdout || "").split(/\r?\n/).filter(Boolean).map((line) => {
    const [name, hash, relTime, ...subj] = line.split("	");
    return { name, hash, relTime, subject: subj.join("	") };
  }).filter((b) => !b.name.endsWith("/HEAD") && b.name.includes("/")).sort((a, b) => {
    const rank = (x) => {
      if (x.name === "origin/master") return 0;
      if (x.name.endsWith("/master")) return 1;
      if (x.name === "origin/main") return 2;
      if (x.name.endsWith("/main")) return 3;
      return 4;
    };
    return rank(a) - rank(b);
  });
  const stashes = String(stashStdout || "").split(/\r?\n/).filter(Boolean).map((line) => {
    const [ref, relTime, ...msg] = line.split("	");
    return { ref, relTime, message: msg.join("	") };
  });
  const commits = String(logStdout || "").split(/\r?\n/).filter(Boolean).map((line) => {
    const [hash, relTime, author, ...subj] = line.split("	");
    return { hash, relTime, author, subject: subj.join("	") };
  });
  return {
    currentBranch: currentBranch || (headHash ? `(detached @ ${headHash})` : "HEAD"),
    detached: !currentBranch,
    headHash,
    upstream,
    ahead,
    behind,
    changes: {
      total: files.length,
      staged: stagedFiles.length,
      unstaged: unstagedFiles.length,
      conflicts: conflictFiles.length,
      resolvedUnstagedCount,
      stagedFiles: stagedFiles.slice(0, 100),
      unstagedFiles: unstagedFiles.slice(0, 100),
      conflictFiles: conflictFiles.slice(0, 50),
      files: files.slice(0, 100)
    },
    localBranches,
    remoteBranches,
    stashes,
    commits
  };
}
var submodulesStateCache = /* @__PURE__ */ new Map();
var worktreeOtherCache = /* @__PURE__ */ new Map();
var SILENT_POLL_CACHE_TTL_MS = process.platform === "win32" ? 25e3 : 4e3;
async function getSubmodulesState(repoRoot, { isSilentPoll = false } = {}) {
  const cacheKey = wtPathKey(repoRoot);
  if (isSilentPoll) {
    const cached = submodulesStateCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < SILENT_POLL_CACHE_TTL_MS) {
      return cached.value;
    }
  }
  const subPaths = await getSubmodulePaths(repoRoot);
  if (!subPaths.length) {
    submodulesStateCache.set(cacheKey, { ts: Date.now(), value: [] });
    return [];
  }
  const results = await Promise.all(
    subPaths.map(async (relPath) => {
      const subAbs = join4(repoRoot, relPath);
      if (!existsSync5(join4(subAbs, ".git"))) return null;
      const [headInfo, statusRes, refsInfo, stashRes, logRes] = await Promise.all([
        readHeadAndGitDir(subAbs),
        runGit(subAbs, ["status", "--porcelain=v1", "-b", "-unormal"]).catch(() => ({ stdout: "" })),
        readAllRefsOnce(subAbs),
        runGit(subAbs, ["stash", "list", "--format=%gd	%cr	%gs"]).catch(() => ({ stdout: "" })),
        runGit(subAbs, ["log", "-n", "12", "--format=%h	%cr	%an	%s"]).catch(() => ({ stdout: "" }))
      ]);
      const { currentBranch, headHash } = headInfo;
      const parts = parseRepoSnapshotParts({
        currentBranch,
        headHash,
        statusStdout: statusRes.stdout,
        localStdout: refsInfo.localStdout,
        remoteStdout: refsInfo.remoteStdout,
        stashStdout: stashRes.stdout,
        logStdout: logRes.stdout
      });
      return {
        name: basename4(relPath),
        relPath,
        path: subAbs,
        rawStatus: `${currentBranch}\0${headHash}\0${statusRes.stdout}\0${refsInfo.localStdout}\0${stashRes.stdout}\0${logRes.stdout}`,
        ...parts
      };
    })
  );
  const filtered = results.filter(Boolean);
  submodulesStateCache.set(cacheKey, { ts: Date.now(), value: filtered });
  return filtered;
}
function findMrScriptPath(repoRoot) {
  const defaultPath = join4(repoRoot, "scripts", "create-mr-batch.js");
  if (existsSync5(defaultPath)) return defaultPath;
  try {
    const pkgPath = join4(repoRoot, "package.json");
    if (existsSync5(pkgPath)) {
      const pkg = JSON.parse(readFileSync4(pkgPath, "utf-8"));
      const mrCmd = String(pkg?.scripts?.mr || "").trim();
      const m = mrCmd.match(/(?:^|\s)node\s+["']?([^\s"']+\.(?:js|mjs|cjs))["']?/i);
      if (m && m[1]) {
        const resolved = isAbsolute3(m[1]) ? m[1] : resolve5(repoRoot, m[1]);
        if (existsSync5(resolved)) return resolved;
      }
    }
  } catch {
  }
  return "";
}
function detectMrModsName(repoRoot, submodules = []) {
  const fromSubmodule = submodules.find((s) => s?.path && existsSync5(join4(repoRoot, s.path)));
  if (fromSubmodule) return fromSubmodule.path;
  const gitmodulesPath = join4(repoRoot, ".gitmodules");
  if (existsSync5(gitmodulesPath)) {
    try {
      const gm = readFileSync4(gitmodulesPath, "utf-8");
      for (const m of gm.matchAll(/^\s*path\s*=\s*(.+)$/gm)) {
        const subRel = m[1].trim();
        if (subRel && existsSync5(join4(repoRoot, subRel))) return subRel;
      }
    } catch {
    }
  }
  const scriptPath = join4(repoRoot, "scripts", "create-mr-batch.js");
  if (existsSync5(scriptPath)) {
    try {
      const text = readFileSync4(scriptPath, "utf-8");
      const m = text.match(/path\.join\(\s*ROOT_DIR\s*,\s*['"]([^'"]+)['"]\s*\)/);
      if (m && m[1] && existsSync5(join4(repoRoot, m[1]))) return m[1];
    } catch {
    }
  }
  return "";
}
function parseWorktreePorcelain(stdout) {
  const blocks = String(stdout || "").trim().split(/\n\n+/).filter(Boolean);
  const items = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const lines = blocks[i].split(/\r?\n/);
    const item = {
      path: "",
      head: "",
      branch: "",
      detached: false,
      bare: false,
      locked: false,
      lockReason: "",
      prunable: false,
      isMain: i === 0
    };
    for (const line of lines) {
      if (line.startsWith("worktree ")) item.path = line.slice(9).trim();
      else if (line.startsWith("HEAD ")) item.head = line.slice(5).trim();
      else if (line.startsWith("branch ")) item.branch = line.slice(7).trim().replace(/^refs\/heads\//, "");
      else if (line === "detached") item.detached = true;
      else if (line === "bare") item.bare = true;
      else if (line === "locked") item.locked = true;
      else if (line.startsWith("locked ")) {
        item.locked = true;
        item.lockReason = line.slice(7).trim();
      } else if (line.startsWith("prunable")) item.prunable = true;
    }
    if (item.path && !item.bare) items.push(item);
  }
  return items;
}
async function getWorktreesBasic(repoRoot) {
  const { stdout } = await runGit(repoRoot, ["worktree", "list", "--porcelain"]).catch(() => ({ stdout: "" }));
  return parseWorktreePorcelain(stdout);
}
function collectRouterTitles(repoRoot, filePaths) {
  const routerDir = join4(repoRoot, "src", "router");
  if (!existsSync5(routerDir)) return [];
  const tokens = /* @__PURE__ */ new Set();
  for (const fp of filePaths) {
    const m = fp.match(/^src\/views\/(.+)$/);
    if (!m) continue;
    const parts = m[1].split("/").filter(Boolean);
    for (const seg of parts) {
      const clean = seg.replace(/\.(vue|js|ts|jsx|tsx)$/i, "");
      if (clean && !["index", "components", "hooks", "utils", "config", "detail", "orderDetail", "enclosure"].includes(clean)) {
        tokens.add(clean);
      }
    }
  }
  if (!tokens.size) return [];
  const results = [];
  const seen = /* @__PURE__ */ new Set();
  const walk = (dir) => {
    let entries = [];
    try {
      entries = readdirSync2(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join4(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (ent.isFile() && /\.(js|ts)$/.test(ent.name)) {
        let content = "";
        try {
          content = readFileSync4(full, "utf-8");
        } catch {
          continue;
        }
        for (const tok of tokens) {
          if (!content.includes(tok)) continue;
          const idx = content.indexOf(tok);
          const snippet = content.slice(Math.max(0, idx - 240), Math.min(content.length, idx + 420));
          const titleMatch = snippet.match(/title\s*:\s*['"`]([^'"`]+)['"`]/);
          if (titleMatch) {
            const key = `${tok}=>${titleMatch[1]}`;
            if (!seen.has(key)) {
              seen.add(key);
              results.push(`${tok}: ${titleMatch[1]}`);
            }
          }
        }
      }
    }
  };
  walk(routerDir);
  return results.slice(0, 12);
}
var gitUserCache = /* @__PURE__ */ new Map();
async function getGitCurrentUser(repoRoot) {
  const now = Date.now();
  const cached = gitUserCache.get(repoRoot);
  if (cached && now - cached.at < 6e4) return cached.user;
  const [nameRes, emailRes] = await Promise.all([
    runGit(repoRoot, ["config", "user.name"]).catch(() => ({ stdout: "" })),
    runGit(repoRoot, ["config", "user.email"]).catch(() => ({ stdout: "" }))
  ]);
  const user = {
    name: String(nameRes.stdout || "").trim(),
    email: String(emailRes.stdout || "").trim().toLowerCase()
  };
  gitUserCache.set(repoRoot, { at: now, user });
  return user;
}
function isSameGitUser(author, email, currentUser) {
  if (!currentUser) return false;
  const cleanEmail = String(email || "").replace(/^<|>$/g, "").trim().toLowerCase();
  if (currentUser.email && cleanEmail && cleanEmail === currentUser.email) return true;
  if (currentUser.name && author && String(author).trim().toLowerCase() === currentUser.name.toLowerCase()) return true;
  return false;
}
async function fetchRemoteBranch(repoRoot, branch) {
  if (!branch || !branch.includes("/")) return false;
  const slashIdx = branch.indexOf("/");
  const remoteName = branch.slice(0, slashIdx);
  const remoteRef = branch.slice(slashIdx + 1);
  if (!remoteName || !remoteRef) return false;
  try {
    await runGit(repoRoot, ["fetch", remoteName, `+refs/heads/${remoteRef}:refs/remotes/${remoteName}/${remoteRef}`], 6e4);
  } catch {
    await runGit(repoRoot, ["fetch", remoteName, remoteRef], 6e4);
  }
  return true;
}
async function fastForwardLocalBranch(repoRoot, remoteBranch, localBranch) {
  if (!remoteBranch || !localBranch) return false;
  const curRes = await runGit(repoRoot, ["branch", "--show-current"]).catch(() => ({ stdout: "" }));
  if (localBranch === curRes.stdout.trim()) return false;
  try {
    await runGit(repoRoot, ["merge-base", "--is-ancestor", localBranch, remoteBranch]);
    await runGit(repoRoot, ["branch", "-f", localBranch, remoteBranch]);
    return true;
  } catch {
    return false;
  }
}
var submodulePathsCache = /* @__PURE__ */ new Map();
async function getSubmodulePaths(repoRoot) {
  const gmPath = join4(repoRoot, ".gitmodules");
  if (!existsSync5(gmPath)) return [];
  try {
    const mtimeMs = statSync3(gmPath).mtimeMs;
    const key = wtPathKey(repoRoot);
    const cached = submodulePathsCache.get(key);
    if (cached && cached.mtimeMs === mtimeMs) return cached.paths;
    const { stdout } = await runGit(repoRoot, [
      "config",
      "--file",
      ".gitmodules",
      "--get-regexp",
      "^submodule\\..*\\.path$"
    ]);
    const paths = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).map((line) => line.replace(/^submodule\..*?\.path\s+/, "").trim()).filter(Boolean);
    submodulePathsCache.set(key, { mtimeMs, paths });
    return paths;
  } catch {
    return [];
  }
}
async function stageAllExcludingSubmodules(repoRoot) {
  const subPaths = await getSubmodulePaths(repoRoot);
  if (!subPaths.length) {
    await runGit(repoRoot, ["add", "-A"]);
    return;
  }
  const excludes = subPaths.map((p) => `:(exclude)${p}`);
  await runGit(repoRoot, ["add", "-A", "--", ".", ...excludes]);
}

// src/server/zentao/index.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { existsSync as existsSync6, readdirSync as readdirSync3, readFileSync as readFileSync5 } from "node:fs";
import { join as join5, resolve as resolve6 } from "node:path";
import { homedir as homedir4 } from "node:os";
var ZENTAO_BINDINGS_FILE = join5(homedir4(), ".gemini", "git-branches-zentao.json");
var TASK_SOURCE_FILE = join5(homedir4(), ".gemini", "git-branches-task-source.json");
var ANTIGRAVITY_MCP_CONFIG_FILE = join5(homedir4(), ".gemini", "config", "mcp_config.json");
var DEVCOLLAB_MCP_SERVER_KEY = "devcollab";
function normalizeDevCollabMcpUrl(baseUrl) {
  const clean = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  return clean.endsWith("/mcp") ? clean : `${clean}/mcp`;
}
function readMcpConfigObjectSafe() {
  if (!existsSync6(ANTIGRAVITY_MCP_CONFIG_FILE)) {
    return { ok: true, exists: false, data: { mcpServers: {} } };
  }
  try {
    const raw = readFileSync5(ANTIGRAVITY_MCP_CONFIG_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return { ok: false, exists: true, error: "mcp_config.json 根节点不是 JSON 对象" };
    }
    const mcpServers = parsed.mcpServers && typeof parsed.mcpServers === "object" && !Array.isArray(parsed.mcpServers) ? parsed.mcpServers : {};
    return { ok: true, exists: true, data: { ...parsed, mcpServers } };
  } catch (err) {
    return { ok: false, exists: true, error: err?.message || "解析 mcp_config.json 失败" };
  }
}
function getDevCollabMcpStatus(baseUrl = "") {
  const expectedUrl = normalizeDevCollabMcpUrl(baseUrl);
  const loaded = readMcpConfigObjectSafe();
  if (!loaded.ok) {
    return {
      configured: false,
      matchesUrl: false,
      url: "",
      expectedUrl,
      hasAuthHeader: false,
      path: ANTIGRAVITY_MCP_CONFIG_FILE,
      error: loaded.error
    };
  }
  const entry = loaded.data.mcpServers[DEVCOLLAB_MCP_SERVER_KEY];
  const url = entry && typeof entry === "object" ? String(entry.url || entry.serverUrl || "").trim() : "";
  const hasAuthHeader = Boolean(
    entry && typeof entry === "object" && entry.headers && typeof entry.headers === "object" && Object.keys(entry.headers).some((k) => k.toLowerCase() === "authorization" && String(entry.headers[k] || "").trim())
  );
  const configured = Boolean(entry && typeof entry === "object" && url);
  const matchesUrl = Boolean(configured && expectedUrl && url.replace(/\/+$/, "") === expectedUrl);
  return {
    configured,
    matchesUrl,
    url,
    expectedUrl,
    hasAuthHeader,
    path: ANTIGRAVITY_MCP_CONFIG_FILE
  };
}
function syncDevCollabMcpConfig({ baseUrl, token, remove = false }) {
  const loaded = readMcpConfigObjectSafe();
  if (!loaded.ok) {
    return { ok: false, error: loaded.error || "无法读取 mcp_config.json" };
  }
  const nextServers = { ...loaded.data.mcpServers };
  if (remove) {
    delete nextServers[DEVCOLLAB_MCP_SERVER_KEY];
  } else {
    const mcpUrl = normalizeDevCollabMcpUrl(baseUrl);
    const cleanToken = String(token || "").trim();
    if (!mcpUrl) return { ok: false, error: "缺少研发协作平台地址，无法写入 MCP 配置" };
    if (!cleanToken) return { ok: false, error: "缺少访问令牌（PAT），无法写入 MCP 配置" };
    nextServers[DEVCOLLAB_MCP_SERVER_KEY] = {
      url: mcpUrl,
      headers: {
        Authorization: `Bearer ${cleanToken}`
      }
    };
  }
  const nextConfig = { ...loaded.data, mcpServers: nextServers };
  const ok = writeJsonFileSafe(ANTIGRAVITY_MCP_CONFIG_FILE, nextConfig);
  if (!ok) return { ok: false, error: "写入 mcp_config.json 失败" };
  return { ok: true, mcp: getDevCollabMcpStatus(baseUrl) };
}
function parseMcpJsonResponse(rawText) {
  const trimmed = String(rawText || "").trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("{")) {
    try {
      return JSON.parse(trimmed);
    } catch {
      return null;
    }
  }
  const dataLines = trimmed.split(/\r?\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).filter(Boolean);
  for (let i = dataLines.length - 1; i >= 0; i--) {
    try {
      return JSON.parse(dataLines[i]);
    } catch {
    }
  }
  return null;
}
async function testDevCollabMcpConnection({ baseUrl, token, timeoutMs = 6e3 }) {
  const mcpUrl = normalizeDevCollabMcpUrl(baseUrl);
  const cleanToken = String(token || "").trim();
  if (!mcpUrl || !cleanToken) {
    return { ok: false, url: mcpUrl, toolCount: 0, error: "缺少平台地址或访问令牌" };
  }
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${cleanToken}`
  };
  try {
    const initRes = await fetch(mcpUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "git-panel", version: "2.0.0" }
        }
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const initJson = parseMcpJsonResponse(await initRes.text().catch(() => ""));
    if (!initRes.ok || initJson?.error) {
      return {
        ok: false,
        url: mcpUrl,
        toolCount: 0,
        error: initJson?.error?.message || `MCP HTTP ${initRes.status}`
      };
    }
    const sid = initRes.headers.get("mcp-session-id");
    const listHeaders = sid ? { ...headers, "Mcp-Session-Id": sid } : headers;
    const listRes = await fetch(mcpUrl, {
      method: "POST",
      headers: listHeaders,
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
      signal: AbortSignal.timeout(timeoutMs)
    });
    const listJson = parseMcpJsonResponse(await listRes.text().catch(() => ""));
    const tools = Array.isArray(listJson?.result?.tools) ? listJson.result.tools : [];
    return {
      ok: true,
      url: mcpUrl,
      serverName: String(initJson?.result?.serverInfo?.name || "devcollab-mcp"),
      toolCount: tools.length
    };
  } catch (err) {
    return {
      ok: false,
      url: mcpUrl,
      toolCount: 0,
      error: err?.message || "连接 MCP 失败"
    };
  }
}
var ZT_TASK_STATUS_LABELS = {
  wait: "未开始",
  doing: "进行中",
  done: "已完成",
  pause: "已暂停",
  cancel: "已取消",
  closed: "已关闭"
};
var ZT_BUG_STATUS_LABELS = {
  active: "激活",
  resolved: "已解决",
  closed: "已关闭"
};
var DC_TASK_STATE_MAP = {
  pending: { status: "wait", label: "未开始" },
  in_progress: { status: "doing", label: "进行中" },
  blocked: { status: "pause", label: "已阻塞" },
  testing: { status: "done", label: "开发完成" },
  in_test: { status: "done", label: "测试中" },
  completed: { status: "done", label: "已完成" },
  released: { status: "done", label: "已发布" },
  cancelled: { status: "cancel", label: "已取消" }
};
var DC_DEFECT_STATE_MAP = {
  triage: { status: "active", label: "待处理" },
  in_progress: { status: "active", label: "修复中" },
  retest: { status: "resolved", label: "已解决" },
  closed: { status: "closed", label: "已关闭" }
};
var devCollabLiveCache = {
  at: 0,
  cacheKey: "",
  items: [],
  projects: [],
  people: [],
  warning: ""
};
var DEVCOLLAB_REQ_BUGS_TTL_MS = 6e4;
var devCollabReqBugsCache = /* @__PURE__ */ new Map();
var devCollabReqBugsInflight = /* @__PURE__ */ new Map();
var DEVCOLLAB_BOUND_SYNC_TTL_MS = 3e4;
var devCollabBoundItemCache = /* @__PURE__ */ new Map();
var devCollabBoundItemInflight = /* @__PURE__ */ new Map();
function reqBugsCacheKey(baseUrl, assigneeId, projectId, requirementId) {
  return `${String(baseUrl || "").trim().replace(/\/+$/, "")}|${String(assigneeId || "").trim()}|${String(projectId || "").trim()}|${String(requirementId || "").trim()}`;
}
function invalidateDevCollabReqBugsCache(projectId = "", requirementId = "") {
  if (!projectId && !requirementId) {
    devCollabReqBugsCache.clear();
    devCollabBoundItemCache.clear();
    return;
  }
  const suffix = `|${String(projectId || "").trim()}|${String(requirementId || "").trim()}`;
  for (const key of devCollabReqBugsCache.keys()) {
    if (requirementId && key.endsWith(`|${String(requirementId).trim()}`)) {
      devCollabReqBugsCache.delete(key);
    } else if (projectId && requirementId && key.endsWith(suffix)) {
      devCollabReqBugsCache.delete(key);
    }
  }
  for (const [k, entry] of devCollabBoundItemCache.entries()) {
    const it = entry?.item;
    if (!it) {
      devCollabBoundItemCache.delete(k);
      continue;
    }
    if (requirementId && String(it.story || "").trim() === String(requirementId).trim() || projectId && String(it.projectId || "").trim() === String(projectId).trim()) {
      devCollabBoundItemCache.delete(k);
    }
  }
}
function maskSecretToken(token) {
  const s = String(token || "").trim();
  if (!s) return "";
  if (s.length <= 12) return `${s.slice(0, 4)}****`;
  return `${s.slice(0, 8)}****${s.slice(-4)}`;
}
function normalizeTaskSourceConfig(raw) {
  const srcObj = raw && typeof raw === "object" ? raw : {};
  const provider = ["devcollab", "zentao"].includes(srcObj.provider) ? srcObj.provider : "none";
  const dc = srcObj.devcollab && typeof srcObj.devcollab === "object" ? srcObj.devcollab : {};
  const zt = srcObj.zentao && typeof srcObj.zentao === "object" ? srcObj.zentao : {};
  const projectIds = Array.isArray(dc.projectIds) ? [...new Set(dc.projectIds.map((x) => String(x || "").trim()).filter(Boolean))] : [];
  return {
    version: 1,
    provider,
    devcollab: {
      baseUrl: String(dc.baseUrl || "").trim().replace(/\/+$/, ""),
      token: String(dc.token || "").trim(),
      assigneeId: String(dc.assigneeId || "").trim(),
      assigneeName: String(dc.assigneeName || "").trim(),
      projectIds
    },
    zentao: {
      baseUrl: String(zt.baseUrl || "").trim().replace(/\/+$/, ""),
      account: String(zt.account || "").trim(),
      password: String(zt.password || ""),
      token: String(zt.token || "").trim(),
      realname: String(zt.realname || "").trim()
    }
  };
}
function readTaskSourceConfig(opts = {}) {
  const data = readJsonSafe(TASK_SOURCE_FILE, opts);
  return normalizeTaskSourceConfig(data);
}
function writeTaskSourceConfig(nextCfg) {
  const normalized = normalizeTaskSourceConfig(nextCfg);
  const ok = writeJsonFileSafe(TASK_SOURCE_FILE, normalized);
  devCollabLiveCache = { at: 0, cacheKey: "", items: [], projects: [], people: [], warning: "" };
  devCollabReqBugsCache.clear();
  devCollabBoundItemCache.clear();
  zentaoLiveCache = { at: 0, cacheKey: "", items: [], warning: "" };
  zentaoTokenCache.clear();
  return { ok, config: normalized };
}
function getTaskSourceSummary(opts = {}) {
  const cfg = readTaskSourceConfig(opts);
  const devcollabConfigured = Boolean(cfg.devcollab.baseUrl && cfg.devcollab.token && cfg.devcollab.assigneeId);
  const zentaoConfigured = Boolean(cfg.zentao.baseUrl && cfg.zentao.account && (cfg.zentao.password || cfg.zentao.token));
  const activeProvider = cfg.provider === "devcollab" && devcollabConfigured ? "devcollab" : cfg.provider === "zentao" && zentaoConfigured ? "zentao" : "";
  const label = activeProvider === "devcollab" ? "研发协作平台" : activeProvider === "zentao" ? "禅道" : "未启用";
  return {
    available: Boolean(activeProvider),
    provider: cfg.provider,
    activeProvider,
    label,
    devcollabConfigured,
    devcollabBaseUrl: cfg.devcollab.baseUrl,
    zentaoConfigured,
    zentaoBaseUrl: cfg.zentao.baseUrl,
    zentaoAccount: cfg.zentao.account,
    zentaoRealname: cfg.zentao.realname,
    assigneeId: cfg.devcollab.assigneeId,
    assigneeName: cfg.devcollab.assigneeName,
    projectIds: cfg.devcollab.projectIds
  };
}
function normZtRepoKey(p) {
  if (!p) return "";
  const raw = stripWinLongPrefix(uriToPath(String(p)));
  const cleaned = resolve6(raw).replace(/\\/g, "/").replace(/\/+$/, "");
  return process.platform === "win32" ? cleaned.toLowerCase() : cleaned;
}
function ztBindingKey(mainRepoRoot, branchName) {
  return `${normZtRepoKey(mainRepoRoot)}::${String(branchName || "").trim()}`;
}
function readLocalZentaoBindingsStore(opts = {}) {
  const data = readJsonSafe(ZENTAO_BINDINGS_FILE, opts);
  return {
    version: 1,
    bindings: data?.bindings && typeof data.bindings === "object" ? data.bindings : {},
    unbound: data?.unbound && typeof data.unbound === "object" ? data.unbound : {}
  };
}
function writeLocalZentaoBindingsStore(store) {
  writeJsonFileSafe(ZENTAO_BINDINGS_FILE, store);
}
function extractBindingItems(rec) {
  if (!rec || typeof rec !== "object") return [];
  if (Array.isArray(rec.items) && rec.items.length) {
    return rec.items.filter((it) => it && typeof it === "object" && (it.id || it.key));
  }
  if (rec.id || rec.key) {
    const { items: _ignored, ...rest } = rec;
    return [rest];
  }
  return [];
}
function buildStoredBindingRecord(items, branchName, worktreePath = "") {
  const deduped = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of Array.isArray(items) ? items : []) {
    if (!raw || typeof raw !== "object") continue;
    const { items: _nested, relatedBugs: _bugs, source: _src, ...clean } = raw;
    const key = String(clean.key || `${clean.provider === "zentao" ? "" : "dc:"}${clean.type || "task"}:${clean.id || ""}`).trim();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    deduped.push({ ...clean, key });
  }
  if (!deduped.length) return null;
  return {
    ...deduped[0],
    items: deduped,
    branchName,
    worktreePath,
    boundAt: (/* @__PURE__ */ new Date()).toISOString()
  };
}
var DC_UUID_RE = /^[0-9a-f-]{36}$/i;
function buildDevCollabItemUrl({
  baseUrl = "",
  type = "task",
  projectId = "",
  id = "",
  requirementId = ""
}) {
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!cleanBase) return "";
  const pid = String(projectId || "").trim();
  const itemId = String(id || "").trim();
  if (!DC_UUID_RE.test(pid) || !DC_UUID_RE.test(itemId)) {
    return `${cleanBase}/`;
  }
  const kind = ["bug", "defect"].includes(String(type || "").toLowerCase()) ? "defect" : "task";
  const reqId = String(requirementId || "").trim();
  const dVal = DC_UUID_RE.test(reqId) ? `${kind}:${pid}:${itemId}::${reqId}` : `${kind}:${pid}:${itemId}`;
  const params = new URLSearchParams();
  params.set("area", "mywork");
  params.set("d", dVal);
  return `${cleanBase}/?${params.toString()}`;
}
function normalizeZtItem(raw, fallbackType = "task", baseUrl = "") {
  if (!raw || typeof raw !== "object") return null;
  const type = String(raw.itemType || raw.type || fallbackType).toLowerCase() === "bug" ? "bug" : "task";
  const strId = String(raw.id || "").trim();
  if (!strId) return null;
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  const code = String(raw.code || "").trim();
  const displayId = String(raw.displayId || code || (strId.length > 10 ? `#${strId.slice(0, 8)}` : `#${strId}`)).trim();
  const status = String(raw.status || "").trim();
  const statusMap = type === "bug" ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = String(raw.statusLabel || statusMap[status] || status || "").trim();
  const title = String(raw.title || raw.name || `${type === "bug" ? "缺陷" : "任务"} ${displayId}`).trim();
  const story = String(raw.story || raw.requirementId || "").trim();
  const projectId = String(raw.projectId || "").trim();
  const itemProvider = raw.provider === "zentao" ? "zentao" : "devcollab";
  const defaultPrefix = itemProvider === "zentao" ? "zt" : "dc";
  let url = String(raw.url || (cleanBase ? `${cleanBase}/` : "")).trim();
  if (itemProvider === "devcollab") {
    const derivedBase = cleanBase || (url ? url.replace(/[?#].*$/, "").replace(/\/+$/, "") : "");
    const deepUrl = buildDevCollabItemUrl({
      baseUrl: derivedBase,
      type,
      projectId,
      id: strId,
      requirementId: story
    });
    if (deepUrl) url = deepUrl;
  }
  return {
    provider: itemProvider,
    key: String(raw.key || (itemProvider === "zentao" ? `${type}:${strId}` : `${defaultPrefix}:${type}:${strId}`)),
    type,
    id: strId,
    code,
    displayId,
    title,
    status,
    statusLabel,
    rawState: String(raw.rawState || "").trim(),
    story,
    storyCode: String(raw.storyCode || "").trim(),
    storyTitle: String(raw.storyTitle || "").trim(),
    projectId,
    projectName: String(raw.projectName || "").trim(),
    assigneeId: String(raw.assigneeId || "").trim(),
    assigneeName: String(raw.assigneeName || "").trim(),
    backendName: String(raw.backendName || "").trim(),
    url,
    scopeTag: String(raw.scopeTag || "").trim()
  };
}
function getCachedRelatedBugsForBinding(binding, dcBase, selfAssigneeId = "") {
  if (!binding || binding.provider !== "devcollab") return [];
  const projectId = String(binding.projectId || "").trim();
  const story = String(binding.story || "").trim();
  const aid = String(selfAssigneeId || "").trim();
  const cached = aid && projectId && story ? devCollabReqBugsCache.get(reqBugsCacheKey(dcBase, aid, projectId, story))?.bugs || [] : [];
  if (binding.type === "bug") {
    const list = [];
    const seen = /* @__PURE__ */ new Set();
    const rawState = String(binding.rawState || "").trim().toLowerCase();
    const isSelfActive = binding.status === "active" || ["triage", "in_progress"].includes(rawState);
    const bindingAid = String(binding.assigneeId || "").trim();
    const isMine = !aid || !bindingAid || bindingAid === aid;
    if (isSelfActive && isMine && binding.id) {
      const selfId = String(binding.id);
      seen.add(selfId);
      list.push({
        id: selfId,
        code: String(binding.code || "").trim(),
        displayId: String(binding.displayId || binding.code || `#${selfId.slice(0, 8)}`).trim(),
        title: String(binding.title || binding.displayId || `缺陷 ${selfId.slice(0, 8)}`).trim(),
        status: "active",
        statusLabel: String(binding.statusLabel || DC_DEFECT_STATE_MAP[rawState]?.label || "待处理").trim(),
        rawState: rawState || "in_progress",
        assigneeId: String(binding.assigneeId || "").trim(),
        assigneeName: String(binding.assigneeName || "").trim(),
        story,
        projectId,
        url: buildDevCollabItemUrl({ baseUrl: dcBase, type: "bug", projectId, id: selfId, requirementId: story }) || String(binding.url || "").trim()
      });
    }
    for (const b of cached) {
      if (b?.id && !seen.has(String(b.id))) {
        seen.add(String(b.id));
        list.push(b);
      }
    }
    return list;
  }
  return cached;
}
async function fetchSingleDevCollabBoundItem(dcCfg, rawItem, {
  baseUrl = "",
  peopleMap = null,
  reqMap = null,
  reqBackendMap = null,
  forceRefresh = false
} = {}) {
  const id = String(rawItem?.id || "").trim();
  if (!id) return null;
  const type = rawItem?.type === "bug" ? "bug" : "task";
  const recKey = String(rawItem?.key || `dc:${type}:${id}`).trim();
  const cleanBase = String(baseUrl || dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const now = Date.now();
  const cached = devCollabBoundItemCache.get(recKey);
  if (!forceRefresh && cached && now - cached.at < DEVCOLLAB_BOUND_SYNC_TTL_MS) {
    return cached.item;
  }
  const inflight = devCollabBoundItemInflight.get(recKey);
  if (inflight) {
    return inflight;
  }
  const p = (async () => {
    try {
      if (type === "bug") {
        const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(id)}`, { timeoutMs: 6e3 });
        if (!dRes.ok || !dRes.data?.id) return null;
        const d = dRes.data;
        const rawState2 = String(d.state || "triage").trim().toLowerCase();
        const st2 = DC_DEFECT_STATE_MAP[rawState2] || { status: "active", label: rawState2 || "待处理" };
        const defAssigneeId = String(d.assigneeId || "").trim();
        const assigneeName2 = String(d.assigneeName || peopleMap?.get(defAssigneeId)?.name || "").trim();
        const story2 = String(d.requirementId || rawItem?.story || "").trim();
        const req2 = story2 && reqMap ? reqMap.get(story2) : null;
        const reqTitle2 = req2?.currentContent?.content?.title || req2?.currentContent?.fullContent?.title || rawItem?.storyTitle || "";
        const projectId2 = String(d.projectId || rawItem?.projectId || "").trim();
        const backendName2 = story2 && reqBackendMap?.get(story2) || rawItem?.backendName || "";
        const item2 = normalizeZtItem(
          {
            provider: "devcollab",
            itemType: "bug",
            id: String(d.id),
            code: String(d.code || rawItem?.code || "").trim(),
            title: String(d.title || d.code || rawItem?.title || `缺陷 ${String(d.id).slice(0, 8)}`).trim(),
            status: st2.status,
            statusLabel: st2.label,
            rawState: rawState2,
            story: story2,
            storyCode: String(d.requirementCode || req2?.code || rawItem?.storyCode || "").trim(),
            storyTitle: String(reqTitle2 || "").trim(),
            projectId: projectId2,
            projectName: String(rawItem?.projectName || "").trim(),
            assigneeId: defAssigneeId,
            assigneeName: assigneeName2,
            backendName: String(backendName2 || "").trim(),
            url: cleanBase ? `${cleanBase}/` : String(rawItem?.url || ""),
            scopeTag: "bound"
          },
          "bug",
          cleanBase
        );
        if (item2) devCollabBoundItemCache.set(recKey, { at: Date.now(), item: item2 });
        return item2;
      }
      const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(id)}`, { timeoutMs: 6e3 });
      const task = tRes.data?.task || (tRes.data?.id ? tRes.data : null);
      if (!tRes.ok || !task?.id) return null;
      const content = task.content && typeof task.content === "object" ? task.content : {};
      const rawState = String(task.state || "pending").trim().toLowerCase();
      const st = DC_TASK_STATE_MAP[rawState] || { status: "doing", label: rawState || "进行中" };
      const taskAssigneeId = String(content.assigneeId || task.assigneeId || "").trim();
      const assigneeName = String(peopleMap?.get(taskAssigneeId)?.name || rawItem?.assigneeName || "").trim();
      const story = String(task.requirementId || rawItem?.story || "").trim();
      const req = story && reqMap ? reqMap.get(story) : null;
      const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || rawItem?.storyTitle || "";
      const projectId = String(task.projectId || rawItem?.projectId || "").trim();
      const backendName = story && reqBackendMap?.get(story) || rawItem?.backendName || "";
      const item = normalizeZtItem(
        {
          provider: "devcollab",
          itemType: "task",
          id: String(task.id),
          code: String(task.code || rawItem?.code || "").trim(),
          title: String(content.title || task.code || rawItem?.title || `任务 ${String(task.id).slice(0, 8)}`).trim(),
          status: st.status,
          statusLabel: st.label,
          rawState,
          story,
          storyCode: String(req?.code || rawItem?.storyCode || "").trim(),
          storyTitle: String(reqTitle || "").trim(),
          projectId,
          projectName: String(rawItem?.projectName || "").trim(),
          assigneeId: taskAssigneeId,
          assigneeName,
          backendName: String(backendName || "").trim(),
          url: cleanBase ? `${cleanBase}/` : String(rawItem?.url || ""),
          scopeTag: "bound"
        },
        "task",
        cleanBase
      );
      if (item) devCollabBoundItemCache.set(recKey, { at: Date.now(), item });
      return item;
    } catch {
      return null;
    }
  })();
  devCollabBoundItemInflight.set(recKey, p);
  try {
    return await p;
  } finally {
    if (devCollabBoundItemInflight.get(recKey) === p) {
      devCollabBoundItemInflight.delete(recKey);
    }
  }
}
async function syncDevCollabBoundStoreItems(dcCfg, seedByKey = /* @__PURE__ */ new Map(), {
  forceRefresh = false,
  peopleMap = null,
  reqMap = null,
  reqBackendMap = null,
  onlyKeys = null
} = {}) {
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const byKey = new Map(seedByKey);
  if (!baseUrl || !dcCfg?.token) return { changed: false, byKey };
  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  const missingByKey = /* @__PURE__ */ new Map();
  for (const rec of Object.values(store.bindings || {})) {
    if (!rec) continue;
    for (const it of extractBindingItems(rec)) {
      if (!it || it.provider !== "devcollab" && !String(it.key || "").startsWith("dc:")) continue;
      const recKey = String(it.key || `dc:${it.type || "task"}:${it.id}`).trim();
      if (!recKey || !it.id) continue;
      if (onlyKeys && onlyKeys.size > 0 && !onlyKeys.has(recKey)) continue;
      if (!byKey.has(recKey) && !missingByKey.has(recKey)) {
        missingByKey.set(recKey, { ...it, key: recKey });
      }
    }
  }
  if (missingByKey.size > 0) {
    const missingList = Array.from(missingByKey.values());
    await runWithConcurrency(missingList, 4, async (rawItem) => {
      const fresh = await fetchSingleDevCollabBoundItem(dcCfg, rawItem, {
        baseUrl,
        peopleMap,
        reqMap,
        reqBackendMap,
        forceRefresh
      });
      if (fresh?.key) {
        byKey.set(fresh.key, fresh);
      }
    });
  }
  if (!byKey.size) return { changed: false, byKey };
  const latestStore = readLocalZentaoBindingsStore({ bypassCache: true });
  const selfId = String(dcCfg?.assigneeId || "").trim();
  let changed = false;
  for (const [k, rec] of Object.entries(latestStore.bindings || {})) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    let recChanged = false;
    const nextItems = [];
    for (const it of items) {
      const recKey = String(it.key || `dc:${it.type || "task"}:${it.id}`).trim();
      const hit = byKey.get(recKey);
      if (!hit) {
        nextItems.push(it);
        continue;
      }
      const nextBackend = hit.backendName || it.backendName || "";
      const nextAssigneeId = hit.assigneeId !== void 0 ? String(hit.assigneeId || "") : String(it.assigneeId || "");
      const nextAssigneeName = hit.assigneeName !== void 0 ? String(hit.assigneeName || "") : String(it.assigneeName || "");
      const nextStatus = String(hit.status || it.status || "").trim().toLowerCase();
      const isReassignedActiveBug = (it.type === "bug" || hit.type === "bug") && nextStatus === "active" && Boolean(selfId && nextAssigneeId && nextAssigneeId !== selfId);
      if (isReassignedActiveBug) {
        recChanged = true;
        continue;
      }
      if (nextBackend !== (it.backendName || "") || (hit.title || "") !== (it.title || "") || (hit.status || "") !== (it.status || "") || (hit.statusLabel || "") !== (it.statusLabel || "") || (hit.rawState || "") !== (it.rawState || "") || nextAssigneeId !== (it.assigneeId || "") || nextAssigneeName !== (it.assigneeName || "")) {
        recChanged = true;
        nextItems.push({
          ...it,
          title: hit.title || it.title,
          code: hit.code || it.code,
          displayId: hit.displayId || it.displayId,
          status: hit.status || it.status,
          statusLabel: hit.statusLabel || it.statusLabel,
          rawState: hit.rawState || it.rawState,
          assigneeId: nextAssigneeId,
          assigneeName: nextAssigneeName,
          backendName: nextBackend,
          story: hit.story || it.story,
          storyCode: hit.storyCode || it.storyCode,
          storyTitle: hit.storyTitle || it.storyTitle,
          projectId: hit.projectId || it.projectId,
          url: hit.url || it.url
        });
      } else {
        nextItems.push(it);
      }
    }
    if (recChanged) {
      if (nextItems.length > 0) {
        latestStore.bindings[k] = {
          ...rec,
          ...nextItems[0],
          items: nextItems
        };
      } else {
        delete latestStore.bindings[k];
      }
      changed = true;
    }
  }
  if (changed) writeLocalZentaoBindingsStore(latestStore);
  return { changed, byKey };
}
async function refreshDevCollabRelatedBugs(bindings, activeBranches, { forceRefresh = false } = {}) {
  const cfg = readTaskSourceConfig();
  const dcCfg = cfg.devcollab;
  if (cfg.provider !== "devcollab" || !dcCfg.baseUrl || !dcCfg.token) return false;
  const baseUrl = String(dcCfg.baseUrl).trim().replace(/\/+$/, "");
  const selfAssigneeId = String(dcCfg.assigneeId || "").trim();
  if (!selfAssigneeId) return false;
  const targets = /* @__PURE__ */ new Map();
  const boundKeys = /* @__PURE__ */ new Set();
  for (const [branch, b] of Object.entries(bindings || {})) {
    if (!b) continue;
    if (activeBranches && activeBranches.size > 0 && !activeBranches.has(branch)) continue;
    for (const item of extractBindingItems(b)) {
      if (!item || item.provider !== "devcollab") continue;
      const recKey = String(item.key || `dc:${item.type || "task"}:${item.id || ""}`).trim();
      if (recKey && item.id) boundKeys.add(recKey);
      const projectId = String(item.projectId || "").trim();
      const story = String(item.story || "").trim();
      if (!projectId || !story) continue;
      const k = reqBugsCacheKey(baseUrl, selfAssigneeId, projectId, story);
      if (!targets.has(k)) targets.set(k, { projectId, story });
    }
  }
  if (!targets.size && !boundKeys.size) return false;
  const now = Date.now();
  const toFetch = [];
  const waitPromises = [];
  for (const [key, info] of targets.entries()) {
    const existing = devCollabReqBugsCache.get(key);
    const isFresh = !forceRefresh && existing && now - existing.at < DEVCOLLAB_REQ_BUGS_TTL_MS;
    if (isFresh) continue;
    const inflight = devCollabReqBugsInflight.get(key);
    if (inflight) {
      waitPromises.push(inflight);
      continue;
    }
    toFetch.push({ key, ...info });
  }
  let updated = false;
  const boundSyncPromise = boundKeys.size > 0 ? syncDevCollabBoundStoreItems(dcCfg, /* @__PURE__ */ new Map(), { forceRefresh, onlyKeys: boundKeys }).then((res) => {
    if (res.changed) updated = true;
  }).catch(() => {
  }) : Promise.resolve();
  if (toFetch.length) {
    const runOne = async ({ key, projectId, story }) => {
      const p = (async () => {
        try {
          const pid = encodeURIComponent(projectId);
          const rid = encodeURIComponent(story);
          const aid = encodeURIComponent(selfAssigneeId);
          const dRes = await fetchDevCollabPaged(
            dcCfg,
            `/open/v1/projects/${pid}/defects?limit=50&requirementId=${rid}&assigneeId=${aid}`,
            { maxPages: 3, timeoutMs: 6e3 }
          );
          if (!dRes.ok) return;
          const bugs = dRes.items.filter((d) => {
            if (!d?.id) return false;
            if (d.voidedAt || d.archived) return false;
            if (String(d.assigneeId || "").trim() !== selfAssigneeId) return false;
            const rawState = String(d.state || "").trim().toLowerCase();
            return rawState === "triage" || rawState === "in_progress";
          }).map((d) => {
            const rawState = String(d.state || "triage").trim().toLowerCase();
            const st = DC_DEFECT_STATE_MAP[rawState] || { status: "active", label: rawState || "待处理" };
            const id = String(d.id);
            const code = String(d.code || "").trim();
            return {
              id,
              code,
              displayId: code || `#${id.slice(0, 8)}`,
              title: String(d.title || code || `缺陷 ${id.slice(0, 8)}`).trim(),
              status: st.status,
              statusLabel: st.label,
              rawState,
              assigneeId: String(d.assigneeId || "").trim(),
              assigneeName: String(d.assigneeName || "").trim(),
              story: String(d.requirementId || story),
              projectId: String(d.projectId || projectId),
              url: buildDevCollabItemUrl({
                baseUrl,
                type: "bug",
                projectId: String(d.projectId || projectId),
                id,
                requirementId: String(d.requirementId || story)
              })
            };
          }).sort((a, b) => {
            const aMine = selfAssigneeId && a.assigneeId === selfAssigneeId ? 0 : 1;
            const bMine = selfAssigneeId && b.assigneeId === selfAssigneeId ? 0 : 1;
            if (aMine !== bMine) return aMine - bMine;
            const aProg = a.rawState === "in_progress" ? 0 : 1;
            const bProg = b.rawState === "in_progress" ? 0 : 1;
            if (aProg !== bProg) return aProg - bProg;
            return String(a.displayId).localeCompare(String(b.displayId), "zh-CN", { numeric: true });
          });
          devCollabReqBugsCache.set(key, { at: Date.now(), bugs });
          updated = true;
        } catch {
        }
      })();
      devCollabReqBugsInflight.set(key, p);
      try {
        await p;
      } finally {
        if (devCollabReqBugsInflight.get(key) === p) {
          devCollabReqBugsInflight.delete(key);
        }
      }
    };
    await runWithConcurrency(toFetch, 4, runOne);
  }
  await boundSyncPromise;
  if (waitPromises.length) {
    await Promise.allSettled(waitPromises);
  }
  return updated;
}
function scheduleDevCollabRelatedBugsRefresh(bindings, activeBranches, opts = {}) {
  refreshDevCollabRelatedBugs(bindings, activeBranches, opts).catch(() => {
  });
}
function detectDefectFixSkillName(worktreePath = "") {
  const dirs = [];
  const cleanWs = String(worktreePath || "").trim();
  if (cleanWs) {
    dirs.push(
      join5(cleanWs, "ai", "skills"),
      join5(cleanWs, ".agents", "skills"),
      join5(cleanWs, ".claude", "skills")
    );
  }
  dirs.push(join5(homedir4(), ".gemini", "config", "skills"));
  const candidates = [];
  const seen = /* @__PURE__ */ new Set();
  for (const dir of dirs) {
    if (!existsSync6(dir)) continue;
    try {
      for (const entry of readdirSync3(dir, { withFileTypes: true })) {
        const name = entry.name;
        if (!name || seen.has(name)) continue;
        if (entry.isDirectory() || entry.isSymbolicLink()) {
          seen.add(name);
          if (/devcollab.*fix|defect.*fix/i.test(name)) {
            return name;
          }
          if (/devcollab|defect/i.test(name)) {
            candidates.push(name);
          }
        }
      }
    } catch {
    }
  }
  return candidates[0] || "";
}
function buildDevCollabFixBugPrompt({
  bugs,
  branch = "",
  worktreePath = "",
  taskBinding = null
}) {
  const cleanBugs = (Array.isArray(bugs) ? bugs : []).filter((b) => b && (b.code || b.displayId || b.id));
  const codes = cleanBugs.map((b) => String(b.code || b.displayId || b.id).trim()).filter(Boolean);
  const codeText = codes.join("、");
  const skillName = detectDefectFixSkillName(worktreePath);
  const skillLead = skillName ? `使用 ${skillName} 技能` : "";
  const lines = [];
  if (cleanBugs.length === 1) {
    const bug = cleanBugs[0];
    const bid = String(bug.code || bug.displayId || bug.id).trim();
    lines.push(`请${skillLead}排查并修复研发协作平台缺陷 ${bid}${bug.title ? `（${bug.title}）` : ""}。`);
    lines.push("");
    lines.push("缺陷信息：");
    lines.push(`- 缺陷编号：${bid}`);
    if (bug.id) lines.push(`- 缺陷 UUID：${bug.id}`);
    if (bug.statusLabel || bug.rawState) lines.push(`- 当前状态：${bug.statusLabel || bug.rawState}`);
    if (bug.assigneeName) lines.push(`- 指派人：${bug.assigneeName}`);
  } else {
    lines.push(`请${skillLead}依次排查并修复以下 ${cleanBugs.length} 个研发协作平台缺陷：${codeText}。`);
    lines.push("");
    lines.push("缺陷清单：");
    cleanBugs.forEach((bug, idx) => {
      const bid = String(bug.code || bug.displayId || bug.id).trim();
      const meta = [bug.statusLabel || bug.rawState, bug.assigneeName ? `指派：${bug.assigneeName}` : ""].filter(Boolean).join(" / ");
      lines.push(`${idx + 1}. ${bid} ${bug.title || ""}${meta ? ` [${meta}]` : ""}${bug.id ? ` (UUID: ${bug.id})` : ""}`);
    });
  }
  if (taskBinding && (taskBinding.displayId || taskBinding.code || taskBinding.title)) {
    const tid = String(taskBinding.displayId || taskBinding.code || "").trim();
    lines.push(`- 关联任务：${[tid, taskBinding.title].filter(Boolean).join(" ")}`);
  }
  if (branch) lines.push(`- 当前分支：${branch}`);
  if (worktreePath) lines.push(`- 工作区目录：${worktreePath}`);
  lines.push("");
  lines.push(
    skillName ? `请严格按 ${skillName} 技能的标准流程执行：先查询缺陷详情与复现步骤并定位修复，本地验证通过后按流程同步操作日志、确认合并测试与提交复测。` : "请先通过研发协作平台查询缺陷详情与复现步骤并定位修复，本地验证通过后按项目规范同步操作日志、确认合并测试与提交复测。"
  );
  const first = cleanBugs[0];
  const rawTitle = cleanBugs.length === 1 ? `🐞 ${codes[0]} ${first?.title || "修复缺陷"}` : `🐞 修复 ${cleanBugs.length} 个缺陷（${codes.slice(0, 2).join("、")}${codes.length > 2 ? "…" : ""}）`;
  const title = rawTitle.length > 42 ? `${rawTitle.slice(0, 42)}…` : rawTitle;
  return {
    title,
    prompt: lines.join("\n"),
    codes,
    skillName
  };
}
function computeZentaoBindingsForRepo(mainRepoRoot) {
  const result = {};
  if (!mainRepoRoot) return result;
  const repoKeyPrefix = `${normZtRepoKey(mainRepoRoot)}::`;
  const localStore = readLocalZentaoBindingsStore();
  const dcCfg = readTaskSourceConfig().devcollab;
  const dcBase = dcCfg.baseUrl;
  const dcAssigneeId = dcCfg.assigneeId;
  const liveMap = /* @__PURE__ */ new Map();
  for (const it of Array.isArray(devCollabLiveCache.items) ? devCollabLiveCache.items : []) {
    if (it?.key) liveMap.set(it.key, it);
  }
  for (const [fullKey, rec] of Object.entries(localStore.bindings)) {
    if (!fullKey.startsWith(repoKeyPrefix) || !rec) continue;
    const branch = fullKey.slice(repoKeyPrefix.length);
    if (!branch) continue;
    const rawItems = extractBindingItems(rec);
    const normalizedItems = [];
    const seenKeys = /* @__PURE__ */ new Set();
    const combinedBugs = [];
    const seenBugIds = /* @__PURE__ */ new Set();
    for (const raw of rawItems) {
      if (raw.provider !== "devcollab" && !String(raw.key || "").startsWith("dc:")) continue;
      const recKey = raw.key || `dc:${raw.type || "task"}:${raw.id}`;
      const cached = liveMap.get(recKey) || devCollabBoundItemCache.get(recKey)?.item;
      const effectiveRawState = String((cached ? cached.rawState : "") || raw.rawState || "").trim().toLowerCase();
      const canonicalDefect = raw.type === "bug" && effectiveRawState ? DC_DEFECT_STATE_MAP[effectiveRawState] : null;
      const merged = normalizeZtItem(
        {
          ...raw,
          ...cached ? {
            title: cached.title || raw.title,
            status: cached.status || raw.status,
            statusLabel: cached.statusLabel || raw.statusLabel,
            rawState: cached.rawState || raw.rawState,
            assigneeId: cached.assigneeId !== void 0 ? cached.assigneeId : raw.assigneeId,
            assigneeName: cached.assigneeName !== void 0 ? cached.assigneeName : raw.assigneeName,
            story: cached.story || raw.story,
            storyCode: cached.storyCode || raw.storyCode,
            storyTitle: cached.storyTitle || raw.storyTitle,
            projectId: cached.projectId || raw.projectId,
            code: cached.code || raw.code,
            displayId: cached.displayId || raw.displayId,
            backendName: cached.backendName || raw.backendName,
            url: cached.url || raw.url
          } : {},
          ...canonicalDefect ? { status: canonicalDefect.status, statusLabel: canonicalDefect.label } : {}
        },
        raw.type || "task",
        dcBase
      );
      if (!merged || seenKeys.has(merged.key)) continue;
      seenKeys.add(merged.key);
      const itemBugs = getCachedRelatedBugsForBinding(merged, dcBase, dcAssigneeId);
      for (const bug of itemBugs) {
        if (bug?.id && !seenBugIds.has(String(bug.id))) {
          seenBugIds.add(String(bug.id));
          combinedBugs.push(bug);
        }
      }
      normalizedItems.push({ ...merged, relatedBugs: itemBugs, source: "local" });
    }
    if (normalizedItems.length) {
      result[branch] = {
        ...normalizedItems[0],
        items: normalizedItems,
        relatedBugs: combinedBugs,
        source: "local"
      };
    }
  }
  return result;
}
function stripHtmlForPrompt(html) {
  return String(html || "").replace(/<br\s*\/?>/gi, "\n").replace(/<\/p>/gi, "\n").replace(/<\/li>/gi, "\n").replace(/<\/div>/gi, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").replace(/&lt;/gi, "<").replace(/&gt;/gi, ">").replace(/&amp;/gi, "&").replace(/&quot;/gi, '"').replace(/\r\n?/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
}
function extractUrlsFromText(text) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  const matches = String(text || "").match(/https?:\/\/[^\s"'<>)\]]+/gi) || [];
  for (const raw of matches) {
    const clean = raw.replace(/[.,;，。；]+$/, "");
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push({ url: clean, title: "相关链接", label: "文档链接" });
  }
  return out;
}
function isZentaoItemInProgress(item) {
  if (!item) return false;
  const type = String(item.itemType || item.type || "task").toLowerCase() === "bug" ? "bug" : "task";
  const status = String(item.status || "").trim().toLowerCase();
  return type === "bug" ? status === "active" : status === "doing" || status === "wait";
}
var DEVCOLLAB_ATTACHMENT_CACHE_TTL_MS = 10 * 60 * 1e3;
var DEVCOLLAB_ATTACHMENT_CACHE_MAX = 30;
var DEVCOLLAB_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024;
var devCollabAttachmentCache = /* @__PURE__ */ new Map();
function detectImageMimeFromBuffer(buf) {
  if (!buf || buf.length < 4) return "";
  if (buf[0] === 137 && buf[1] === 80 && buf[2] === 78 && buf[3] === 71) return "image/png";
  if (buf[0] === 255 && buf[1] === 216 && buf[2] === 255) return "image/jpeg";
  if (buf[0] === 71 && buf[1] === 73 && buf[2] === 70 && buf[3] === 56) return "image/gif";
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  return "";
}
async function fetchDevCollabAttachmentImage(dcCfg, attachmentId) {
  const cleanId = String(attachmentId || "").trim();
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(cleanId)) {
    return { ok: false, error: "无效的附件 ID" };
  }
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const token = String(dcCfg?.token || "").trim();
  if (!baseUrl || !token) {
    return { ok: false, error: "尚未配置研发协作平台访问令牌" };
  }
  const cacheKey = `${baseUrl}|${cleanId}`;
  const cached = devCollabAttachmentCache.get(cacheKey);
  if (cached && Date.now() - cached.at < DEVCOLLAB_ATTACHMENT_CACHE_TTL_MS) {
    return { ok: true, dataUrl: cached.dataUrl, mimeType: cached.mimeType, size: cached.size };
  }
  try {
    const res = await fetch(`${baseUrl}/open/v1/attachments/${encodeURIComponent(cleanId)}/content`, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "image/*,*/*;q=0.8"
      },
      signal: AbortSignal.timeout(12e3)
    });
    if (!res.ok) {
      return { ok: false, status: res.status, error: `拉取附件图片失败 (HTTP ${res.status})` };
    }
    const contentLen = Number(res.headers.get("content-length") || 0);
    if (contentLen > DEVCOLLAB_ATTACHMENT_MAX_BYTES) {
      return { ok: false, error: "图片体积超过 10MB，暂不支持预览" };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length === 0) {
      return { ok: false, error: "附件内容为空" };
    }
    if (buf.length > DEVCOLLAB_ATTACHMENT_MAX_BYTES) {
      return { ok: false, error: "图片体积超过 10MB，暂不支持预览" };
    }
    const headerMime = String(res.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const mimeType = headerMime.startsWith("image/") ? headerMime : detectImageMimeFromBuffer(buf);
    if (!mimeType) {
      return { ok: false, error: "该附件不是可预览的图片格式" };
    }
    const dataUrl = `data:${mimeType};base64,${buf.toString("base64")}`;
    if (devCollabAttachmentCache.size >= DEVCOLLAB_ATTACHMENT_CACHE_MAX) {
      const oldestKey = devCollabAttachmentCache.keys().next().value;
      if (oldestKey) devCollabAttachmentCache.delete(oldestKey);
    }
    devCollabAttachmentCache.set(cacheKey, { at: Date.now(), dataUrl, mimeType, size: buf.length });
    return { ok: true, dataUrl, mimeType, size: buf.length };
  } catch (err) {
    return { ok: false, error: err?.message || "拉取附件图片超时或网络异常" };
  }
}
async function devCollabApiRequest(dcCfg, apiPath, { method = "GET", body = void 0, timeoutMs = 8e3 } = {}) {
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const token = String(dcCfg?.token || "").trim();
  if (!baseUrl || !token) {
    return { ok: false, status: 0, code: "NOT_CONFIGURED", error: "请先在「任务源配置」中填写平台地址和访问令牌" };
  }
  const cleanPath = apiPath.startsWith("/") ? apiPath : `/${apiPath}`;
  const headers = {
    Accept: "application/json",
    Authorization: `Bearer ${token}`
  };
  const init = {
    method,
    headers,
    signal: AbortSignal.timeout(timeoutMs)
  };
  if (method !== "GET" && method !== "HEAD") {
    headers["Content-Type"] = "application/json";
    headers["Idempotency-Key"] = randomUUID2();
    if (body !== void 0) init.body = JSON.stringify(body);
  }
  try {
    const res = await fetch(`${baseUrl}${cleanPath}`, init);
    const json = await res.json().catch(() => null);
    if (res.ok) {
      return { ok: true, status: res.status, data: json };
    }
    const errCode = String(json?.code || "").trim();
    let msg = String(json?.message || `HTTP ${res.status}`).trim();
    if (Array.isArray(json?.fields) && json.fields.length) {
      const firstFieldMsg = String(json.fields[0]?.message || "").trim();
      if (firstFieldMsg && !msg.includes(firstFieldMsg)) {
        msg = `${msg}（${firstFieldMsg}）`;
      }
    }
    if (res.status === 401 || errCode === "UNAUTHENTICATED") {
      msg = "访问令牌无效、已吊销或已过期，请在平台「访问令牌」中重新生成";
    } else if (errCode === "TOKEN_SCOPE_INSUFFICIENT") {
      msg = "访问令牌权限不足：当前令牌仅支持只读，请在平台「访问令牌」生成 read_write 权限令牌并在「任务源」中更新";
    }
    return { ok: false, status: res.status, code: errCode, error: msg };
  } catch (err) {
    return { ok: false, status: 0, code: "NETWORK_ERROR", error: err?.message || "连接研发协作平台失败" };
  }
}
function extractDevCollabPerson(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = String(raw.userId || raw.id || raw.accountId || "").trim();
  const name = String(raw.displayName || raw.name || raw.realname || raw.nickname || raw.username || "").trim();
  const username = String(raw.username || raw.account || raw.email || "").trim();
  if (!id && !name) return null;
  return { id: id || name, name: name || username || id, username };
}
async function fetchDevCollabPaged(dcCfg, basePath, { maxPages = 5, timeoutMs = 8e3 } = {}) {
  const all = [];
  let cursor = "";
  for (let page = 0; page < maxPages; page++) {
    const sep5 = basePath.includes("?") ? "&" : "?";
    const urlPath = cursor ? `${basePath}${sep5}cursor=${encodeURIComponent(cursor)}` : basePath;
    const res = await devCollabApiRequest(dcCfg, urlPath, { timeoutMs });
    if (!res.ok) {
      if (page === 0) return { ok: false, items: [], error: res.error, code: res.code };
      break;
    }
    const items = Array.isArray(res.data?.items) ? res.data.items : Array.isArray(res.data) ? res.data : [];
    all.push(...items);
    const nextCursor = String(res.data?.nextCursor || "").trim();
    if (!nextCursor || !items.length) break;
    cursor = nextCursor;
  }
  return { ok: true, items: all };
}
async function detectLocalUserHints() {
  const hints = [];
  try {
    const gitName = await runGit(homedir4(), ["config", "--global", "user.name"], 1500).catch(() => null);
    if (gitName?.ok && gitName.stdout.trim()) hints.push(gitName.stdout.trim());
  } catch {
  }
  return [...new Set(hints.map((x) => x.trim()).filter((x) => x.length >= 2))];
}
function guessCurrentPersonFromPeople(people, hints) {
  if (!Array.isArray(people) || !people.length || !Array.isArray(hints) || !hints.length) return null;
  for (const rawHint of hints) {
    const h = rawHint.toLowerCase();
    const exact = people.filter((p) => {
      const name = String(p.name || "").toLowerCase();
      const uname = String(p.username || "").toLowerCase();
      return name === h || uname === h || name.includes(`（${h}）`) || name.includes(`(${h})`);
    });
    if (exact.length === 1) return exact[0];
  }
  for (const rawHint of hints) {
    const h = rawHint.toLowerCase();
    const partial = people.filter((p) => String(p.name || "").toLowerCase().includes(h));
    if (partial.length === 1) return partial[0];
  }
  return null;
}
async function testDevCollabConnection({ baseUrl, token, projectIds = [] }) {
  const dcCfg = { baseUrl: String(baseUrl || "").trim().replace(/\/+$/, ""), token: String(token || "").trim() };
  const projRes = await fetchDevCollabPaged(dcCfg, "/open/v1/projects?limit=50", { maxPages: 3, timeoutMs: 1e4 });
  if (!projRes.ok) {
    return { ok: false, error: projRes.error || "连接失败", code: projRes.code || "" };
  }
  const projects = projRes.items.map((p) => ({
    id: String(p.id || "").trim(),
    name: String(p.name || p.id || "").trim(),
    active: p.active !== false,
    kind: String(p.kind || "")
  })).filter((p) => p.id);
  const selectedSet = new Set(Array.isArray(projectIds) ? projectIds.map((x) => String(x || "").trim()).filter(Boolean) : []);
  const prioritized = [
    ...projects.filter((p) => selectedSet.has(p.id)),
    ...projects.filter((p) => p.active && !selectedSet.has(p.id))
  ].slice(0, 8);
  const peopleMap = /* @__PURE__ */ new Map();
  await runWithConcurrency(prioritized, 4, async (proj) => {
    const res = await fetchDevCollabPaged(dcCfg, `/open/v1/projects/${encodeURIComponent(proj.id)}/people`, { maxPages: 4, timeoutMs: 6e3 });
    if (!res.ok) return;
    for (const raw of res.items) {
      const person = extractDevCollabPerson(raw);
      if (person && !peopleMap.has(person.id)) peopleMap.set(person.id, person);
    }
  });
  const people = Array.from(peopleMap.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  const hints = await detectLocalUserHints();
  const suggestedPerson = guessCurrentPersonFromPeople(people, hints);
  const activeCount = projects.filter((p) => p.active).length;
  const mcp = await testDevCollabMcpConnection({ baseUrl: dcCfg.baseUrl, token: dcCfg.token });
  return {
    ok: true,
    projects,
    people,
    suggestedAssigneeId: suggestedPerson?.id || "",
    suggestedAssigneeName: suggestedPerson?.name || "",
    mcp,
    message: `连接成功：共检测到 ${projects.length} 个可见项目（${activeCount} 个活跃）`
  };
}
function isBackendTaskTitle(title) {
  const s = String(title || "").trim();
  if (!s) return false;
  return /后端|服务端/i.test(s);
}
function mapDevCollabTaskToItem(task, { req, project, peopleMap, baseUrl, assigneeId, backendName = "" }) {
  if (!task || !task.id) return null;
  const content = task.content && typeof task.content === "object" ? task.content : {};
  const rawState = String(task.state || "pending").trim().toLowerCase();
  const st = DC_TASK_STATE_MAP[rawState] || { status: "doing", label: rawState || "进行中" };
  const taskAssigneeId = String(content.assigneeId || "").trim();
  if (assigneeId && taskAssigneeId !== assigneeId) return null;
  const assigneeName = peopleMap.get(taskAssigneeId)?.name || "";
  const isActiveState = ["doing", "wait", "pause"].includes(st.status);
  const isFinishedState = ["done", "cancel", "closed"].includes(st.status);
  const scopeTag = isActiveState ? "assigned" : isFinishedState ? "finished" : "all";
  const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || "";
  return normalizeZtItem(
    {
      provider: "devcollab",
      itemType: "task",
      id: String(task.id),
      code: String(task.code || "").trim(),
      title: String(content.title || task.code || `任务 ${String(task.id).slice(0, 8)}`).trim(),
      status: st.status,
      statusLabel: st.label,
      rawState,
      story: String(task.requirementId || req?.id || ""),
      storyCode: String(req?.code || "").trim(),
      storyTitle: String(reqTitle || "").trim(),
      projectId: String(task.projectId || project?.id || ""),
      projectName: String(project?.name || "").trim(),
      assigneeId: taskAssigneeId,
      assigneeName,
      backendName: String(backendName || "").trim(),
      url: baseUrl ? `${baseUrl}/` : "",
      scopeTag
    },
    "task",
    baseUrl
  );
}
function mapDevCollabDefectToItem(defect, { reqMap, project, peopleMap, baseUrl, assigneeId, backendName = "", allowOtherAssignee = false }) {
  if (!defect || !defect.id) return null;
  const rawState = String(defect.state || "triage").trim().toLowerCase();
  const st = DC_DEFECT_STATE_MAP[rawState] || { status: "active", label: rawState || "激活" };
  const defAssigneeId = String(defect.assigneeId || "").trim();
  if (!allowOtherAssignee && assigneeId && defAssigneeId !== assigneeId) return null;
  const assigneeName = String(defect.assigneeName || peopleMap.get(defAssigneeId)?.name || "").trim();
  const isActiveState = st.status === "active";
  const isFinishedState = st.status === "resolved" || st.status === "closed";
  const scopeTag = isActiveState ? "assigned" : isFinishedState ? "finished" : "all";
  const req = defect.requirementId ? reqMap.get(String(defect.requirementId)) : null;
  const reqTitle = req?.currentContent?.content?.title || req?.currentContent?.fullContent?.title || "";
  return normalizeZtItem(
    {
      provider: "devcollab",
      itemType: "bug",
      id: String(defect.id),
      code: String(defect.code || "").trim(),
      title: String(defect.title || defect.code || `缺陷 ${String(defect.id).slice(0, 8)}`).trim(),
      status: st.status,
      statusLabel: st.label,
      rawState,
      story: String(defect.requirementId || ""),
      storyCode: String(req?.code || "").trim(),
      storyTitle: String(reqTitle || "").trim(),
      projectId: String(defect.projectId || project?.id || ""),
      projectName: String(project?.name || "").trim(),
      assigneeId: defAssigneeId,
      assigneeName,
      backendName: String(backendName || "").trim(),
      url: baseUrl ? `${baseUrl}/` : "",
      scopeTag
    },
    "bug",
    baseUrl
  );
}
async function fetchDevCollabItems(dcCfg, { forceRefresh = false } = {}) {
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const token = String(dcCfg?.token || "").trim();
  const assigneeId = String(dcCfg?.assigneeId || "").trim();
  const selectedIds = Array.isArray(dcCfg?.projectIds) ? dcCfg.projectIds : [];
  if (!baseUrl || !token) {
    return {
      items: [],
      projects: [],
      people: [],
      warning: "尚未配置研发协作平台，请点顶部「任务源」填写平台地址与访问令牌"
    };
  }
  if (!assigneeId) {
    return {
      items: [],
      projects: [],
      people: [],
      warning: "请先点顶部「任务源」选择你的身份（姓名），以只获取指派给你的任务"
    };
  }
  const cacheKey = `${baseUrl}|${token.slice(0, 12)}|${assigneeId}|${selectedIds.join(",")}`;
  const now = Date.now();
  if (!forceRefresh && devCollabLiveCache.cacheKey === cacheKey && devCollabLiveCache.items.length > 0 && now - devCollabLiveCache.at < 9e4) {
    void syncDevCollabBoundStoreItems(
      dcCfg,
      new Map(devCollabLiveCache.items.map((it) => [it.key, it])),
      { forceRefresh: false }
    ).catch(() => {
    });
    return {
      items: devCollabLiveCache.items,
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: devCollabLiveCache.warning
    };
  }
  const [projRes, myWorkRes] = await Promise.all([
    fetchDevCollabPaged(dcCfg, "/open/v1/projects?limit=50", { maxPages: 3, timeoutMs: 1e4 }),
    fetchDevCollabPaged(dcCfg, "/open/v1/my-work?limit=50", { maxPages: 2, timeoutMs: 6e3 }).catch(() => ({ ok: false, items: [] }))
  ]);
  if (!projRes.ok) {
    return {
      items: devCollabLiveCache.cacheKey === cacheKey ? devCollabLiveCache.items : [],
      projects: devCollabLiveCache.projects,
      people: devCollabLiveCache.people,
      warning: projRes.error || "拉取研发协作平台项目失败"
    };
  }
  const allProjects = projRes.items.filter((p) => p?.id);
  const projById = new Map(allProjects.map((p) => [String(p.id), p]));
  const selectedSet = new Set(selectedIds);
  const targetProjects = selectedSet.size > 0 ? allProjects.filter((p) => selectedSet.has(String(p.id))) : allProjects.filter((p) => p.active !== false).slice(0, 12);
  const peopleMap = /* @__PURE__ */ new Map();
  const reqList = [];
  const reqMap = /* @__PURE__ */ new Map();
  const defectPairs = [];
  await runWithConcurrency(targetProjects, 6, async (proj) => {
    const pid = encodeURIComponent(String(proj.id));
    const [rRes, dRes, pRes] = await Promise.all([
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/requirements?limit=50`, { maxPages: 4, timeoutMs: 8e3 }),
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/defects?limit=50&assigneeId=${encodeURIComponent(assigneeId)}`, { maxPages: 3, timeoutMs: 8e3 }),
      fetchDevCollabPaged(dcCfg, `/open/v1/projects/${pid}/people`, { maxPages: 4, timeoutMs: 6e3 })
    ]);
    if (pRes.ok) {
      for (const raw of pRes.items) {
        const person = extractDevCollabPerson(raw);
        if (person && !peopleMap.has(person.id)) peopleMap.set(person.id, person);
      }
    }
    if (rRes.ok) {
      for (const r of rRes.items) {
        if (!r?.id) continue;
        reqMap.set(String(r.id), r);
        reqList.push({ req: r, project: proj });
      }
    }
    if (dRes.ok) {
      for (const d of dRes.items) {
        if (d?.id) defectPairs.push({ defect: d, project: proj });
      }
    }
  });
  const myWorkActiveReqIds = /* @__PURE__ */ new Set();
  const seenDefectIds = new Set(defectPairs.map((p) => String(p.defect?.id || "")));
  const extraMyWorkDefects = [];
  if (myWorkRes?.ok && Array.isArray(myWorkRes.items)) {
    for (const mw of myWorkRes.items) {
      if (!mw?.id) continue;
      const mwAid = String(mw.assignee_id || mw.assigneeId || "").trim();
      if (assigneeId && mwAid && mwAid !== assigneeId) continue;
      const mwPid = String(mw.project_id || mw.projectId || "").trim();
      const mwProj = projById.get(mwPid) || { id: mwPid, name: String(mw.project_name || mw.projectName || mwPid) };
      if (mw.kind === "defect") {
        const did = String(mw.id);
        if (!seenDefectIds.has(did)) {
          seenDefectIds.add(did);
          extraMyWorkDefects.push({ id: did, project: mwProj });
        }
      } else if (mw.kind === "task") {
        const rid = String(mw.requirement_id || mw.requirementId || "").trim();
        if (rid) {
          myWorkActiveReqIds.add(rid);
          if (!reqMap.has(rid)) {
            const stubReq = { id: rid, code: "", status: "developing", updatedAt: mw.updated_at || "" };
            reqMap.set(rid, stubReq);
            reqList.push({ req: stubReq, project: mwProj });
          }
        }
      }
    }
  }
  const sortedReqs = reqList.sort((a, b) => {
    const aMine = myWorkActiveReqIds.has(String(a.req.id)) ? 0 : 1;
    const bMine = myWorkActiveReqIds.has(String(b.req.id)) ? 0 : 1;
    if (aMine !== bMine) return aMine - bMine;
    const aDone = ["online", "cancelled"].includes(a.req.status) || a.req.holdState === "cancelled" ? 1 : 0;
    const bDone = ["online", "cancelled"].includes(b.req.status) || b.req.holdState === "cancelled" ? 1 : 0;
    if (aDone !== bDone) return aDone - bDone;
    return String(b.req.updatedAt || "").localeCompare(String(a.req.updatedAt || ""));
  }).slice(0, 60);
  const collected = [];
  const reqBackendMap = /* @__PURE__ */ new Map();
  await Promise.all([
    runWithConcurrency(sortedReqs, 12, async ({ req, project }) => {
      const tRes = await fetchDevCollabPaged(dcCfg, `/open/v1/requirements/${encodeURIComponent(String(req.id))}/local-tasks?limit=100`, { maxPages: 3, timeoutMs: 8e3 });
      if (!tRes.ok) return;
      const backendPeople = [];
      const seenBackend = /* @__PURE__ */ new Set();
      for (const t of tRes.items) {
        if (!isBackendTaskTitle(t?.content?.title)) continue;
        const aid = String(t?.content?.assigneeId || "").trim();
        const aname = peopleMap.get(aid)?.name || "";
        const dedupKey = aid || aname;
        if (aname && !seenBackend.has(dedupKey)) {
          seenBackend.add(dedupKey);
          backendPeople.push({ id: aid, name: aname });
        }
      }
      const reqBackendFull = backendPeople.map((p) => p.name).join("、");
      if (reqBackendFull) reqBackendMap.set(String(req.id), reqBackendFull);
      for (const t of tRes.items) {
        const taskAid = String(t?.content?.assigneeId || "").trim();
        const selfIsBackend = isBackendTaskTitle(t?.content?.title);
        const taskBackendName = selfIsBackend ? backendPeople.filter((p) => p.id !== taskAid).map((p) => p.name).join("、") : reqBackendFull;
        const it = mapDevCollabTaskToItem(t, { req, project, peopleMap, baseUrl, assigneeId, backendName: taskBackendName });
        if (it) collected.push(it);
      }
    }),
    extraMyWorkDefects.length ? runWithConcurrency(extraMyWorkDefects, 6, async ({ id, project }) => {
      const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(id)}`, { timeoutMs: 6e3 });
      if (dRes.ok && dRes.data?.id) {
        defectPairs.push({ defect: dRes.data, project });
      }
    }) : Promise.resolve()
  ]);
  for (const { defect, project } of defectPairs) {
    const defectBackendName = defect.requirementId ? reqBackendMap.get(String(defect.requirementId)) || "" : "";
    const it = mapDevCollabDefectToItem(defect, { reqMap, project, peopleMap, baseUrl, assigneeId, backendName: defectBackendName });
    if (it) collected.push(it);
  }
  const byKey = new Map(collected.map((it) => [it.key, it]));
  await syncDevCollabBoundStoreItems(dcCfg, byKey, {
    forceRefresh,
    peopleMap,
    reqMap,
    reqBackendMap
  });
  const warning = "";
  const projectsSummary = allProjects.map((p) => ({ id: String(p.id), name: String(p.name || p.id), active: p.active !== false }));
  const peopleSummary = Array.from(peopleMap.values()).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  devCollabLiveCache = {
    at: Date.now(),
    cacheKey,
    items: collected,
    projects: projectsSummary,
    people: peopleSummary,
    warning
  };
  return {
    items: collected,
    projects: projectsSummary,
    people: peopleSummary,
    warning
  };
}
async function lookupDevCollabItem(dcCfg, rawIdOrCode, type = "task") {
  const query = String(rawIdOrCode || "").trim();
  if (!query) throw new Error("请输入有效的任务/缺陷 ID 或编号");
  const cleanType = type === "bug" ? "bug" : "task";
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const assigneeId = String(dcCfg?.assigneeId || "").trim();
  const qLower = query.toLowerCase();
  const cachedHit = devCollabLiveCache.items.find((it) => String(it.id).toLowerCase() === qLower || String(it.code || "").toLowerCase() === qLower || String(it.displayId || "").toLowerCase() === qLower);
  if (cachedHit) return cachedHit;
  if (cleanType === "bug") {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(query)}`, { timeoutMs: 8e3 });
    if (dRes.ok && dRes.data?.id) {
      return mapDevCollabDefectToItem(dRes.data, {
        reqMap: /* @__PURE__ */ new Map(),
        project: null,
        peopleMap: /* @__PURE__ */ new Map(),
        baseUrl,
        assigneeId,
        allowOtherAssignee: true
      });
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(query)}`, { timeoutMs: 8e3 });
    if (tRes.ok && tRes.data?.task?.id) {
      let req = null;
      if (tRes.data.task.requirementId) {
        const rRes = await devCollabApiRequest(dcCfg, `/open/v1/requirements/${encodeURIComponent(String(tRes.data.task.requirementId))}`, { timeoutMs: 6e3 });
        if (rRes.ok && rRes.data?.id) req = rRes.data;
      }
      return mapDevCollabTaskToItem(tRes.data.task, { req, project: null, peopleMap: /* @__PURE__ */ new Map(), baseUrl, assigneeId });
    }
  }
  const live = await fetchDevCollabItems(dcCfg, { forceRefresh: true });
  const freshHit = live.items.find((it) => String(it.id).toLowerCase() === qLower || String(it.code || "").toLowerCase() === qLower || String(it.displayId || "").toLowerCase() === qLower);
  if (freshHit) return freshHit;
  throw new Error(`未在研发协作平台中找到 ${cleanType === "bug" ? "缺陷" : "任务"}「${query}」`);
}
async function fetchDevCollabDetailForNewSession(binding) {
  const cfg = readTaskSourceConfig();
  const dcCfg = cfg.devcollab;
  if (!dcCfg.baseUrl || !dcCfg.token || !binding?.id) return null;
  const isBug = binding.type === "bug";
  const itemId = String(binding.id).trim();
  let taskDetail = null;
  let defectDetail = null;
  let reqDetail = null;
  let poolDetail = null;
  let reqId = String(binding.story || "").trim();
  let poolId = "";
  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (dRes.ok && dRes.data?.id) {
      defectDetail = dRes.data;
      if (defectDetail.requirementId) reqId = String(defectDetail.requirementId);
      if (defectDetail.poolRequestId) poolId = String(defectDetail.poolRequestId);
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (tRes.ok && tRes.data?.task?.id) {
      taskDetail = tRes.data;
      if (taskDetail.task.requirementId) reqId = String(taskDetail.task.requirementId);
    }
  }
  if (reqId) {
    const rRes = await devCollabApiRequest(dcCfg, `/open/v1/requirements/${encodeURIComponent(reqId)}`, { timeoutMs: 8e3 });
    if (rRes.ok && rRes.data?.id) {
      reqDetail = rRes.data;
      if (!poolId && reqDetail.poolRequestId) poolId = String(reqDetail.poolRequestId);
      if (!reqDetail.currentContent && reqDetail.currentVersion) {
        const vRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/requirements/${encodeURIComponent(reqId)}/versions/${encodeURIComponent(String(reqDetail.currentVersion))}`,
          { timeoutMs: 6e3 }
        );
        if (vRes.ok && vRes.data) reqDetail.currentContent = vRes.data;
      }
    }
  }
  if (poolId) {
    const pRes = await devCollabApiRequest(dcCfg, `/open/v1/pool/${encodeURIComponent(poolId)}`, { timeoutMs: 6e3 });
    if (pRes.ok && pRes.data?.id) {
      poolDetail = pRes.data;
    }
  }
  const rawState = isBug ? String(defectDetail?.state || binding.rawState || "").toLowerCase() : String(taskDetail?.task?.state || binding.rawState || "").toLowerCase();
  const mappedState = isBug ? DC_DEFECT_STATE_MAP[rawState] || { status: binding.status || "active", label: binding.statusLabel || "修复中" } : DC_TASK_STATE_MAP[rawState] || { status: binding.status || "doing", label: binding.statusLabel || "进行中" };
  return {
    provider: "devcollab",
    isBug,
    binding,
    taskDetail,
    defectDetail,
    reqDetail,
    poolDetail,
    status: mappedState.status,
    statusLabel: mappedState.label,
    baseUrl: dcCfg.baseUrl
  };
}
function buildDevCollabDetailView({ isBug, binding, taskDetail, defectDetail, reqDetail, poolDetail, status, statusLabel, baseUrl }) {
  const typeLabel = isBug ? "缺陷" : "需求任务";
  const task = taskDetail?.task || null;
  const tc = task?.content && typeof task.content === "object" ? task.content : {};
  const code = String(isBug ? defectDetail?.code || binding.code || "" : task?.code || binding.code || "").trim();
  const displayId = code || binding.displayId || String(binding.id).slice(0, 8);
  const title = String(isBug ? defectDetail?.title || binding.title : tc.title || binding.title || `${typeLabel} ${displayId}`).trim();
  const priority = isBug ? defectDetail?.priority ? `P${defectDetail.priority}` : "" : tc.priority ? `P${tc.priority}` : "";
  const severity = isBug ? String(defectDetail?.severity || "").trim() : "";
  const environment = isBug ? String(defectDetail?.environment || "").trim() : "";
  const resolution = isBug ? String(defectDetail?.resolution || "").trim() : "";
  const blockingReason = String(
    isBug ? defectDetail?.blockedReason || "" : taskDetail?.blockingReason || ""
  ).trim();
  const startDate = !isBug ? String(tc.startDate || "").trim() : "";
  const endDate = !isBug ? String(tc.endDate || "").trim() : "";
  const estimateHours = !isBug && tc.estimateHours != null && tc.estimateHours !== "" ? Number(tc.estimateHours) : null;
  const baseBranch = !isBug ? String(tc.baseBranch || "").trim() : "";
  const assigneeName = String(
    (isBug ? defectDetail?.assigneeName : "") || binding.assigneeName || ""
  ).trim();
  const createdByName = String(isBug ? defectDetail?.createdByName || "" : "").trim();
  const rawParent = !isBug ? taskDetail?.parent : null;
  const parent = rawParent && (rawParent.id || rawParent.code) ? {
    id: String(rawParent.id || ""),
    code: String(rawParent.code || "").trim(),
    title: String(rawParent.content?.title || rawParent.code || "").trim(),
    stateLabel: DC_TASK_STATE_MAP[String(rawParent.state || "").toLowerCase()]?.label || String(rawParent.state || ""),
    description: stripHtmlForPrompt(rawParent.content?.description || ""),
    acceptance: stripHtmlForPrompt(rawParent.content?.acceptance || "")
  } : null;
  const children = !isBug && Array.isArray(taskDetail?.children) ? taskDetail.children.slice(0, 30).map((ch) => ({
    id: String(ch?.id || ""),
    code: String(ch?.code || "").trim(),
    title: String(ch?.content?.title || ch?.code || ch?.id || "").trim(),
    stateLabel: DC_TASK_STATE_MAP[String(ch?.state || "").toLowerCase()]?.label || String(ch?.state || "")
  })) : [];
  const description = stripHtmlForPrompt(isBug ? defectDetail?.description || "" : tc.description || "");
  const acceptance = !isBug ? stripHtmlForPrompt(tc.acceptance || "") : "";
  const actualResult = isBug ? stripHtmlForPrompt(defectDetail?.actualResult || "") : "";
  const expectedResult = isBug ? stripHtmlForPrompt(defectDetail?.expectedResult || "") : "";
  const reqCode = String(reqDetail?.code || defectDetail?.requirementCode || binding.storyCode || "").trim();
  const cardContent = reqDetail?.currentContent?.content && typeof reqDetail.currentContent.content === "object" ? reqDetail.currentContent.content : {};
  const fullContent = reqDetail?.currentContent?.fullContent && typeof reqDetail.currentContent.fullContent === "object" ? reqDetail.currentContent.fullContent : {};
  const reqTitle = String(cardContent.title || fullContent.title || binding.storyTitle || "").trim();
  const reqSections = [];
  const pushReqSec = (heading, val) => {
    const clean = stripHtmlForPrompt(val || "");
    if (clean) reqSections.push({ heading, body: clean });
  };
  pushReqSec("背景与目标", fullContent.backgroundGoals || cardContent.purpose);
  pushReqSec("变更说明 / 需求范围", fullContent.scope || cardContent.changeSpec);
  pushReqSec("涉及角色与场景", fullContent.actorsScenarios);
  pushReqSec("业务流程", fullContent.businessFlow);
  pushReqSec("业务规则", fullContent.businessRules);
  pushReqSec("影响范围 / 数据权限", fullContent.dataPermissions || cardContent.impactScope);
  pushReqSec("异常与边界条件", fullContent.exceptionBoundaries);
  pushReqSec("需求验收标准", fullContent.acceptance || cardContent.acceptance);
  const requirement = reqDetail || reqCode || reqTitle || reqSections.length ? {
    id: String(reqDetail?.id || binding.story || ""),
    code: reqCode,
    title: reqTitle,
    status: String(reqDetail?.status || reqDetail?.state || ""),
    productScheduleOn: String(reqDetail?.productScheduleOn || "").trim(),
    sections: reqSections,
    prdUrl: String(reqDetail?.prdUrl || "").trim(),
    prototypeUrl: String(reqDetail?.prototypeUrl || "").trim(),
    aiToolUrl: String(reqDetail?.aiToolUrl || "").trim()
  } : null;
  const poolAnalyses = Array.isArray(poolDetail?.externalAnalyses) ? poolDetail.externalAnalyses.map((a) => ({
    summary: stripHtmlForPrompt(a?.summary || ""),
    prdMarkdown: stripHtmlForPrompt(a?.prdMarkdown || ""),
    prdUrl: String(a?.prdUrl || "").trim(),
    prototypeUrl: String(a?.prototypeUrl || "").trim()
  })).filter((a) => a.summary || a.prdMarkdown || a.prdUrl || a.prototypeUrl) : [];
  const pool = poolDetail ? {
    id: String(poolDetail.id || ""),
    title: String(poolDetail.title || "").trim(),
    description: stripHtmlForPrompt(poolDetail.description || ""),
    acceptance: stripHtmlForPrompt(poolDetail.acceptance || ""),
    prdUrl: String(poolDetail.prdUrl || "").trim(),
    prototypeUrl: String(poolDetail.prototypeUrl || "").trim(),
    analyses: poolAnalyses
  } : null;
  const seenUrls = /* @__PURE__ */ new Set();
  const links = [];
  const pushLink = (url, label) => {
    const u = String(url || "").trim();
    if (!u || !/^https?:\/\//i.test(u) || seenUrls.has(u)) return;
    seenUrls.add(u);
    let finalLabel = label || "相关链接";
    if (finalLabel === "文档链接" || finalLabel === "相关链接") {
      if (/feishu\.cn|larksuite\.com/i.test(u)) finalLabel = "飞书文档";
      else if (/apifox\.cn/i.test(u)) finalLabel = "接口文档";
      else if (/lanhuapp\.com|codesign|figma\.com|modao|mastergo/i.test(u)) finalLabel = "原型/设计稿";
      else if (/prd/i.test(u)) finalLabel = "PRD 文档";
    }
    links.push({ url: u, label: finalLabel });
  };
  pushLink(reqDetail?.prdUrl, "PRD 文档");
  pushLink(reqDetail?.prototypeUrl, "原型链接");
  pushLink(reqDetail?.aiToolUrl, "AI 辅助资料");
  pushLink(poolDetail?.prdUrl, "需求池 PRD");
  pushLink(poolDetail?.prototypeUrl, "需求池原型");
  for (const an of poolAnalyses) {
    pushLink(an.prdUrl, "分析 PRD");
    pushLink(an.prototypeUrl, "分析原型");
  }
  const allTextBlobs = [
    tc.description,
    tc.acceptance,
    rawParent?.content?.description,
    rawParent?.content?.acceptance,
    defectDetail?.description,
    defectDetail?.actualResult,
    defectDetail?.expectedResult,
    ...Object.values(cardContent || {}).filter((v) => typeof v === "string"),
    ...Object.values(fullContent || {}).filter((v) => typeof v === "string"),
    poolDetail?.description,
    poolDetail?.acceptance,
    ...poolAnalyses.flatMap((a) => [a.summary, a.prdMarkdown])
  ].filter(Boolean).join("\n");
  for (const lk of extractUrlsFromText(allTextBlobs)) {
    pushLink(lk.url, lk.label || "相关链接");
  }
  const md = [
    `# [${displayId}] ${title}`,
    `- 类型：${typeLabel} · 状态：${statusLabel}${priority ? ` · ${priority}` : ""}${severity ? ` · 严重程度：${severity}` : ""}`,
    ...reqCode || reqTitle ? [`- 关联需求：${reqCode}${reqTitle ? ` ${reqTitle}` : ""}`] : [],
    ...startDate || endDate ? [`- 计划排期：${startDate || "?"} ~ ${endDate || "?"}`] : [],
    ...estimateHours ? [`- 预估工时：${estimateHours}h`] : [],
    ...baseBranch ? [`- 建议基线分支：${baseBranch}`] : [],
    ...environment ? [`- 环境：${environment}`] : [],
    ...blockingReason ? [`- 阻塞原因：${blockingReason}`] : []
  ];
  if (parent) {
    md.push("", `## 父任务：${parent.code ? `${parent.code} ` : ""}${parent.title}${parent.stateLabel ? `（${parent.stateLabel}）` : ""}`);
    if (parent.description) md.push(parent.description);
  }
  if (description) md.push("", isBug ? "## 缺陷详情与复现" : "## 任务描述", description);
  if (actualResult) md.push("", "## 实际结果", actualResult);
  if (expectedResult) md.push("", "## 预期结果", expectedResult);
  if (acceptance) md.push("", "## 任务验收标准", acceptance);
  if (children.length) {
    md.push("", "## 子任务清单");
    children.forEach((ch, idx) => md.push(`${idx + 1}. ${ch.code ? `[${ch.code}] ` : ""}${ch.title}${ch.stateLabel ? `（${ch.stateLabel}）` : ""}`));
  }
  if (reqSections.length) {
    md.push("", `## 关联需求正文${reqCode ? `（${reqCode}）` : ""}`);
    reqSections.forEach((sec) => md.push("", `### ${sec.heading}`, sec.body));
  }
  if (pool && (pool.description || pool.acceptance || pool.analyses.length)) {
    md.push("", `## 需求池补充${pool.title ? `（${pool.title}）` : ""}`);
    if (pool.description) md.push(pool.description);
    if (pool.acceptance) md.push("", `**验收标准**：
${pool.acceptance}`);
    pool.analyses.forEach((an, idx) => {
      if (an.summary) md.push("", `### 分析摘要 ${pool.analyses.length > 1 ? idx + 1 : ""}`.trim(), an.summary);
      if (an.prdMarkdown) md.push("", "### 需求分析文档", an.prdMarkdown);
    });
  }
  if (links.length) {
    md.push("", "## 相关文档链接");
    links.forEach((lk, i) => md.push(`${i + 1}. [${lk.label}] ${lk.url}`));
  }
  return {
    id: String(binding.id || ""),
    code,
    displayId,
    type: isBug ? "bug" : "task",
    typeLabel,
    title,
    status,
    statusLabel,
    priority,
    severity,
    environment,
    resolution,
    blockingReason,
    startDate,
    endDate,
    estimateHours,
    baseBranch,
    assigneeName,
    createdByName,
    parent,
    description,
    acceptance,
    actualResult,
    expectedResult,
    children,
    requirement,
    pool,
    links,
    baseUrl: baseUrl || "",
    url: buildDevCollabItemUrl({
      baseUrl: baseUrl || "",
      type: isBug ? "bug" : "task",
      projectId: String((isBug ? defectDetail?.projectId : task?.projectId) || binding.projectId || "").trim(),
      id: String((isBug ? defectDetail?.id : task?.id) || binding.id || "").trim(),
      requirementId: String((isBug ? defectDetail?.requirementId : task?.requirementId) || reqDetail?.id || binding.story || "").trim()
    }) || binding.url || baseUrl || "",
    markdown: md.join("\n")
  };
}
function classifyDocUrlLabel(url) {
  const s = String(url || "").toLowerCase();
  if (/feishu\.cn|larkoffice\.com/.test(s)) return "飞书文档";
  if (/apifox\.(cn|com)/.test(s)) return "Apifox 接口";
  if (/lanhuapp\.com/.test(s)) return "蓝湖设计图";
  if (/codesign\.qq\.com/.test(s)) return "CodeDesign 原型";
  if (/docs\.qq\.com|doc\.weixin\.qq\.com/.test(s)) return "腾讯/企微文档";
  if (/figma\.com/.test(s)) return "Figma 设计图";
  if (/modao\.cc|mastergo\.com|js\.design/.test(s)) return "原型/设计图";
  if (/notion\.(so|site)/.test(s)) return "Notion 文档";
  if (/yuque\.com/.test(s)) return "语雀文档";
  if (/zentao/.test(s)) return "禅道需求";
  return "补充文档链接";
}
function formatExtraPlanContextLines(extraContext = "", extraDocs = []) {
  const clean = String(extraContext || "").trim().slice(0, 12e3);
  const docs = (Array.isArray(extraDocs) ? extraDocs : []).filter((d) => d && typeof d === "object" && (d.content || d.path)).slice(0, 8);
  if (!clean && !docs.length) return [];
  const out = [
    "",
    "### 补充需求文档与说明（创建工作树时手动补充）"
  ];
  if (clean) {
    out.push(clean);
  }
  const extraLinks = clean ? extractUrlsFromText(clean) : [];
  if (extraLinks.length) {
    out.push("", "#### 补充文档链接（请优先阅读）");
    extraLinks.forEach((lk, i) => {
      out.push(`${i + 1}. **[${classifyDocUrlLabel(lk.url)}]** ${lk.url}`);
    });
  }
  if (docs.length) {
    let remainingBudget = 48e3;
    out.push("", "#### 补充文档附件（请优先阅读）");
    docs.forEach((doc, idx) => {
      const name = String(doc.name || `附件${idx + 1}`).trim();
      const rawContent = String(doc.content || "");
      const localPath = String(doc.path || "").trim();
      if (rawContent && remainingBudget > 0) {
        const take = Math.min(24e3, remainingBudget);
        const body = rawContent.slice(0, take);
        const isCut = rawContent.length > take || Boolean(doc.truncated);
        remainingBudget -= body.length;
        out.push(
          "",
          `##### ${idx + 1}. ${name}${localPath ? `（\`${localPath}\`）` : ""}`,
          body + (isCut ? "\n\n...（附件内容较长已截断）" : "")
        );
      } else if (localPath) {
        out.push(`${idx + 1}. **${name}**：本地路径 \`${localPath}\`（请使用文件读取工具查看内容）`);
      }
    });
  }
  return out;
}
function buildDevCollabSessionIntroPrompt(fetched) {
  const { branch, worktreePath, extraContext = "", extraDocs = [] } = fetched;
  const view = buildDevCollabDetailView(fetched);
  const isBug = view.type === "bug";
  const typeLabel = isBug ? "缺陷" : "任务";
  const priText = view.priority || view.severity || "";
  const lines = [
    `当前分支 \`${branch}\` 已关联研发协作平台${typeLabel} **${view.displayId}**：${view.title}`,
    "",
    "以下是自动拉取的任务及关联需求内容。请你先帮我**梳理需求并结合当前仓库相关代码整理一份清晰的开发计划方案（暂不要修改任何代码）**，完成后向我确认**是否按此方案开始开发**：",
    "",
    "### 任务概览",
    `- **编号**：${view.displayId}（${typeLabel} · ${view.statusLabel}${priText ? ` · ${priText}` : ""}）`,
    `- **标题**：${view.title}`,
    ...view.requirement?.code || view.requirement?.title ? [`- **关联需求**：${view.requirement.code}${view.requirement.title ? ` ${view.requirement.title}` : ""}`] : [],
    ...view.startDate || view.endDate ? [`- **计划排期**：${view.startDate || "?"} ~ ${view.endDate || "?"}`] : [],
    ...view.estimateHours ? [`- **预估工时**：${view.estimateHours}h`] : [],
    ...view.baseBranch ? [`- **建议基线分支**：\`${view.baseBranch}\``] : [],
    ...view.blockingReason ? [`- **阻塞原因**：${view.blockingReason}`] : [],
    ...view.baseUrl ? [`- **平台地址**：${view.baseUrl}`] : [],
    `- **分支 / 工作区**：\`${branch}\`${worktreePath ? `（\`${worktreePath}\`）` : ""}`
  ];
  if (view.parent) {
    const pParts = [`- **父任务**：${view.parent.code ? `${view.parent.code} ` : ""}${view.parent.title}${view.parent.stateLabel ? `（${view.parent.stateLabel}）` : ""}`];
    if (view.parent.description && view.parent.description !== view.description) {
      pParts.push(view.parent.description.slice(0, 1500));
    }
    lines.push("", "### 父任务上下文", pParts.join("\n"));
  }
  if (isBug) {
    const bugParts = [];
    if (view.environment) bugParts.push(`- **环境**：${view.environment}`);
    if (view.severity) bugParts.push(`- **严重程度**：${view.severity}`);
    if (view.description) bugParts.push("", view.description);
    if (view.actualResult) bugParts.push("", `**实际结果**：
${view.actualResult}`);
    if (view.expectedResult) bugParts.push("", `**预期结果**：
${view.expectedResult}`);
    if (bugParts.length) lines.push("", "### 缺陷详情与复现", bugParts.join("\n").slice(0, 4e3));
  } else {
    if (view.description) lines.push("", "### 任务描述", view.description.slice(0, 4e3));
    if (view.acceptance) lines.push("", "### 任务验收标准", view.acceptance.slice(0, 2e3));
    if (view.children.length) {
      lines.push("", "### 子任务清单");
      view.children.slice(0, 20).forEach((ch, idx) => {
        lines.push(`${idx + 1}. ${ch.code ? `[${ch.code}] ` : ""}${ch.title}${ch.stateLabel ? `（${ch.stateLabel}）` : ""}`);
      });
    }
  }
  if (view.requirement?.sections?.length) {
    const reqMd = view.requirement.sections.map((s) => `#### ${s.heading}
${s.body.slice(0, 2500)}`).join("\n\n").slice(0, 7e3);
    lines.push("", `### 关联需求正文${view.requirement.code ? `（${view.requirement.code}）` : ""}`, reqMd);
  }
  if (view.pool && (view.pool.description || view.pool.acceptance || view.pool.analyses.length)) {
    const poolParts = [];
    if (view.pool.description) poolParts.push(view.pool.description.slice(0, 2e3));
    if (view.pool.acceptance) poolParts.push(`**验收标准**：
${view.pool.acceptance.slice(0, 1200)}`);
    view.pool.analyses.slice(0, 3).forEach((an) => {
      if (an.summary) poolParts.push(`**外部分析摘要**：
${an.summary.slice(0, 1500)}`);
      if (an.prdMarkdown) poolParts.push(`**需求分析正文**：
${an.prdMarkdown.slice(0, 3e3)}`);
    });
    if (poolParts.length) {
      lines.push("", `### 需求池补充资料${view.pool.title ? `（${view.pool.title}）` : ""}`, poolParts.join("\n\n").slice(0, 5e3));
    }
  }
  if (view.links.length) {
    lines.push("", "### 相关文档链接");
    view.links.forEach((lk, i) => lines.push(`${i + 1}. **[${lk.label}]** ${lk.url}`));
  }
  const extraLines = formatExtraPlanContextLines(extraContext, extraDocs);
  if (extraLines.length) {
    lines.push(...extraLines);
  }
  if (getDevCollabMcpStatus(view.baseUrl).configured) {
    lines.push(
      "",
      "> 提示：当前已接入 `devcollab` MCP；如需核对最新任务/需求/缺陷详情、操作日志或同步状态，可直接调用 `devcollab` MCP 工具（如 `get_task`、`get_defect`、`get_requirement`、`list_operations`、`log_operation` 等）。"
    );
  }
  lines.push(
    "",
    "---",
    "**请按以下要求回复（仅输出需求整理与任务计划方案，暂勿修改任何代码）：**",
    "1. 如果上面附带了 PRD / 飞书文档 / 原型 / 接口文档链接，请先按项目规范读取其中关键内容，再结合任务正文与当前仓库相关代码一并分析。",
    "2. 输出简洁、可落地的 **需求与任务计划方案**：",
    "   - **需求背景与目标**：概括本次要解决的问题与预期结果",
    "   - **核心改动点与实现计划**：定位涉及的页面/组件/接口/模块，列出清晰的改动思路与实施步骤",
    "   - **边界条件与验收要点**：提炼关键限制、异常场景与自测检查点",
    "   - **待确认疑问**：如有需求模糊或接口待定项请集中列出",
    "3. 最后明确询问我：**「以上任务计划方案是否准确？是否需要现在开始开发？」**，等我确认后再动手写代码。"
  );
  const shortTitle = view.title.length > 34 ? `${view.title.slice(0, 34)}…` : view.title;
  return {
    title: `${view.displayId} ${shortTitle}`,
    prompt: lines.join("\n"),
    item: {
      id: view.id,
      displayId: view.displayId,
      provider: "devcollab",
      type: view.type,
      title: view.title,
      status: view.status,
      statusLabel: view.statusLabel
    }
  };
}
async function resolveZentaoPromptForBranch(mainRepoRoot, branchName, worktreePath, taskKey = "", extraContext = "", extraDocs = []) {
  if (!mainRepoRoot || !branchName) return null;
  if (!getTaskSourceSummary().available) return null;
  const bindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const binding = bindings[branchName];
  if (!binding) return null;
  const allItems = extractBindingItems(binding);
  const cleanTaskKey = String(taskKey || "").trim();
  const scopedItems = cleanTaskKey ? allItems.filter((it) => String(it.key || "") === cleanTaskKey || String(it.id || "") === cleanTaskKey) : allItems;
  const eligible = scopedItems.filter((it) => isZentaoItemInProgress(it) || it.status === "pause");
  if (!eligible.length) return null;
  const fetchedList = (await Promise.all(
    eligible.slice(0, 6).map(async (it) => {
      const fetched = await fetchDevCollabDetailForNewSession(it).catch(() => null);
      if (!fetched) return null;
      if (!["doing", "wait", "pause", "active"].includes(fetched.status)) {
        syncDevCollabItemStateLocally(String(it.id), it.type === "bug", {
          status: fetched.status || it.status,
          statusLabel: fetched.statusLabel || it.statusLabel
        });
        return null;
      }
      return fetched;
    })
  )).filter(Boolean);
  if (!fetchedList.length) return null;
  if (fetchedList.length === 1) {
    return buildDevCollabSessionIntroPrompt({ ...fetchedList[0], branch: branchName, worktreePath, extraContext, extraDocs });
  }
  const builtParts = fetchedList.map((f) => buildDevCollabSessionIntroPrompt({ ...f, branch: branchName, worktreePath }));
  const codes = builtParts.map((p) => p.item?.displayId || "").filter(Boolean);
  const combinedLines = [
    `当前分支 \`${branchName}\` 共关联了 ${builtParts.length} 个待推进的研发协作任务（${codes.join("、")}），请综合梳理并统筹制定开发实现计划：`,
    ""
  ];
  builtParts.forEach((part, idx) => {
    combinedLines.push(`================ 任务 ${idx + 1}/${builtParts.length}：${part.title} ================`);
    combinedLines.push(part.prompt);
    combinedLines.push("");
  });
  const extraLines = formatExtraPlanContextLines(extraContext, extraDocs);
  if (extraLines.length) {
    combinedLines.push(...extraLines);
  }
  const firstCode = codes[0] || builtParts[0].title;
  return {
    title: `${firstCode} 等 ${builtParts.length} 个任务`,
    prompt: combinedLines.join("\n"),
    item: builtParts[0].item
  };
}
async function saveBranchZentaoBindings({
  mainRepoRoot,
  branch,
  worktreePath = "",
  items = []
}) {
  const cleanBranch = String(branch || "").trim();
  const rawList = Array.isArray(items) ? items.filter((x) => x && typeof x === "object") : [];
  if (!mainRepoRoot || !cleanBranch || !rawList.length) return [];
  const cfg = readTaskSourceConfig();
  const baseUrl = cfg.provider === "zentao" ? cfg.zentao.baseUrl : cfg.devcollab.baseUrl;
  const normalizedList = rawList.map((it) => normalizeZtItem({ ...it, provider: it.provider || cfg.provider }, it.type || "task", baseUrl)).filter(Boolean);
  if (!normalizedList.length) return [];
  const store = readLocalZentaoBindingsStore();
  const bKey = ztBindingKey(mainRepoRoot, cleanBranch);
  const stored = buildStoredBindingRecord(normalizedList, cleanBranch, worktreePath);
  if (stored) {
    store.bindings[bKey] = stored;
    delete store.unbound[bKey];
    writeLocalZentaoBindingsStore(store);
  }
  return normalizedList;
}
function removeReassignedBugLocally(itemId) {
  const targetId = String(itemId || "").trim();
  if (!targetId) return;
  devCollabBoundItemCache.delete(`dc:bug:${targetId}`);
  invalidateDevCollabReqBugsCache();
  if (Array.isArray(devCollabLiveCache.items) && devCollabLiveCache.items.length) {
    devCollabLiveCache.items = devCollabLiveCache.items.filter(
      (it) => !(String(it.id) === targetId && it.type === "bug")
    );
  }
  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  let storeChanged = false;
  for (const [k, rec] of Object.entries(store.bindings || {})) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    const nextItems = items.filter((it) => !(String(it.id) === targetId && it.type === "bug"));
    if (nextItems.length !== items.length) {
      if (nextItems.length > 0) {
        store.bindings[k] = {
          ...rec,
          ...nextItems[0],
          items: nextItems
        };
      } else {
        delete store.bindings[k];
      }
      storeChanged = true;
    }
  }
  if (storeChanged) {
    writeLocalZentaoBindingsStore(store);
  }
}
function syncDevCollabItemStateLocally(itemId, isBug, patchedFields) {
  const targetId = String(itemId || "").trim();
  devCollabBoundItemCache.delete(`dc:${isBug ? "bug" : "task"}:${targetId}`);
  if (isBug) {
    const nextStatus = String(patchedFields?.status || "").trim().toLowerCase();
    const nextRawState = String(patchedFields?.rawState || "").trim().toLowerCase();
    const stillActive = nextStatus === "active" || ["triage", "in_progress"].includes(nextRawState);
    if (stillActive) {
      for (const entry of devCollabReqBugsCache.values()) {
        if (!entry || !Array.isArray(entry.bugs)) continue;
        entry.bugs = entry.bugs.map((b) => String(b?.id || "") === targetId ? { ...b, ...patchedFields } : b);
      }
    } else {
      invalidateDevCollabReqBugsCache();
    }
  }
  if (Array.isArray(devCollabLiveCache.items) && devCollabLiveCache.items.length) {
    devCollabLiveCache.items = devCollabLiveCache.items.map((it) => String(it.id) === targetId && it.type === "bug" === isBug ? { ...it, ...patchedFields } : it);
  }
  const store = readLocalZentaoBindingsStore({ bypassCache: true });
  let storeChanged = false;
  for (const [k, rec] of Object.entries(store.bindings || {})) {
    if (!rec) continue;
    const items = extractBindingItems(rec);
    if (!items.length) continue;
    let recChanged = false;
    const nextItems = items.map((it) => {
      if (String(it.id) === targetId && it.type === "bug" === isBug) {
        recChanged = true;
        return { ...it, ...patchedFields };
      }
      return it;
    });
    if (recChanged) {
      store.bindings[k] = {
        ...rec,
        ...nextItems[0],
        items: nextItems
      };
      storeChanged = true;
    }
  }
  if (storeChanged) {
    writeLocalZentaoBindingsStore(store);
  }
}
async function collectGitContextForOperationLog(workspace = "", branch = "") {
  const cleanWs = String(workspace || "").trim();
  let cleanBranch = String(branch || "").trim();
  const commits = [];
  const files = [];
  if (!cleanWs || !existsSync6(cleanWs)) {
    return { branch: cleanBranch, commits, files };
  }
  try {
    if (!cleanBranch) {
      const bRes = await runGit(cleanWs, ["rev-parse", "--abbrev-ref", "HEAD"], 3e3).catch(() => ({ stdout: "" }));
      const b = String(bRes.stdout || "").trim();
      if (b && b !== "HEAD") cleanBranch = b;
    }
    const baseCandidates = ["origin/master", "origin/main", "master", "main"];
    let baseRef = "";
    for (const ref of baseCandidates) {
      const ok = await runGit(cleanWs, ["rev-parse", "--verify", "--quiet", ref], 2e3).then(() => true).catch(() => false);
      if (ok) {
        baseRef = ref;
        break;
      }
    }
    const logArgs = baseRef ? ["log", "--no-merges", "-n", "8", "--format=%h %s", `${baseRef}..HEAD`] : ["log", "--no-merges", "-n", "5", "--format=%h %s"];
    let logOut = await runGit(cleanWs, logArgs, 3e3).then((r) => r.stdout).catch(() => "");
    if (!String(logOut || "").trim() && baseRef) {
      logOut = await runGit(cleanWs, ["log", "--no-merges", "-n", "5", "--format=%h %s"], 3e3).then((r) => r.stdout).catch(() => "");
    }
    for (const line of String(logOut || "").split(/\r?\n/)) {
      const s = line.trim();
      if (s) commits.push(s);
    }
    if (baseRef) {
      const diffOut = await runGit(cleanWs, ["diff", "--name-only", `${baseRef}...HEAD`], 3e3).then((r) => r.stdout).catch(() => "");
      for (const line of String(diffOut || "").split(/\r?\n/)) {
        const f = line.trim();
        if (f && files.length < 30) files.push(f);
      }
    }
  } catch {
  }
  return { branch: cleanBranch, commits, files };
}
async function writeDevCollabOperationLog(dcCfg, {
  kind = "note",
  summary = "",
  taskId = "",
  defectId = "",
  requirementId = "",
  detail = {}
}) {
  const cleanSummary = String(summary || "").trim().slice(0, 4e3);
  if (!cleanSummary) return { ok: false, error: "操作日志摘要为空" };
  const body = {
    kind,
    summary: cleanSummary,
    detail: detail && typeof detail === "object" && !Array.isArray(detail) ? detail : { source: "git-panel" }
  };
  if (taskId) body.taskId = String(taskId).trim();
  if (defectId) body.defectId = String(defectId).trim();
  if (requirementId) body.requirementId = String(requirementId).trim();
  if (!body.taskId && !body.defectId && !body.requirementId) {
    return { ok: false, error: "缺少关联对象 ID" };
  }
  const res = await devCollabApiRequest(dcCfg, "/open/v1/operations", {
    method: "POST",
    body,
    timeoutMs: 6e3
  });
  if (!res.ok) {
    return { ok: false, error: res.error || "写入操作日志失败" };
  }
  return { ok: true, id: String(res.data?.id || "") };
}
async function startDevCollabItem(dcCfg, rawItem, rawReason = "", ctx = {}) {
  const itemId = String(rawItem?.id || "").trim();
  if (!itemId) {
    return { ok: false, error: "缺少任务/缺陷 ID" };
  }
  const isBug = rawItem?.type === "bug" || rawItem?.itemType === "bug";
  const customReason = String(rawReason || "").trim().slice(0, 4e3);
  let finalRawState = "in_progress";
  let previousState = "";
  let requirementId = String(rawItem?.story || rawItem?.requirementId || "").trim();
  let alreadyStarted = false;
  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || "读取缺陷最新状态失败" };
    }
    const defect = dRes.data;
    const curState = String(defect.state || "").trim().toLowerCase();
    previousState = curState;
    if (defect.requirementId) requirementId = String(defect.requirementId).trim();
    let lockVersion = Number(defect.lockVersion || 1);
    if (curState === "retest" || curState === "closed") {
      const mappedDone = DC_DEFECT_STATE_MAP[curState] || { status: "resolved", label: "已解决" };
      syncDevCollabItemStateLocally(itemId, true, { status: mappedDone.status, statusLabel: mappedDone.label, rawState: curState, scopeTag: "finished" });
      return { ok: false, error: `该缺陷在平台已是「${mappedDone.label}」，无法重新开始` };
    }
    if (curState === "in_progress" && !defect.blocked) {
      alreadyStarted = true;
      finalRawState = "in_progress";
    } else {
      if (curState === "triage") {
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: "POST",
            body: { expectedLockVersion: lockVersion, action: "start", reason: customReason || "开始修复缺陷" },
            timeoutMs: 1e4
          }
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || "开始修复缺陷失败" };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
        finalRawState = String(startRes.data?.state || "in_progress").trim().toLowerCase();
      }
      if (defect.blocked) {
        const unblockRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: "POST",
            body: { expectedLockVersion: lockVersion, action: "unblock", reason: customReason || "解除阻塞，继续修复" },
            timeoutMs: 1e4
          }
        );
        if (!unblockRes.ok) return { ok: false, code: unblockRes.code, error: unblockRes.error || "解除阻塞失败" };
        finalRawState = String(unblockRes.data?.state || "in_progress").trim().toLowerCase();
      }
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (!tRes.ok || !tRes.data?.task?.id) {
      return { ok: false, code: tRes.code, error: tRes.error || "读取任务最新状态失败" };
    }
    const task = tRes.data.task;
    const curState = String(task.state || "").trim().toLowerCase();
    previousState = curState;
    if (task.requirementId) requirementId = String(task.requirementId).trim();
    const lockVersion = Number(task.lockVersion || 1);
    const adoptionId = String(tRes.data?.technicalGate?.adoptionId || task.technicalAdoptionId || "").trim();
    if (curState === "in_progress") {
      alreadyStarted = true;
      finalRawState = "in_progress";
    } else if (["testing", "in_test", "completed", "released", "cancelled"].includes(curState)) {
      const mappedDone = DC_TASK_STATE_MAP[curState] || { status: "done", label: "已完成" };
      syncDevCollabItemStateLocally(itemId, false, { status: mappedDone.status, statusLabel: mappedDone.label, rawState: curState, scopeTag: "finished" });
      return { ok: false, error: `该任务在平台已是「${mappedDone.label}」，无法重新开始` };
    } else {
      const startBody = {
        expectedLockVersion: lockVersion,
        state: "in_progress",
        reason: customReason || (curState === "blocked" ? "解除阻塞，继续开发" : "开始开发任务")
      };
      if (adoptionId) startBody.expectedAdoptionId = adoptionId;
      const startRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
        { method: "POST", body: startBody, timeoutMs: 1e4 }
      );
      if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || "开始任务失败" };
      finalRawState = String(startRes.data?.state || "in_progress").trim().toLowerCase();
    }
  }
  const mapped = isBug ? DC_DEFECT_STATE_MAP[finalRawState] || { status: "active", label: "修复中" } : DC_TASK_STATE_MAP[finalRawState] || { status: "doing", label: "进行中" };
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    scopeTag: "assigned"
  };
  syncDevCollabItemStateLocally(itemId, isBug, patchedFields);
  const displayId = rawItem?.displayId || rawItem?.code || `#${itemId.slice(0, 8)}`;
  let opLogged = false;
  let opLogError = "";
  if (!alreadyStarted) {
    const startSummary = customReason || (isBug ? "开始修复缺陷" : previousState === "blocked" ? "解除阻塞，继续开发" : "开始开发任务");
    const logRes = await writeDevCollabOperationLog(dcCfg, {
      kind: "note",
      summary: startSummary,
      ...isBug ? { defectId: itemId } : { taskId: itemId },
      ...requirementId ? { requirementId } : {},
      detail: {
        source: "git-panel",
        action: "start",
        itemType: isBug ? "bug" : "task",
        code: displayId,
        ...ctx.branch ? { branch: String(ctx.branch).trim() } : {},
        ...previousState ? { previousState } : {},
        nextState: finalRawState
      }
    }).catch((e) => ({ ok: false, error: e?.message || "写入操作日志失败" }));
    opLogged = Boolean(logRes.ok);
    if (!logRes.ok) opLogError = logRes.error || "";
  }
  const logSuffix = !alreadyStarted ? opLogged ? "，已写入操作日志" : opLogError ? `（操作日志写入失败：${opLogError}）` : "" : "";
  const msg = alreadyStarted ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态` : isBug ? `已开始修复缺陷 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}` : `已开始任务 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}`;
  return {
    ok: true,
    alreadyStarted,
    operationLogged: opLogged,
    message: msg,
    patchedFields
  };
}
var DC_DEFECT_RESOLUTIONS = [
  { value: "fixed", label: "已修复" },
  { value: "by_design", label: "设计如此" },
  { value: "duplicate", label: "重复" },
  { value: "not_reproducible", label: "无法复现" },
  { value: "wont_fix", label: "不修复" },
  { value: "to_requirement", label: "转为需求" },
  { value: "external_cause", label: "外部原因" }
];
var DC_DEFECT_RESOLUTION_SET = new Set(DC_DEFECT_RESOLUTIONS.map((r) => r.value));
function formatDefectEventActionLabel(ev) {
  const act = String(ev?.action || "").trim().toLowerCase();
  const before = String(ev?.snapshot?.before?.state || "").trim().toLowerCase();
  const after = String(ev?.snapshot?.after?.state || "").trim().toLowerCase();
  if (act === "defect.created") return "提出缺陷";
  if (before === "triage" && after === "in_progress") return "开始修复";
  if (after === "retest" && before !== "retest") return "提交复测";
  if (before === "retest" && after === "closed") return "复测通过并关闭";
  if (before === "retest" && after === "in_progress") return "复测不通过，退回修复";
  if (before === "closed" && (after === "triage" || after === "in_progress")) return "重开缺陷";
  if (after === "closed") return "关闭缺陷";
  if (ev?.snapshot?.before?.blocked === false && ev?.snapshot?.after?.blocked === true) return "标记阻塞";
  if (ev?.snapshot?.before?.blocked === true && ev?.snapshot?.after?.blocked === false) return "取消阻塞";
  if (ev?.snapshot?.before?.assigneeId !== ev?.snapshot?.after?.assigneeId && ev?.snapshot?.after?.assigneeId) return "改派";
  return "更新缺陷";
}
async function fetchDevCollabDefectRetestMeta(dcCfg, rawItem) {
  const defectId = String(rawItem?.id || rawItem?.code || "").trim();
  if (!defectId) return { ok: false, error: "缺少缺陷 ID" };
  const [dRes, evRes] = await Promise.all([
    devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(defectId)}`, { timeoutMs: 8e3 }),
    fetchDevCollabPaged(dcCfg, `/open/v1/defects/${encodeURIComponent(defectId)}/events?limit=50`, { maxPages: 2, timeoutMs: 8e3 }).catch(() => ({ ok: false, items: [] }))
  ]);
  if (!dRes.ok || !dRes.data?.id) {
    return { ok: false, error: dRes.error || "读取缺陷信息失败" };
  }
  const defect = dRes.data;
  const projectId = String(defect.projectId || rawItem?.projectId || "").trim();
  const peopleRes = projectId ? await fetchDevCollabPaged(dcCfg, `/open/v1/projects/${encodeURIComponent(projectId)}/people`, { maxPages: 4, timeoutMs: 6e3 }).catch(() => ({ ok: false, items: [] })) : { ok: false, items: [] };
  const allPeople = [];
  const peopleNameById = /* @__PURE__ */ new Map();
  const testers = [];
  if (peopleRes.ok && Array.isArray(peopleRes.items)) {
    const seen = /* @__PURE__ */ new Set();
    for (const raw of peopleRes.items) {
      const id = String(raw?.userId || raw?.id || "").trim();
      const name = String(raw?.displayName || raw?.name || raw?.username || "").trim();
      if (!id || !name) continue;
      if (!peopleNameById.has(id)) peopleNameById.set(id, name);
      if (seen.has(id)) continue;
      if (raw?.active === false || raw?.agent === true) continue;
      seen.add(id);
      const roles = Array.isArray(raw?.roles) ? raw.roles.map((r) => String(r || "").trim().toLowerCase()) : [];
      allPeople.push({ id, name, roles, active: true });
      if (roles.some((r) => r === "tester" || r === "test_lead" || r === "qa")) {
        testers.push({ id, name, roles });
      }
    }
  }
  const candidates = testers.length > 0 ? testers : allPeople.map(({ id, name, roles }) => ({ id, name, roles }));
  const createdById = String(defect.createdBy || "").trim();
  let defaultAssigneeId = "";
  if (createdById && candidates.some((c) => c.id === createdById)) {
    defaultAssigneeId = createdById;
  } else if (candidates.length > 0) {
    defaultAssigneeId = candidates[0].id;
  }
  const stateLabelOf = (st) => {
    const key = String(st || "").trim().toLowerCase();
    if (!key) return "";
    return DC_DEFECT_STATE_MAP[key]?.label || key;
  };
  const rawEvents = evRes.ok && Array.isArray(evRes.items) ? evRes.items : [];
  const history = rawEvents.map((ev, idx) => {
    const beforeState = String(ev?.snapshot?.before?.state || "").trim().toLowerCase();
    const afterState = String(ev?.snapshot?.after?.state || "").trim().toLowerCase();
    const beforeAid = String(ev?.snapshot?.before?.assigneeId || "").trim();
    const afterAid = String(ev?.snapshot?.after?.assigneeId || "").trim();
    const beforeAssigneeName = String(ev?.snapshot?.before?.assigneeName || peopleNameById.get(beforeAid) || "").trim();
    const afterAssigneeName = String(ev?.snapshot?.after?.assigneeName || peopleNameById.get(afterAid) || "").trim();
    const assigneeChange = beforeAid && afterAid && beforeAid !== afterAid && (beforeAssigneeName || afterAssigneeName) ? `${beforeAssigneeName || beforeAid.slice(0, 8)} → ${afterAssigneeName || afterAid.slice(0, 8)}` : "";
    return {
      id: String(ev?.id || idx),
      createdAt: String(ev?.createdAt || ""),
      actorName: String(ev?.actorName || "").trim() || "系统",
      actionLabel: formatDefectEventActionLabel(ev),
      beforeState,
      afterState,
      beforeStateLabel: beforeState && beforeState !== afterState ? stateLabelOf(beforeState) : "",
      afterStateLabel: beforeState && beforeState !== afterState ? stateLabelOf(afterState) : "",
      assigneeChange,
      reason: String(ev?.reason || "").trim()
    };
  }).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  const sortedMembers = allPeople.map(({ id, name, roles }) => ({ id, name, roles })).sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
  return {
    ok: true,
    defect: {
      id: String(defect.id),
      code: String(defect.code || rawItem?.code || "").trim(),
      title: String(defect.title || rawItem?.title || "").trim(),
      projectId,
      state: String(defect.state || "").trim().toLowerCase(),
      assigneeId: String(defect.assigneeId || "").trim(),
      assigneeName: String(defect.assigneeName || peopleNameById.get(String(defect.assigneeId || "").trim()) || "").trim(),
      createdBy: createdById,
      createdByName: String(defect.createdByName || "").trim(),
      resolution: String(defect.resolution || "").trim(),
      duplicateOf: String(defect.duplicateOf || defect.duplicateOfCode || "").trim()
    },
    resolutions: DC_DEFECT_RESOLUTIONS,
    testers: candidates,
    members: sortedMembers,
    defaultAssigneeId,
    history
  };
}
async function reassignDevCollabDefect(dcCfg, rawItem, { assigneeId, assigneeName = "", reason = "" }, ctx = {}) {
  const itemId = String(rawItem?.id || "").trim();
  const nextAssigneeId = String(assigneeId || "").trim();
  if (!itemId) return { ok: false, error: "缺少缺陷 ID" };
  if (!nextAssigneeId) return { ok: false, error: "请选择新的指派人" };
  const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
  if (!dRes.ok || !dRes.data?.id) {
    return { ok: false, code: dRes.code, error: dRes.error || "读取缺陷最新状态失败" };
  }
  const defect = dRes.data;
  const curState = String(defect.state || "").trim().toLowerCase();
  const lockVersion = Number(defect.lockVersion || 1);
  const requirementId = String(defect.requirementId || rawItem?.story || "").trim();
  const prevAssigneeId = String(defect.assigneeId || "").trim();
  const prevAssigneeName = String(defect.assigneeName || rawItem?.assigneeName || "").trim();
  const cleanReason = String(reason || "").trim().slice(0, 4e3);
  const actionBody = {
    expectedLockVersion: lockVersion,
    action: "reassign",
    assigneeId: nextAssigneeId
  };
  if (cleanReason) actionBody.reason = cleanReason;
  const res = await devCollabApiRequest(
    dcCfg,
    `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
    {
      method: "POST",
      body: actionBody,
      timeoutMs: 1e4
    }
  );
  if (!res.ok) {
    return { ok: false, code: res.code, error: res.error || "改派缺陷失败" };
  }
  const finalRawState = String(res.data?.state || curState || "triage").trim().toLowerCase();
  const mapped = DC_DEFECT_STATE_MAP[finalRawState] || { status: "active", label: "待处理" };
  const finalAssigneeName = String(res.data?.assigneeName || assigneeName || "").trim();
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    assigneeId: nextAssigneeId,
    ...finalAssigneeName ? { assigneeName: finalAssigneeName } : {}
  };
  const selfId = String(dcCfg?.assigneeId || "").trim();
  if (selfId && nextAssigneeId !== selfId) {
    removeReassignedBugLocally(itemId);
  } else {
    syncDevCollabItemStateLocally(itemId, true, patchedFields);
  }
  devCollabLiveCache.at = 0;
  devCollabReqBugsCache.clear();
  const displayId = rawItem?.displayId || rawItem?.code || defect.code || `#${itemId.slice(0, 8)}`;
  const targetLabel = finalAssigneeName || nextAssigneeId.slice(0, 8);
  const summary = cleanReason || `将缺陷 ${displayId} 改派给 ${targetLabel}`;
  const logRes = await writeDevCollabOperationLog(dcCfg, {
    kind: "note",
    summary,
    defectId: itemId,
    ...requirementId ? { requirementId } : {},
    detail: {
      source: "git-panel",
      action: "reassign",
      itemType: "bug",
      code: displayId,
      ...ctx.branch ? { branch: String(ctx.branch).trim() } : {},
      ...prevAssigneeId ? { previousAssigneeId: prevAssigneeId } : {},
      ...prevAssigneeName ? { previousAssigneeName: prevAssigneeName } : {},
      nextAssigneeId,
      ...finalAssigneeName ? { nextAssigneeName: finalAssigneeName } : {},
      state: finalRawState
    }
  }).catch((e) => ({ ok: false, error: e?.message || "写入操作日志失败" }));
  const logSuffix = logRes.ok ? "，已写入操作日志" : "";
  return {
    ok: true,
    message: `已将缺陷 ${displayId} 改派给 ${targetLabel}${logSuffix}`,
    patchedFields
  };
}
var DEVCOLLAB_UPLOAD_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
async function uploadDevCollabProjectImage(dcCfg, { projectId, filename, contentBase64 }) {
  const pid = String(projectId || "").trim();
  if (!pid) return { ok: false, error: "缺少项目 ID，无法上传图片" };
  const baseUrl = String(dcCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const token = String(dcCfg?.token || "").trim();
  if (!baseUrl || !token) return { ok: false, error: "尚未配置研发协作平台访问令牌" };
  const rawB64 = String(contentBase64 || "").trim();
  if (!rawB64) return { ok: false, error: "图片内容为空" };
  const dataUriMatch = rawB64.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/i);
  const b64Payload = dataUriMatch ? dataUriMatch[2] : rawB64;
  const declaredMime = dataUriMatch ? dataUriMatch[1].toLowerCase() : "";
  const buf = Buffer.from(b64Payload, "base64");
  if (!buf.length) return { ok: false, error: "图片解码失败" };
  if (buf.length > DEVCOLLAB_UPLOAD_IMAGE_MAX_BYTES) {
    return { ok: false, error: "单张图片不能超过 2MB，请压缩后再上传" };
  }
  const detectedMime = detectImageMimeFromBuffer(buf) || declaredMime;
  if (!["image/png", "image/jpeg", "image/gif", "image/webp"].includes(detectedMime)) {
    return { ok: false, error: "仅支持 PNG / JPG / GIF / WebP 格式图片" };
  }
  const extMap = {
    "image/png": ".png",
    "image/jpeg": ".jpg",
    "image/gif": ".gif",
    "image/webp": ".webp"
  };
  const safeName = String(filename || "").trim().replace(/[\\/:*?"<>|\r\n]+/g, "_") || `截图_${Date.now()}${extMap[detectedMime] || ".png"}`;
  try {
    const form = new FormData();
    form.append("file", new Blob([buf], { type: detectedMime }), safeName);
    const res = await fetch(`${baseUrl}/open/v1/projects/${encodeURIComponent(pid)}/images`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json"
      },
      body: form,
      signal: AbortSignal.timeout(15e3)
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      return { ok: false, status: res.status, error: String(json?.message || `上传图片失败 (HTTP ${res.status})`) };
    }
    const id = String(json?.id || json?.attachmentId || "").trim();
    const altName = safeName.replace(/\.[^.]+$/, "") || "截图";
    const markdown = String(json?.markdown || (id ? `![${altName}](attachment:${id})` : "")).trim();
    if (!markdown) {
      return { ok: false, error: "上传成功但未返回图片引用" };
    }
    const dataUrl = `data:${detectedMime};base64,${buf.toString("base64")}`;
    if (id) {
      if (devCollabAttachmentCache.size >= DEVCOLLAB_ATTACHMENT_CACHE_MAX) {
        const oldestKey = devCollabAttachmentCache.keys().next().value;
        if (oldestKey) devCollabAttachmentCache.delete(oldestKey);
      }
      devCollabAttachmentCache.set(`${baseUrl}|${id}`, { at: Date.now(), dataUrl, mimeType: detectedMime, size: buf.length });
    }
    return { ok: true, id, filename: safeName, markdown, dataUrl };
  } catch (err) {
    return { ok: false, error: err?.message || "上传图片超时或网络异常" };
  }
}
async function completeDevCollabItem(dcCfg, rawItem, rawReason = "", ctx = {}) {
  const itemId = String(rawItem?.id || "").trim();
  if (!itemId) {
    return { ok: false, error: "缺少任务/缺陷 ID" };
  }
  const isBug = rawItem?.type === "bug" || rawItem?.itemType === "bug";
  const defaultReason = isBug ? "已修复，提交复测" : "已完成开发";
  const cleanReason = (String(rawReason || "").trim() || defaultReason).slice(0, 4e3);
  let finalRawState = isBug ? "retest" : "testing";
  let previousState = "";
  let requirementId = String(rawItem?.story || rawItem?.requirementId || "").trim();
  let alreadyDone = false;
  if (isBug) {
    const dRes = await devCollabApiRequest(dcCfg, `/open/v1/defects/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (!dRes.ok || !dRes.data?.id) {
      return { ok: false, code: dRes.code, error: dRes.error || "读取缺陷最新状态失败" };
    }
    const defect = dRes.data;
    const curState = String(defect.state || "").trim().toLowerCase();
    previousState = curState;
    if (defect.requirementId) requirementId = String(defect.requirementId).trim();
    let lockVersion = Number(defect.lockVersion || 1);
    if (curState === "retest" || curState === "closed") {
      finalRawState = curState;
      alreadyDone = true;
    } else {
      if (curState === "triage") {
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: "POST",
            body: { expectedLockVersion: lockVersion, action: "start", reason: "开始修复缺陷" },
            timeoutMs: 1e4
          }
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || "开始修复缺陷失败" };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
      }
      if (defect.blocked) {
        const unblockRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
          {
            method: "POST",
            body: { expectedLockVersion: lockVersion, action: "unblock", reason: "解除阻塞并提交复测" },
            timeoutMs: 1e4
          }
        );
        if (!unblockRes.ok) return { ok: false, code: unblockRes.code, error: unblockRes.error || "解除缺陷阻塞失败" };
        lockVersion = Number(unblockRes.data?.lockVersion || lockVersion + 1);
      }
      const resolution = DC_DEFECT_RESOLUTION_SET.has(String(ctx.resolution || "").trim()) ? String(ctx.resolution).trim() : "fixed";
      const retestAssigneeId = String(ctx.assigneeId || "").trim();
      const duplicateOf = String(ctx.duplicateOf || "").trim();
      if (resolution === "duplicate" && !duplicateOf) {
        return { ok: false, error: "解决结论为「重复缺陷」时必须填写重复于目标缺陷编号" };
      }
      const retestBody = {
        expectedLockVersion: lockVersion,
        action: "submit_retest",
        resolution,
        reason: cleanReason
      };
      if (retestAssigneeId) retestBody.assigneeId = retestAssigneeId;
      if (resolution === "duplicate" && duplicateOf) retestBody.duplicateOf = duplicateOf;
      const retestRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/defects/${encodeURIComponent(itemId)}/actions`,
        {
          method: "POST",
          body: retestBody,
          timeoutMs: 1e4
        }
      );
      if (!retestRes.ok) return { ok: false, code: retestRes.code, error: retestRes.error || "提交缺陷复测失败" };
      finalRawState = String(retestRes.data?.state || "retest").trim().toLowerCase();
    }
  } else {
    const tRes = await devCollabApiRequest(dcCfg, `/open/v1/local-tasks/${encodeURIComponent(itemId)}`, { timeoutMs: 8e3 });
    if (!tRes.ok || !tRes.data?.task?.id) {
      return { ok: false, code: tRes.code, error: tRes.error || "读取任务最新状态失败" };
    }
    const task = tRes.data.task;
    const curState = String(task.state || "").trim().toLowerCase();
    previousState = curState;
    if (task.requirementId) requirementId = String(task.requirementId).trim();
    let lockVersion = Number(task.lockVersion || 1);
    let adoptionId = String(tRes.data?.technicalGate?.adoptionId || task.technicalAdoptionId || "").trim();
    if (curState === "testing" || curState === "in_test" || curState === "completed" || curState === "released") {
      finalRawState = curState;
      alreadyDone = true;
    } else if (curState === "cancelled") {
      return { ok: false, error: "该任务已在平台取消，无法标记完成" };
    } else {
      if (curState === "pending" || curState === "blocked") {
        const startBody = {
          expectedLockVersion: lockVersion,
          state: "in_progress",
          reason: curState === "blocked" ? "解除阻塞并完成任务" : "开始并完成任务"
        };
        if (adoptionId) startBody.expectedAdoptionId = adoptionId;
        const startRes = await devCollabApiRequest(
          dcCfg,
          `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
          { method: "POST", body: startBody, timeoutMs: 1e4 }
        );
        if (!startRes.ok) return { ok: false, code: startRes.code, error: startRes.error || "推进任务至进行中失败" };
        lockVersion = Number(startRes.data?.lockVersion || lockVersion + 1);
        if (startRes.data?.technicalAdoptionId) adoptionId = String(startRes.data.technicalAdoptionId).trim();
      }
      const doneBody = {
        expectedLockVersion: lockVersion,
        state: "testing",
        reason: cleanReason
      };
      if (adoptionId) doneBody.expectedAdoptionId = adoptionId;
      const doneRes = await devCollabApiRequest(
        dcCfg,
        `/open/v1/local-tasks/${encodeURIComponent(itemId)}/transitions`,
        { method: "POST", body: doneBody, timeoutMs: 1e4 }
      );
      if (!doneRes.ok) return { ok: false, code: doneRes.code, error: doneRes.error || "同步完成任务失败" };
      finalRawState = String(doneRes.data?.state || "testing").trim().toLowerCase();
    }
  }
  const mapped = isBug ? DC_DEFECT_STATE_MAP[finalRawState] || { status: "resolved", label: "已解决" } : DC_TASK_STATE_MAP[finalRawState] || { status: "done", label: "已完成" };
  const patchedFields = {
    status: mapped.status,
    statusLabel: mapped.label,
    rawState: finalRawState,
    scopeTag: "finished"
  };
  syncDevCollabItemStateLocally(itemId, isBug, patchedFields);
  const displayId = rawItem?.displayId || rawItem?.code || `#${itemId.slice(0, 8)}`;
  let opLogged = false;
  let opLogError = "";
  if (!alreadyDone) {
    const gitCtx = await collectGitContextForOperationLog(ctx.workspace, ctx.branch);
    const logRes = await writeDevCollabOperationLog(dcCfg, {
      kind: "implementation",
      summary: cleanReason,
      ...isBug ? { defectId: itemId } : { taskId: itemId },
      ...requirementId ? { requirementId } : {},
      detail: {
        source: "git-panel",
        action: "complete",
        itemType: isBug ? "bug" : "task",
        code: displayId,
        ...gitCtx.branch ? { branch: gitCtx.branch } : {},
        ...previousState ? { previousState } : {},
        nextState: finalRawState,
        ...gitCtx.commits.length ? { commits: gitCtx.commits } : {},
        ...gitCtx.files.length ? { files: gitCtx.files } : {}
      }
    }).catch((e) => ({ ok: false, error: e?.message || "写入操作日志失败" }));
    opLogged = Boolean(logRes.ok);
    if (!logRes.ok) opLogError = logRes.error || "";
  }
  const logSuffix = !alreadyDone ? opLogged ? "，已写入操作日志" : opLogError ? `（操作日志写入失败：${opLogError}）` : "" : "";
  const msg = alreadyDone ? `${displayId} 在研发协作平台已是「${mapped.label}」，已同步最新状态` : isBug ? `已将缺陷 ${displayId} 标记已修复并提交复测（${mapped.label}）${logSuffix}` : `已完成任务 ${displayId} 并同步至研发协作平台（${mapped.label}）${logSuffix}`;
  return {
    ok: true,
    alreadyDone,
    operationLogged: opLogged,
    message: msg,
    patchedFields
  };
}
var zentaoTokenCache = /* @__PURE__ */ new Map();
var zentaoLiveCache = {
  at: 0,
  cacheKey: "",
  items: [],
  warning: ""
};
function getZentaoAccountStr(val) {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "object") return String(val.account || val.username || val.name || "").trim();
  return "";
}
function getZentaoNameStr(val) {
  if (!val) return "";
  if (typeof val === "string") return val.trim();
  if (typeof val === "object") return String(val.realname || val.name || val.account || "").trim();
  return "";
}
async function fetchZentaoToken(ztCfg, forceRefresh = false) {
  const baseUrl = String(ztCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const account = String(ztCfg?.account || "").trim();
  const password = String(ztCfg?.password || "");
  const cacheKey = `${baseUrl}::${account}`;
  if (!baseUrl) return { ok: false, error: "请填写禅道地址" };
  if (!forceRefresh) {
    const cached = zentaoTokenCache.get(cacheKey);
    if (cached) return { ok: true, token: cached };
    if (!password && ztCfg?.token) return { ok: true, token: String(ztCfg.token).trim() };
  }
  if (!account || !password) {
    if (ztCfg?.token && !forceRefresh) return { ok: true, token: String(ztCfg.token).trim() };
    return { ok: false, error: "请填写禅道登录账号与密码" };
  }
  try {
    const resp = await fetch(`${baseUrl}/api.php/v1/tokens`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ account, password }),
      signal: AbortSignal.timeout(1e4)
    });
    const text = await resp.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
    }
    if (!resp.ok || !json?.token) {
      return { ok: false, error: json?.error || json?.message || `禅道登录失败 (HTTP ${resp.status})` };
    }
    const tk = String(json.token).trim();
    zentaoTokenCache.set(cacheKey, tk);
    return { ok: true, token: tk };
  } catch (err) {
    return { ok: false, error: err?.message || "连接禅道服务器失败" };
  }
}
async function zentaoApiRequest(ztCfg, apiPath, opts = {}) {
  const baseUrl = String(ztCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const account = String(ztCfg?.account || "").trim();
  const cacheKey = `${baseUrl}::${account}`;
  const method = opts.method || "GET";
  const timeoutMs = opts.timeoutMs || 12e3;
  for (let attempt = 0; attempt < 2; attempt++) {
    const tkRes = await fetchZentaoToken(ztCfg, attempt > 0);
    if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || "禅道未登录" };
    try {
      const headers = {
        Token: tkRes.token,
        Accept: "application/json"
      };
      if (opts.body !== void 0) headers["Content-Type"] = "application/json";
      const resp = await fetch(`${baseUrl}${apiPath}`, {
        method,
        headers,
        body: opts.body !== void 0 ? JSON.stringify(opts.body) : void 0,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (resp.status === 401 && attempt === 0 && ztCfg?.password) {
        zentaoTokenCache.delete(cacheKey);
        continue;
      }
      const text = await resp.text();
      let data = null;
      try {
        data = JSON.parse(text);
      } catch {
      }
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data,
          error: data?.error || data?.message || `禅道接口返回 HTTP ${resp.status}`
        };
      }
      return { ok: true, status: resp.status, data };
    } catch (err) {
      return { ok: false, error: err?.message || "请求禅道接口失败" };
    }
  }
  return { ok: false, error: "禅道认证已失效，请检查账号密码" };
}
async function testZentaoConnection(ztCfg) {
  const tkRes = await fetchZentaoToken(ztCfg, true);
  if (!tkRes.ok || !tkRes.token) return { ok: false, error: tkRes.error || "禅道登录失败" };
  const userRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, "/api.php/v1/user", { timeoutMs: 8e3 });
  if (userRes.ok && userRes.data) {
    const profile = userRes.data.profile || userRes.data;
    const realname = String(profile?.realname || profile?.name || "").trim();
    const acc = String(profile?.account || ztCfg.account || "").trim();
    const display = realname && acc ? `${realname} (${acc})` : realname || acc;
    return {
      ok: true,
      message: display ? `连接成功：${display}` : "连接成功",
      user: { account: acc, realname },
      token: tkRes.token
    };
  }
  const fallbackRes = await zentaoApiRequest({ ...ztCfg, token: tkRes.token }, "/api.php/v1/tasks?limit=1", { timeoutMs: 8e3 });
  if (!fallbackRes.ok) {
    return { ok: false, error: userRes.error || fallbackRes.error || "连接测试失败" };
  }
  return {
    ok: true,
    message: `连接成功：${ztCfg.account || "已认证"}`,
    user: { account: String(ztCfg.account || "").trim(), realname: "" },
    token: tkRes.token
  };
}
function normalizeZentaoApiItem(raw, type, baseUrl, account, forcedScopeTag = "") {
  const id = String(raw?.id || "").trim();
  if (!id) return null;
  const cleanBase = String(baseUrl || "").trim().replace(/\/+$/, "");
  const status = String(raw?.status || "").trim().toLowerCase();
  const statusMap = type === "bug" ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = String(statusMap[status] || status || "").trim();
  const assignedAcc = getZentaoAccountStr(raw?.assignedTo).toLowerCase();
  const finishedAcc = getZentaoAccountStr(raw?.finishedBy || raw?.resolvedBy).toLowerCase();
  const curAcc = String(account || "").trim().toLowerCase();
  let scopeTag = forcedScopeTag || "other";
  if (!forcedScopeTag) {
    if (curAcc && assignedAcc === curAcc) {
      scopeTag = ["done", "closed", "cancel", "resolved"].includes(status) ? "finished" : "assigned";
    } else if (curAcc && finishedAcc === curAcc) {
      scopeTag = "finished";
    } else if (["done", "closed", "cancel", "resolved"].includes(status)) {
      scopeTag = "finished";
    }
  }
  return {
    provider: "zentao",
    key: `${type}:${id}`,
    type,
    id,
    code: `#${id}`,
    displayId: `#${id}`,
    title: String(raw?.name || raw?.title || `${type === "bug" ? "Bug" : "任务"} #${id}`).trim(),
    status,
    statusLabel,
    rawState: status,
    story: raw?.story && String(raw.story) !== "0" ? String(raw.story) : "",
    storyTitle: String(raw?.storyTitle || "").trim(),
    projectName: String(raw?.executionName || raw?.projectName || raw?.productName || "").trim(),
    assigneeName: getZentaoNameStr(raw?.assignedTo) || getZentaoNameStr(raw?.finishedBy),
    priority: Number(raw?.pri || 0),
    scopeTag,
    url: cleanBase ? `${cleanBase}/${type}-view-${id}.html` : ""
  };
}
function parseZentaoWorkJson(res, field) {
  if (!res?.ok || !res?.data) return [];
  const rawData = res.data?.data !== void 0 ? res.data.data : res.data;
  let inner = rawData;
  if (typeof rawData === "string") {
    try {
      inner = JSON.parse(rawData);
    } catch {
      return [];
    }
  }
  const list = inner?.[field];
  if (Array.isArray(list)) return list;
  if (list && typeof list === "object") return Object.values(list);
  return [];
}
async function fetchZentaoItems(ztCfg, { forceRefresh = false } = {}) {
  const baseUrl = String(ztCfg?.baseUrl || "").trim().replace(/\/+$/, "");
  const account = String(ztCfg?.account || "").trim();
  const cacheKey = `${baseUrl}::${account}`;
  const now = Date.now();
  if (!forceRefresh && zentaoLiveCache.cacheKey === cacheKey && now - zentaoLiveCache.at < 3e4) {
    return { items: zentaoLiveCache.items, warning: zentaoLiveCache.warning };
  }
  const [assignedTasksRes, assignedBugsRes, finishedTasksRes, resolvedBugsRes] = await Promise.all([
    zentaoApiRequest(ztCfg, "/my-work-task-assignedTo.json", { timeoutMs: 12e3 }),
    zentaoApiRequest(ztCfg, "/my-work-bug-assignedTo.json", { timeoutMs: 12e3 }),
    zentaoApiRequest(ztCfg, "/my-work-task-finishedBy.json", { timeoutMs: 12e3 }),
    zentaoApiRequest(ztCfg, "/my-work-bug-resolvedBy.json", { timeoutMs: 12e3 })
  ]);
  const warnings = [];
  if (!assignedTasksRes.ok && !finishedTasksRes.ok) {
    warnings.push(`任务拉取失败: ${assignedTasksRes.error || finishedTasksRes.error || "未知错误"}`);
  }
  if (!assignedBugsRes.ok && !resolvedBugsRes.ok) {
    warnings.push(`Bug 拉取失败: ${assignedBugsRes.error || resolvedBugsRes.error || "未知错误"}`);
  }
  const byKey = /* @__PURE__ */ new Map();
  const addList = (list, type, forcedScopeTag) => {
    for (const raw of list) {
      const norm = normalizeZentaoApiItem(raw, type, baseUrl, account, forcedScopeTag);
      if (norm && !byKey.has(norm.key)) {
        byKey.set(norm.key, norm);
      }
    }
  };
  addList(parseZentaoWorkJson(assignedTasksRes, "tasks"), "task", "assigned");
  addList(parseZentaoWorkJson(assignedBugsRes, "bugs"), "bug", "assigned");
  addList(parseZentaoWorkJson(finishedTasksRes, "tasks"), "task", "finished");
  addList(parseZentaoWorkJson(resolvedBugsRes, "bugs"), "bug", "finished");
  const items = Array.from(byKey.values());
  const warning = warnings.join("；");
  if (assignedTasksRes.ok || assignedBugsRes.ok || finishedTasksRes.ok || resolvedBugsRes.ok) {
    zentaoLiveCache = { at: now, cacheKey, items, warning };
  }
  return { items, warning };
}
async function lookupZentaoItem(ztCfg, idInput, type = "task") {
  const m = String(idInput || "").trim().match(/(\d+)/);
  if (!m) throw new Error("请输入有效的禅道数字编号（如 12345）");
  const numId = m[1];
  const ep = type === "bug" ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 1e4 });
  if (!res.ok || !res.data?.id) {
    throw new Error(res.error || `未找到禅道${type === "bug" ? "Bug" : "任务"} #${numId}`);
  }
  return normalizeZentaoApiItem(res.data, type, ztCfg.baseUrl, ztCfg.account);
}
async function fetchZentaoDetailForNewSession(ztCfg, binding) {
  const isBug = binding?.type === "bug";
  const numId = String(binding?.id || "").replace(/\D+/g, "");
  if (!numId) return null;
  const ep = isBug ? `/api.php/v1/bugs/${numId}` : `/api.php/v1/tasks/${numId}`;
  const res = await zentaoApiRequest(ztCfg, ep, { timeoutMs: 1e4 });
  if (!res.ok || !res.data) return null;
  const detail = res.data;
  const storyId = String(detail.story || binding.story || "").replace(/\D+/g, "");
  let storyDetail = null;
  if (storyId && storyId !== "0") {
    const sRes = await zentaoApiRequest(ztCfg, `/api.php/v1/stories/${storyId}`, { timeoutMs: 8e3 }).catch(() => ({ ok: false, data: null }));
    if (sRes.ok && sRes.data) storyDetail = sRes.data;
  }
  return {
    isBug,
    binding,
    detail,
    storyDetail,
    baseUrl: ztCfg.baseUrl
  };
}
function buildZentaoDetailView({ isBug, binding, detail, storyDetail, baseUrl }) {
  const numId = String(detail?.id || binding?.id || "").trim();
  const status = String(detail?.status || binding?.status || "").trim().toLowerCase();
  const statusMap = isBug ? ZT_BUG_STATUS_LABELS : ZT_TASK_STATUS_LABELS;
  const statusLabel = statusMap[status] || status;
  const reqSections = [];
  if (storyDetail) {
    const spec = stripHtmlForPrompt(storyDetail.spec || "");
    const verify = stripHtmlForPrompt(storyDetail.verify || "");
    if (spec) reqSections.push({ heading: "需求描述", body: spec });
    if (verify) reqSections.push({ heading: "验收标准", body: verify });
  }
  return {
    typeLabel: isBug ? "禅道 Bug" : "禅道任务",
    code: `#${numId}`,
    displayId: `#${numId}`,
    title: String(detail?.name || detail?.title || binding?.title || `#${numId}`).trim(),
    status,
    statusLabel,
    priority: detail?.pri ? `P${detail.pri}` : "",
    severity: isBug && detail?.severity ? `S${detail.severity}` : "",
    environment: isBug ? String(detail?.os || detail?.browser || "").trim() : "",
    resolution: isBug ? String(detail?.resolution || "").trim() : "",
    blockingReason: "",
    startDate: String(detail?.estStarted || detail?.realStarted || "").trim(),
    endDate: String(detail?.deadline || "").trim(),
    estimateHours: detail?.estimate != null ? Number(detail.estimate) : null,
    baseBranch: "",
    assigneeName: getZentaoNameStr(detail?.assignedTo) || binding?.assigneeName || "",
    createdByName: getZentaoNameStr(detail?.openedBy),
    parent: null,
    children: [],
    description: stripHtmlForPrompt(isBug ? detail?.steps || "" : detail?.desc || ""),
    acceptance: "",
    actualResult: "",
    expectedResult: "",
    requirement: storyDetail ? {
      code: `#${storyDetail.id}`,
      title: String(storyDetail.title || "").trim(),
      sections: reqSections
    } : null,
    url: String(binding?.url || (baseUrl ? `${baseUrl}/${isBug ? "bug" : "task"}-view-${numId}.html` : "")).trim()
  };
}
async function startZentaoItem(ztCfg, rawItem) {
  const isBug = rawItem?.type === "bug";
  const numId = String(rawItem?.id || "").replace(/\D+/g, "");
  if (!numId) return { ok: false, error: "无效的禅道编号" };
  if (isBug) {
    return { ok: false, error: "禅道 Bug 无需执行「开始」，请直接操作「完成/解决」" };
  }
  const curRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}`, { timeoutMs: 8e3 });
  const curStatus = String(curRes.data?.status || rawItem?.status || "").toLowerCase();
  if (curStatus === "doing") {
    const patchedFields2 = { status: "doing", statusLabel: "进行中", rawState: "doing", scopeTag: "assigned" };
    syncDevCollabItemStateLocally(numId, false, patchedFields2);
    return { ok: true, alreadyStarted: true, message: `#${numId} 在禅道已是「进行中」`, patchedFields: patchedFields2 };
  }
  const startRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}/start`, {
    method: "POST",
    body: { consumed: Number(curRes.data?.consumed || 0), left: Number(curRes.data?.left || 1) },
    timeoutMs: 1e4
  });
  if (!startRes.ok) return { ok: false, error: startRes.error || "开始禅道任务失败" };
  const patchedFields = { status: "doing", statusLabel: "进行中", rawState: "doing", scopeTag: "assigned" };
  syncDevCollabItemStateLocally(numId, false, patchedFields);
  return { ok: true, alreadyStarted: false, message: `已开始禅道任务 #${numId}（进行中）`, patchedFields };
}
async function completeZentaoItem(ztCfg, rawItem, reason = "") {
  const isBug = rawItem?.type === "bug";
  const numId = String(rawItem?.id || "").replace(/\D+/g, "");
  if (!numId) return { ok: false, error: "无效的禅道编号" };
  const comment = String(reason || "").trim();
  if (isBug) {
    const res2 = await zentaoApiRequest(ztCfg, `/api.php/v1/bugs/${numId}/resolve`, {
      method: "POST",
      body: { resolution: "fixed", comment },
      timeoutMs: 1e4
    });
    if (!res2.ok) return { ok: false, error: res2.error || "解决禅道 Bug 失败" };
    const patchedFields2 = { status: "resolved", statusLabel: "已解决", rawState: "resolved", scopeTag: "finished" };
    syncDevCollabItemStateLocally(numId, true, patchedFields2);
    return { ok: true, alreadyDone: false, message: `已将禅道 Bug #${numId} 标记为已解决`, patchedFields: patchedFields2 };
  }
  const curRes = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}`, { timeoutMs: 8e3 });
  const totalConsumed = Number(curRes.data?.consumed || 0);
  const res = await zentaoApiRequest(ztCfg, `/api.php/v1/tasks/${numId}/finish`, {
    method: "POST",
    body: { currentConsumed: 0, consumed: totalConsumed, left: 0, comment },
    timeoutMs: 1e4
  });
  if (!res.ok) return { ok: false, error: res.error || "完成禅道任务失败" };
  const patchedFields = { status: "done", statusLabel: "已完成", rawState: "done", scopeTag: "finished" };
  syncDevCollabItemStateLocally(numId, false, patchedFields);
  return { ok: true, alreadyDone: false, message: `已完成禅道任务 #${numId}`, patchedFields };
}

// src/server/git/state.ts
async function getWorktreesState(repoRoot, opts = {}) {
  const { stdout } = await runGit(repoRoot, ["worktree", "list", "--porcelain"]).catch(() => ({ stdout: "" }));
  const rawList = parseWorktreePorcelain(stdout);
  if (!rawList.length) return [];
  const mainRoot = rawList[0].path;
  const modsName = detectMrModsName(mainRoot, []);
  const mainDepRelDirs = discoverNodeModulesRelDirs(mainRoot, modsName);
  const hasSubWtNodeModules = rawList.some((wt, idx) => {
    if (idx === 0 || !existsSync7(wt.path)) return false;
    return (mainDepRelDirs.length ? mainDepRelDirs : [""]).some(
      (relDir) => pathEntryExists(resolveNodeModulesPath(wt.path, relDir))
    );
  });
  if (hasSubWtNodeModules) {
    ensureExcludeNodeModules(mainRoot, modsName);
  }
  const mainBase = opts.mainBase?.ref ? opts.mainBase : await detectMainBaseRef(mainRoot);
  const remoteShortSet = opts.remoteShortSet instanceof Set ? opts.remoteShortSet : null;
  const isSilentPoll = Boolean(opts.isSilentPoll);
  const activeNorm = resolve7(repoRoot);
  const notesMap = readWorktreeNotesMap();
  const results = await Promise.all(
    rawList.map(async (wt) => {
      const exists = existsSync7(wt.path);
      const isActive = samePath(wt.path, activeNorm);
      const wtKey = wtPathKey(wt.path);
      if (activeWorktreeCreates.has(wtKey)) return null;
      let statusInfo = { ahead: 0, behind: 0, upstream: "", changesCount: 0, conflictsCount: 0 };
      let shortHash = wt.head ? wt.head.slice(0, 7) : "";
      let relTime = "";
      let subject = "";
      let unpushedCount = 0;
      let isMergedToMain = false;
      let isMerging = false;
      let hasRemote = false;
      let conflictTarget = null;
      let remoteTempBranch = "";
      if (exists) {
        const cachedOther = !isActive && isSilentPoll ? worktreeOtherCache.get(wtKey) : null;
        if (cachedOther && Date.now() - cachedOther.ts < SILENT_POLL_CACHE_TTL_MS && cachedOther.head === wt.head && cachedOther.branch === wt.branch) {
          statusInfo = cachedOther.statusInfo;
          shortHash = cachedOther.shortHash;
          relTime = cachedOther.relTime;
          subject = cachedOther.subject;
          unpushedCount = cachedOther.unpushedCount;
          isMergedToMain = cachedOther.isMergedToMain;
          isMerging = cachedOther.isMerging;
          hasRemote = cachedOther.hasRemote;
          conflictTarget = cachedOther.conflictTarget;
          remoteTempBranch = cachedOther.remoteTempBranch;
        } else {
          const gitDirAbs = isActive && opts.activeGitDirAbs ? opts.activeGitDirAbs : await resolveWorktreeGitDir(wt.path);
          const [st, logInfo, cMeta] = await Promise.all([
            isActive && opts.activeStatusObj ? Promise.resolve(opts.activeStatusObj) : runGit(wt.path, ["status", "--porcelain=v1", "-b", "-unormal"]).then((r) => refineConflictStatus(wt.path, parseGitStatusOutput(r.stdout))).catch(() => ({ ahead: 0, behind: 0, upstream: "", files: [], conflictFiles: [] })),
            isActive && opts.activeFirstCommit ? Promise.resolve(opts.activeFirstCommit) : runGit(wt.path, ["log", "-1", "--format=%h	%cr	%s"]).then((r) => {
              const [h, rt, ...subj] = (r.stdout || "").trim().split("	");
              return { h: h || "", rt: rt || "", subj: subj.join("	") || "" };
            }).catch(() => ({ h: "", rt: "", subj: "" })),
            wt.isMain ? Promise.resolve(null) : readWorktreeConflictMeta(wt.path, gitDirAbs)
          ]);
          statusInfo = {
            ahead: st.ahead,
            behind: st.behind,
            upstream: st.upstream,
            changesCount: st.files.length,
            conflictsCount: st.conflictFiles.length
          };
          if (logInfo.h) shortHash = logInfo.h;
          relTime = logInfo.rt || "";
          subject = logInfo.subj || "";
          isMerging = Boolean(gitDirAbs && existsSync7(join6(gitDirAbs, "MERGE_HEAD")));
          conflictTarget = cMeta;
          if (!wt.isMain && wt.detached && cMeta?.targetEnv) {
            const tempName = basename5(wt.path);
            const hasTempRemote = remoteShortSet ? remoteShortSet.has(`origin/${tempName}`) : await runGit(mainRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${tempName}`]).then(() => true).catch(() => false);
            if (hasTempRemote) remoteTempBranch = tempName;
            if (!isMerging) {
              unpushedCount = await runGit(wt.path, ["rev-list", "--count", `origin/${cMeta.targetEnv}..HEAD`]).then((r) => Number(r.stdout.trim()) || 0).catch(() => 0);
            }
          }
          if (!wt.isMain && !wt.detached && wt.branch) {
            hasRemote = Boolean(st.upstream) || (remoteShortSet ? remoteShortSet.has(`origin/${wt.branch}`) : await runGit(mainRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/origin/${wt.branch}`]).then(() => true).catch(() => false));
            const extraTasks = [];
            if (st.upstream) {
              unpushedCount = st.ahead;
            } else if (mainBase.ref) {
              extraTasks.push(
                runGit(wt.path, ["rev-list", "--count", `${mainBase.ref}..HEAD`]).then((cntRes) => {
                  unpushedCount = Number(cntRes.stdout.trim()) || 0;
                }).catch(() => {
                })
              );
            }
            if (mainBase.ref && mainBase.hash && wt.head && wt.head.slice(0, mainBase.hash.length) !== mainBase.hash && !PROTECTED_REMOTE_BRANCHES.has(wt.branch)) {
              extraTasks.push(
                runGit(wt.path, ["merge-base", "--is-ancestor", "HEAD", mainBase.ref]).then(() => {
                  isMergedToMain = true;
                }).catch(() => {
                })
              );
            }
            if (extraTasks.length) await Promise.all(extraTasks);
          }
          worktreeOtherCache.set(wtKey, {
            ts: Date.now(),
            head: wt.head,
            branch: wt.branch,
            statusInfo,
            shortHash,
            relTime,
            subject,
            unpushedCount,
            isMergedToMain,
            isMerging,
            hasRemote,
            conflictTarget,
            remoteTempBranch
          });
        }
      }
      const nmInfo = inspectWorktreeNodeModules(wt.path, mainRoot, modsName);
      return {
        ...wt,
        name: basename5(wt.path),
        exists,
        isActive,
        shortHash,
        relTime,
        subject,
        hasNodeModules: nmInfo.hasNodeModules,
        hasDepsTargets: nmInfo.hasDepsTargets,
        depsDirs: nmInfo.depsDirs,
        isNodeModulesSymlink: nmInfo.isNodeModulesSymlink,
        nodeModulesMode: nmInfo.nodeModulesMode,
        depsCloning: activeDepsClones.has(wtKey),
        unpushedCount,
        isMergedToMain,
        isMerging,
        hasRemote,
        conflictTarget,
        remoteTempBranch,
        note: notesMap[wtKey] || "",
        ...statusInfo
      };
    })
  );
  return results.filter(Boolean);
}
async function getRepoState(workspaceInput, prevEtag = "", opts = {}) {
  const repoRoot = await resolveRepoRoot(workspaceInput);
  const repoName = basename5(repoRoot);
  const isSilentPoll = Boolean(prevEtag);
  const useOtherCache = Boolean(isSilentPoll || opts.reuseOtherCache);
  const [
    headInfo,
    statusRes,
    refsInfo,
    stashRes,
    logRes,
    submodulesRaw
  ] = await Promise.all([
    readHeadAndGitDir(repoRoot),
    runGit(repoRoot, ["status", "--porcelain=v1", "-b", "-uall"]).catch(() => ({ stdout: "" })),
    readAllRefsOnce(repoRoot),
    runGit(repoRoot, [
      "stash",
      "list",
      "--format=%gd	%cr	%gs"
    ]).catch(() => ({ stdout: "" })),
    runGit(repoRoot, [
      "log",
      "-n",
      "12",
      "--format=%h	%cr	%an	%s"
    ]).catch(() => ({ stdout: "" })),
    getSubmodulesState(repoRoot, { isSilentPoll: useOtherCache })
  ]);
  const { gitDirAbs, headHash, currentBranch } = headInfo;
  const isMerging = existsSync7(join6(gitDirAbs, "MERGE_HEAD"));
  let mergeMessage = "";
  if (isMerging && existsSync7(join6(gitDirAbs, "MERGE_MSG"))) {
    try {
      mergeMessage = readFileSync6(join6(gitDirAbs, "MERGE_MSG"), "utf-8").trim();
    } catch {
    }
  }
  const statusObj = refineConflictStatus(repoRoot, parseGitStatusOutput(statusRes.stdout));
  const firstLogLine = String(logRes.stdout || "").split(/\r?\n/)[0] || "";
  const [fh, frt, _fau, ...fsubj] = firstLogLine.split("	");
  const activeFirstCommit = fh ? { h: fh, rt: frt || "", subj: fsubj.join("	") || "" } : null;
  const worktrees = await getWorktreesState(repoRoot, {
    activeStatusObj: statusObj,
    activeGitDirAbs: gitDirAbs,
    activeFirstCommit,
    remoteShortSet: refsInfo.remoteShortSet,
    mainBase: refsInfo.mainBase,
    isSilentPoll: useOtherCache
  });
  if (worktrees.length > 1) {
    schedulePrewarmWorktreeSessions(worktrees);
  }
  const hash = createHash("sha1").update(repoRoot).update("\0").update(currentBranch).update("\0").update(headHash).update("\0").update(statusRes.stdout).update("\0").update(refsInfo.localStdout).update("\0").update(refsInfo.remoteHashSig || String(refsInfo.remoteStdout.length)).update("\0").update(stashRes.stdout).update("\0").update(isMerging ? "1" : "0").update("\0").update(`${statusObj.conflictFiles.length}|${statusObj.resolvedUnstagedCount}`);
  for (const sub of submodulesRaw) {
    hash.update("\0").update(sub.rawStatus);
  }
  for (const wt of worktrees) {
    hash.update("\0").update(`${wt.path}|${wt.branch}|${wt.shortHash}|${wt.changesCount}|${wt.conflictsCount}|${wt.unpushedCount}|${wt.isMergedToMain ? 1 : 0}|${wt.isMerging ? 1 : 0}|${wt.hasNodeModules ? 1 : 0}|${wt.nodeModulesMode || ""}|${wt.depsCloning ? 1 : 0}|${wt.prunable ? 1 : 0}|${wt.conflictTarget?.targetEnv || ""}|${wt.note || ""}`);
  }
  const mainRepoRoot = worktrees[0]?.path || repoRoot;
  const taskSource = getTaskSourceSummary();
  let ztBindings = computeZentaoBindingsForRepo(mainRepoRoot);
  const activeBranches = /* @__PURE__ */ new Set();
  if (currentBranch) activeBranches.add(currentBranch);
  for (const wt of worktrees) {
    if (wt?.branch) activeBranches.add(wt.branch);
  }
  if (refsInfo.localStdout) {
    for (const line of String(refsInfo.localStdout).split(/\r?\n/)) {
      const bn = line.split("	")[0]?.trim();
      if (bn) activeBranches.add(bn);
    }
  }
  if (taskSource.activeProvider === "devcollab") {
    if (opts.refreshBugs) {
      await refreshDevCollabRelatedBugs(ztBindings, activeBranches, { forceRefresh: true }).catch(() => {
      });
      ztBindings = computeZentaoBindingsForRepo(mainRepoRoot);
    } else {
      scheduleDevCollabRelatedBugsRefresh(ztBindings, activeBranches);
    }
  }
  const ztSig = Object.keys(ztBindings).sort().map((k) => {
    const b = ztBindings[k];
    const items = Array.isArray(b.items) && b.items.length ? b.items : [b];
    const itemsSig = items.map((it) => {
      const bugsSig = Array.isArray(it.relatedBugs) ? it.relatedBugs.map((bug) => `${bug.id}:${bug.rawState || bug.status || ""}:${bug.assigneeId || ""}`).join(",") : "";
      return `${it.key}:${it.status || ""}:${it.rawState || ""}:${it.statusLabel || ""}:${it.assigneeId || ""}:${it.title || ""}:${it.backendName || ""}:[${bugsSig}]`;
    }).join(";");
    return `${k}=(${itemsSig})`;
  }).join("|");
  hash.update("\0").update(`${taskSource.activeProvider}|${taskSource.devcollabConfigured ? 1 : 0}|${taskSource.assigneeId || ""}|${ztSig}`);
  const etag = hash.digest("hex").slice(0, 16);
  if (prevEtag && prevEtag === etag) {
    return { ok: true, unchanged: true, etag };
  }
  const parts = parseRepoSnapshotParts({
    currentBranch,
    headHash,
    statusObj,
    statusStdout: statusRes.stdout,
    localStdout: refsInfo.localStdout,
    remoteStdout: refsInfo.remoteStdout,
    stashStdout: stashRes.stdout,
    logStdout: logRes.stdout
  });
  const mrScriptPath = findMrScriptPath(repoRoot);
  const modsName = detectMrModsName(repoRoot, submodulesRaw);
  const mainRepoName = basename5(mainRepoRoot);
  const repoNorm = resolve7(repoRoot);
  const branchWtMap = /* @__PURE__ */ new Map();
  for (const wt of worktrees) {
    if (wt.branch && !samePath(wt.path, repoNorm)) {
      branchWtMap.set(wt.branch, wt.path);
    }
  }
  parts.localBranches = parts.localBranches.map((b) => ({
    ...b,
    worktreePath: branchWtMap.get(b.name) || ""
  }));
  const zentaoAvailable = Boolean(taskSource.available);
  return {
    ok: true,
    platform: process.platform,
    etag,
    repoRoot,
    repoName,
    mainRepoRoot,
    mainRepoName,
    worktrees,
    isMerging,
    mergeMessage,
    hasMrScript: Boolean(mrScriptPath),
    hasMods: Boolean(modsName),
    modsName,
    zentaoAvailable,
    taskSource,
    zentaoBindings: ztBindings,
    submodules: submodulesRaw.map(({ rawStatus, ...rest }) => rest),
    conflictFinishEvents: getConflictFinishEvents(mainRepoRoot),
    ...parts
  };
}

// src/server/compare/index.ts
import { randomUUID as randomUUID3 } from "node:crypto";
import net from "node:net";
import { existsSync as existsSync8, readFileSync as readFileSync7, statSync as statSync4 } from "node:fs";
import { join as join7, resolve as resolve8, sep as sep3, toNamespacedPath as toNamespacedPath2 } from "node:path";
import { homedir as homedir5 } from "node:os";
function parseFirstChangedLineFromDiff(diffText) {
  const m = String(diffText || "").match(/^@@\s+-\d+(?:,\d+)?\s+\+(\d+)(?:,(\d+))?\s+@@/m);
  if (!m) return 1;
  const line = Number.parseInt(m[1], 10);
  return Number.isFinite(line) && line > 0 ? line : 1;
}
function findFirstConflictMarkerLine(text) {
  const lines = String(text || "").split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].startsWith("<<<<<<<")) return i + 1;
  }
  return 1;
}
async function readGitBlobSafe(repoRoot, spec) {
  try {
    const { stdout } = await runGit(repoRoot, ["show", spec]);
    return { ok: true, text: stdout };
  } catch {
    return { ok: false, text: "" };
  }
}
function readWorktreeFileSafe(repoRoot, relFile, maxBytes = 256 * 1024) {
  const abs = resolve8(repoRoot, relFile);
  const rootPrefix = resolve8(repoRoot);
  if (abs !== rootPrefix && !abs.startsWith(rootPrefix + sep3)) {
    throw new Error("非法文件路径");
  }
  const safeAbs = process.platform === "win32" ? toNamespacedPath2(abs) : abs;
  if (!existsSync8(safeAbs)) return { exists: false, isBinary: false, truncated: false, text: "" };
  const st = statSync4(safeAbs);
  if (st.isDirectory()) return { exists: false, isBinary: false, truncated: false, text: "" };
  const buf = readFileSync7(safeAbs);
  const sample = buf.subarray(0, Math.min(buf.length, 4096));
  const isBinary = sample.includes(0);
  if (isBinary) return { exists: true, isBinary: true, truncated: false, text: "" };
  const truncated = buf.length > maxBytes;
  const slice = truncated ? buf.subarray(0, maxBytes) : buf;
  return { exists: true, isBinary: false, truncated, text: slice.toString("utf-8") };
}
function isSafeGitRef(ref) {
  const s = String(ref || "").trim();
  if (!s || s.length > 200) return false;
  if (s.startsWith("-")) return false;
  if (/[\s\x00-\x1f\x7f~:?*[\]\\]/.test(s.replace(/[~^]/g, ""))) return false;
  if (s.includes("..") || s.includes("@{")) return false;
  return true;
}
function formatRefShortLabel(ref) {
  if (ref === "WORKTREE") return "工作区 (Worktree)";
  if (ref === "INDEX") return "暂存区 (Index)";
  if (ref === "EMPTY") return "空文件";
  if (/^[0-9a-f]{12,40}(\^\d*|~\d+)?$/i.test(ref)) {
    const suffix = ref.slice(ref.search(/[\^~]|$/));
    return ref.slice(0, 7) + suffix;
  }
  return ref;
}
async function readCompareSide(repoRoot, ref, gitFile, rawFile, maxBytes) {
  if (ref === "EMPTY") {
    return { ok: true, exists: false, isBinary: false, truncated: false, text: "", label: "空文件" };
  }
  if (ref === "WORKTREE") {
    const wt = readWorktreeFileSafe(repoRoot, rawFile, maxBytes);
    return { ...wt, ok: wt.exists, label: wt.exists ? "工作区 (Worktree)" : "已删除 (工作区)" };
  }
  if (ref === "INDEX") {
    const blob2 = await readGitBlobSafe(repoRoot, `:0:${gitFile}`);
    return {
      ok: blob2.ok,
      exists: blob2.ok,
      isBinary: blob2.text.includes("\0"),
      truncated: false,
      text: blob2.text || "",
      label: blob2.ok ? "暂存区 (Index)" : "暂存区 (无)"
    };
  }
  const blob = await readGitBlobSafe(repoRoot, `${ref}:${gitFile}`);
  const short = formatRefShortLabel(ref);
  return {
    ok: blob.ok,
    exists: blob.ok,
    isBinary: blob.text.includes("\0"),
    truncated: false,
    text: blob.text || "",
    label: blob.ok ? short : `${short} (不存在)`
  };
}
function parsePorcelainBlame(stdout, currentUser) {
  const linesArr = String(stdout || "").split(/\r?\n/);
  const commits = {};
  const lines = [];
  let curHash = "";
  let curOrigLine = 0;
  let curFinalLine = 0;
  let meta = null;
  for (let i = 0; i < linesArr.length; i += 1) {
    const line = linesArr[i];
    if (!line) continue;
    if (line.startsWith("	")) {
      if (curHash && curFinalLine > 0) {
        if (!commits[curHash] && meta) {
          const isUncommitted = /^0+$/.test(curHash);
          const author = isUncommitted ? currentUser?.name || "Unknown" : meta.author || "Unknown";
          const authorMail = isUncommitted ? currentUser?.email || "" : meta.authorMail || "";
          commits[curHash] = {
            hash: curHash,
            shortHash: isUncommitted ? "未提交" : curHash.slice(0, 7),
            uncommitted: isUncommitted,
            author,
            authorMail,
            authorTime: Number(meta.authorTime) || 0,
            summary: isUncommitted ? "未提交的更改" : meta.summary || "",
            isSelf: isUncommitted || isSameGitUser(author, authorMail, currentUser),
            filename: meta.filename || ""
          };
        }
        lines[curFinalLine - 1] = [curHash, curOrigLine];
      }
      curHash = "";
      meta = null;
      continue;
    }
    const headerM = line.match(/^([0-9a-f]{40})\s+(\d+)\s+(\d+)(?:\s+(\d+))?$/);
    if (headerM) {
      curHash = headerM[1];
      curOrigLine = Number.parseInt(headerM[2], 10);
      curFinalLine = Number.parseInt(headerM[3], 10);
      meta = commits[curHash] ? null : { author: "", authorMail: "", authorTime: 0, summary: "", filename: "" };
      continue;
    }
    if (!meta) continue;
    if (line.startsWith("author ")) meta.author = line.slice(7).trim();
    else if (line.startsWith("author-mail ")) meta.authorMail = line.slice(12).replace(/^<|>$/g, "").trim();
    else if (line.startsWith("author-time ")) meta.authorTime = Number.parseInt(line.slice(12).trim(), 10) || 0;
    else if (line.startsWith("summary ")) meta.summary = line.slice(8).trim();
    else if (line.startsWith("filename ")) meta.filename = line.slice(9).trim();
  }
  return { commits, lines };
}
function extractLineSnippetFromDiff(diffText, targetLine) {
  const all = String(diffText || "").split(/\r?\n/);
  const hunks = [];
  let cur = null;
  let oldLn = 0;
  let newLn = 0;
  for (const line of all) {
    const hm = line.match(/^@@\s+-(\d+)(?:,(\d+))?\s+\+(\d+)(?:,(\d+))?\s+@@/);
    if (hm) {
      if (cur) hunks.push(cur);
      oldLn = Number.parseInt(hm[1], 10);
      newLn = Number.parseInt(hm[3], 10);
      cur = { header: line, newStart: newLn, newEnd: newLn + Math.max(0, Number.parseInt(hm[4] ?? "1", 10) - 1), rows: [] };
      continue;
    }
    if (!cur) continue;
    if (line.startsWith("+") && !line.startsWith("+++")) {
      cur.rows.push({ type: "add", line: newLn, text: line.slice(1) });
      newLn += 1;
    } else if (line.startsWith("-") && !line.startsWith("---")) {
      cur.rows.push({ type: "del", line: oldLn, text: line.slice(1) });
      oldLn += 1;
    } else if (line.startsWith(" ")) {
      cur.rows.push({ type: "ctx", line: newLn, text: line.slice(1) });
      oldLn += 1;
      newLn += 1;
    }
  }
  if (cur) hunks.push(cur);
  if (!hunks.length) return [];
  let chosen = null;
  if (targetLine > 0) {
    chosen = hunks.find((h) => h.rows.some((r) => r.type === "add" && r.line === targetLine)) || hunks.find((h) => targetLine >= h.newStart && targetLine <= h.newEnd);
  }
  if (!chosen) chosen = hunks[0];
  let centerIdx = chosen.rows.findIndex((r) => r.type === "add" && r.line === targetLine);
  if (centerIdx < 0) centerIdx = chosen.rows.findIndex((r) => r.type !== "ctx");
  if (centerIdx < 0) centerIdx = 0;
  const start = Math.max(0, centerIdx - 2);
  const end = Math.min(chosen.rows.length, start + 5);
  return chosen.rows.slice(start, end).map((r, idx) => ({
    ...r,
    isTarget: start + idx === centerIdx && targetLine > 0
  }));
}
function parseNumstatNewPath(rawPath) {
  const s = String(rawPath || "").trim();
  if (!s.includes("=>")) return s;
  const braceM = s.match(/^(.*)\{([^{}]*?)\s*=>\s*([^{}]*?)\}(.*)$/);
  if (braceM) {
    return `${braceM[1]}${braceM[3]}${braceM[4]}`.replace(/\/+/g, "/").replace(/^\//, "");
  }
  const arrowIdx = s.lastIndexOf("=>");
  return arrowIdx >= 0 ? s.slice(arrowIdx + 2).trim() : s;
}
function resolveAntigravityPortFile() {
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join7(homedir5(), "AppData", "Roaming");
    const roamingPath = join7(appData, "Antigravity", "DevToolsActivePort");
    if (existsSync8(roamingPath)) return roamingPath;
    const localAppData = process.env.LOCALAPPDATA || join7(homedir5(), "AppData", "Local");
    const localPath = join7(localAppData, "Antigravity", "DevToolsActivePort");
    if (existsSync8(localPath)) return localPath;
    return roamingPath;
  }
  if (process.platform === "linux") {
    const cfg = process.env.XDG_CONFIG_HOME || join7(homedir5(), ".config");
    return join7(cfg, "Antigravity", "DevToolsActivePort");
  }
  return join7(homedir5(), "Library", "Application Support", "Antigravity", "DevToolsActivePort");
}
function connectCdpWs(wsUrl, timeoutMs = 1800) {
  const u = new URL(wsUrl);
  return new Promise((resolvePromise, rejectPromise) => {
    const sock = net.createConnection(Number(u.port), u.hostname);
    const key = randomUUID3().replace(/-/g, "").slice(0, 16);
    const wsKey = Buffer.from(key).toString("base64");
    let upgraded = false;
    let buf = Buffer.alloc(0);
    let nextId = 1;
    const pending = /* @__PURE__ */ new Map();
    const timer = setTimeout(() => {
      sock.destroy();
      rejectPromise(new Error("CDP connect timeout"));
    }, timeoutMs);
    sock.on("connect", () => {
      sock.write(
        `GET ${u.pathname}${u.search} HTTP/1.1\r
Host: ${u.host}\r
Upgrade: websocket\r
Connection: Upgrade\r
Sec-WebSocket-Key: ${wsKey}\r
Sec-WebSocket-Version: 13\r
\r
`
      );
    });
    sock.on("data", (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      if (!upgraded) {
        const idx = buf.indexOf("\r\n\r\n");
        if (idx === -1) return;
        upgraded = true;
        clearTimeout(timer);
        buf = buf.subarray(idx + 4);
        resolvePromise({
          call(method, params = {}) {
            const id = nextId++;
            const payload = Buffer.from(JSON.stringify({ id, method, params }), "utf8");
            const mask = Buffer.from([
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256),
              Math.floor(Math.random() * 256)
            ]);
            let hdr;
            if (payload.length < 126) {
              hdr = Buffer.from([129, 128 | payload.length]);
            } else if (payload.length < 65536) {
              hdr = Buffer.from([129, 128 | 126, payload.length >> 8 & 255, payload.length & 255]);
            } else {
              hdr = Buffer.alloc(10);
              hdr[0] = 129;
              hdr[1] = 128 | 127;
              hdr.writeBigUInt64BE(BigInt(payload.length), 2);
            }
            const masked = Buffer.alloc(payload.length);
            for (let i = 0; i < payload.length; i += 1) masked[i] = payload[i] ^ mask[i & 3];
            sock.write(Buffer.concat([hdr, mask, masked]));
            return new Promise((res, rej) => {
              const t = setTimeout(() => {
                pending.delete(id);
                rej(new Error("CDP call timeout"));
              }, timeoutMs);
              pending.set(id, { res, rej, t });
            });
          },
          close() {
            try {
              sock.end();
            } catch {
            }
          }
        });
      }
      while (buf.length >= 2) {
        const b1 = buf[1] & 127;
        let offset = 2;
        let len = b1;
        if (b1 === 126) {
          if (buf.length < 4) break;
          len = buf.readUInt16BE(2);
          offset = 4;
        } else if (b1 === 127) {
          if (buf.length < 10) break;
          len = Number(buf.readBigUInt64BE(2));
          offset = 10;
        }
        if (buf.length < offset + len) break;
        const frame = buf.subarray(offset, offset + len);
        const opcode = buf[0] & 15;
        buf = buf.subarray(offset + len);
        if (opcode === 8) {
          sock.end();
          break;
        }
        if (opcode === 1) {
          try {
            const msg = JSON.parse(frame.toString("utf8"));
            if (msg.id && pending.has(msg.id)) {
              const { res, t } = pending.get(msg.id);
              clearTimeout(t);
              pending.delete(msg.id);
              res(msg);
            }
          } catch {
          }
        }
      }
    });
    sock.on("error", (err) => {
      clearTimeout(timer);
      rejectPromise(err);
    });
  });
}
function buildHostCompareScript(compareUrl, compareParams = null) {
  return `(() => {
    const URL_STR = ${JSON.stringify(compareUrl)};
    const PARAMS = ${JSON.stringify(compareParams)};
    const VERSION = 3;

    const parseUrlObj = (u) => {
      try { return new URL(u); } catch { return null; }
    };
    const isLightBg = (bg) => {
      if (!bg) return false;
      const m = String(bg).match(/rgba?\\(\\s*(\\d+)\\s*,\\s*(\\d+)\\s*,\\s*(\\d+)/i);
      if (m) return (Number(m[1]) * 299 + Number(m[2]) * 587 + Number(m[3]) * 114) / 1000 > 140;
      if (/^#([0-9a-f]{6})$/i.test(bg)) {
        const h = bg.slice(1);
        return (parseInt(h.slice(0, 2), 16) * 299 + parseInt(h.slice(2, 4), 16) * 587 + parseInt(h.slice(4, 6), 16) * 114) / 1000 > 140;
      }
      return false;
    };

    const parsed = parseUrlObj(URL_STR);
    const sp = parsed?.searchParams;
    const bgParam = PARAMS?.bg || sp?.get('bg') || '';
    const lightMode = isLightBg(bgParam);
    const boxBg = lightMode ? '#F8F8F8' : '#181818';
    const colorScheme = lightMode ? 'light' : 'dark';
    const targetOriginPath = parsed ? (parsed.origin + parsed.pathname) : '';
    const resolvedParams = PARAMS || {
      workspace: sp?.get('workspace') || '',
      file: sp?.get('file') || '',
      staged: sp?.get('staged') === '1',
      untracked: sp?.get('untracked') === '1',
      conflict: sp?.get('conflict') === '1',
      conflictView: sp?.get('conflictView') || 'ours-working',
      bg: bgParam,
      fg: sp?.get('fg') || '',
    };

    let st = document.getElementById('gb-host-compare-style');
    if (!st) {
      st = document.createElement('style');
      st.id = 'gb-host-compare-style';
      document.head.appendChild(st);
    }
    st.textContent = \`
        #gb-host-compare-mask {
          position: fixed;
          inset: 0;
          z-index: 99998;
          background: rgba(0, 0, 0, 0.58);
          display: flex;
          align-items: center;
          justify-content: center;
          padding: 12px;
          opacity: 0;
          visibility: hidden;
          pointer-events: none;
          will-change: opacity;
          transition: opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0.12s;
        }
        #gb-host-compare-mask.open {
          opacity: 1;
          visibility: visible;
          pointer-events: auto;
          transition: opacity 0.14s cubic-bezier(0.22, 1, 0.36, 1), visibility 0s linear 0s;
        }
        #gb-host-compare-box {
          width: min(1560px, 96vw);
          height: min(93vh, 980px);
          border-radius: 10px;
          border: 1px solid rgba(128, 128, 128, 0.28);
          box-shadow: 0 24px 64px rgba(0, 0, 0, 0.52);
          overflow: hidden;
          background: \${boxBg};
          color-scheme: \${colorScheme};
          transform: translate3d(0, 6px, 0);
          opacity: 0;
          will-change: transform, opacity;
          backface-visibility: hidden;
          transition: transform 0.14s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.12s cubic-bezier(0.22, 1, 0.36, 1);
        }
        #gb-host-compare-mask.open #gb-host-compare-box {
          transform: translate3d(0, 0, 0);
          opacity: 1;
        }
        #gb-host-compare-frame {
          width: 100%;
          height: 100%;
          border: none;
          display: block;
          background: \${boxBg};
          color-scheme: \${colorScheme};
        }
      \`;

    let stateObj = window.__gbHostCompareState;
    if (!stateObj || stateObj.version !== VERSION) {
      const oldMask = document.getElementById('gb-host-compare-mask');
      if (oldMask) oldMask.remove();
      if (stateObj?.onMessage) window.removeEventListener('message', stateObj.onMessage);
      if (stateObj?.onKeydown) window.removeEventListener('keydown', stateObj.onKeydown);
      if (stateObj?.fallbackTimer) clearTimeout(stateObj.fallbackTimer);
      stateObj = {
        version: VERSION,
        booted: false,
        loadedOriginPath: '',
        pendingReqId: 0,
        fallbackTimer: null,
        onMessage: null,
        onKeydown: null,
      };
      window.__gbHostCompareState = stateObj;
    }

    let mask = document.getElementById('gb-host-compare-mask');
    let frame = document.getElementById('gb-host-compare-frame');
    const closeModal = () => {
      stateObj.pendingReqId += 1;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      mask?.classList.remove('open');
    };
    const revealIfCurrent = (reqId) => {
      if (reqId !== undefined && reqId !== '' && String(reqId) !== String(stateObj.pendingReqId)) return;
      if (stateObj.fallbackTimer) {
        clearTimeout(stateObj.fallbackTimer);
        stateObj.fallbackTimer = null;
      }
      if (mask && !mask.classList.contains('open')) {
        mask.classList.add('open');
      }
      try { frame?.contentWindow?.focus?.(); } catch {}
    };

    if (!mask) {
      mask = document.createElement('div');
      mask.id = 'gb-host-compare-mask';
      mask.innerHTML = '<div id="gb-host-compare-box"><iframe id="gb-host-compare-frame" allowtransparency="true"></iframe></div>';
      document.body.appendChild(mask);
      frame = document.getElementById('gb-host-compare-frame');

      mask.addEventListener('mousedown', (e) => {
        if (e.target === mask) closeModal();
      });
      stateObj.onKeydown = (e) => {
        if (e.key === 'Escape' && mask.classList.contains('open')) closeModal();
      };
      window.addEventListener('keydown', stateObj.onKeydown);

      stateObj.onMessage = (e) => {
        const d = e.data;
        if (!d || typeof d !== 'object') return;
        if (d.type === 'gb-compare-booted') {
          stateObj.booted = true;
        } else if (d.type === 'gb-compare-ready') {
          stateObj.booted = true;
          revealIfCurrent(d.reqId);
        } else if (d.type === 'gb-close-host-compare') {
          closeModal();
        } else if (d.type === 'gb-open-file-editor') {
          closeModal();
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        } else if (d.type === 'gb-compare-mutated') {
          const sidecarFrame = Array.from(document.querySelectorAll('iframe')).find(
            (f) => f.id !== 'gb-host-compare-frame' && f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))
          );
          if (sidecarFrame?.contentWindow) {
            sidecarFrame.contentWindow.postMessage(d, '*');
          }
        }
      };
      window.addEventListener('message', stateObj.onMessage);
    }

    const reqId = ++stateObj.pendingReqId;
    if (stateObj.fallbackTimer) {
      clearTimeout(stateObj.fallbackTimer);
      stateObj.fallbackTimer = null;
    }

    const canReuse = Boolean(
      frame &&
      frame.contentWindow &&
      stateObj.booted &&
      targetOriginPath &&
      stateObj.loadedOriginPath === targetOriginPath
    );

    if (canReuse) {
      try {
        frame.contentWindow.postMessage({ type: 'gb-open-compare', reqId, params: resolvedParams }, '*');
        stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 450);
        return true;
      } catch {}
    }

    stateObj.booted = false;
    stateObj.loadedOriginPath = targetOriginPath;
    if (frame) {
      let nextUrl = URL_STR;
      if (parsed) {
        parsed.searchParams.set('reqId', String(reqId));
        nextUrl = parsed.toString();
      }
      frame.src = nextUrl;
    }
    stateObj.fallbackTimer = setTimeout(() => revealIfCurrent(reqId), 650);
    return true;
  })()`;
}
var cachedCompareCdpWsUrl = "";
function get_cachedCompareCdpWsUrl() {
  return cachedCompareCdpWsUrl;
}
function set_cachedCompareCdpWsUrl(v) {
  cachedCompareCdpWsUrl = v;
}

// src/server/platform/ide.ts
import { execFile as execFile5, spawn as spawn3 } from "node:child_process";
import { existsSync as existsSync9, readFileSync as readFileSync8, writeFileSync as writeFileSync3 } from "node:fs";
import { dirname as dirname6, isAbsolute as isAbsolute4, join as join8, relative as relative2, resolve as resolve9 } from "node:path";
import { homedir as homedir6 } from "node:os";
function detectInstalledIdes() {
  if (process.platform === "darwin") {
    const appRoots = ["/Applications", join8(homedir6(), "Applications")];
    const candidates2 = [
      { id: "antigravity-ide", name: "Antigravity IDE", apps: ["Antigravity IDE.app"], cli: "Contents/Resources/app/bin/antigravity-ide" },
      { id: "antigravity-code", name: "Antigravity Code", apps: ["Antigravity Code.app"], cli: "Contents/Resources/app/bin/antigravity-ide" },
      { id: "antigravity", name: "Antigravity", apps: ["Antigravity.app"], cli: "Contents/Resources/app/bin/antigravity", requireCli: true },
      { id: "cursor", name: "Cursor", apps: ["Cursor.app"], cli: "Contents/Resources/app/bin/cursor" },
      { id: "vscode", name: "VS Code", apps: ["Visual Studio Code.app"], cli: "Contents/Resources/app/bin/code" },
      { id: "vscode-insiders", name: "VS Code Insiders", apps: ["Visual Studio Code - Insiders.app"], cli: "Contents/Resources/app/bin/code-insiders" },
      { id: "trae", name: "Trae", apps: ["Trae.app"], cli: "Contents/Resources/app/bin/trae" },
      { id: "windsurf", name: "Windsurf", apps: ["Windsurf.app"], cli: "Contents/Resources/app/bin/windsurf" },
      { id: "kiro", name: "Kiro", apps: ["Kiro.app"], cli: "Contents/Resources/app/bin/kiro" },
      { id: "zed", name: "Zed", apps: ["Zed.app"] },
      { id: "webstorm", name: "WebStorm", apps: ["WebStorm.app"] },
      { id: "idea", name: "IntelliJ IDEA", apps: ["IntelliJ IDEA.app", "IntelliJ IDEA CE.app"] },
      { id: "pycharm", name: "PyCharm", apps: ["PyCharm.app", "PyCharm CE.app"] },
      { id: "goland", name: "GoLand", apps: ["GoLand.app"] },
      { id: "fleet", name: "Fleet", apps: ["Fleet.app"] },
      { id: "sublime", name: "Sublime Text", apps: ["Sublime Text.app"], cli: "Contents/SharedSupport/bin/subl" },
      { id: "xcode", name: "Xcode", apps: ["Xcode.app"] }
    ];
    const found2 = [];
    for (const item of candidates2) {
      let matchedPath = "";
      for (const root of appRoots) {
        for (const appName of item.apps) {
          const full = join8(root, appName);
          if (existsSync9(full)) {
            matchedPath = full;
            break;
          }
        }
        if (matchedPath) break;
      }
      if (!matchedPath) continue;
      const cliPath = item.cli && existsSync9(join8(matchedPath, item.cli)) ? join8(matchedPath, item.cli) : "";
      if (item.requireCli && !cliPath) continue;
      found2.push({ id: item.id, name: item.name, path: matchedPath, cliPath });
    }
    return found2;
  }
  const localPrograms = process.platform === "win32" ? join8(process.env.LOCALAPPDATA || join8(homedir6(), "AppData", "Local"), "Programs") : "";
  const candidates = [
    { id: "antigravity", name: "Antigravity", bins: ["antigravity", "agy"], winPaths: ["Antigravity/Antigravity.exe"] },
    { id: "cursor", name: "Cursor", bins: ["cursor"], winPaths: ["cursor/Cursor.exe"] },
    { id: "vscode", name: "VS Code", bins: ["code"], winPaths: ["Microsoft VS Code/Code.exe"] },
    { id: "vscode-insiders", name: "VS Code Insiders", bins: ["code-insiders"], winPaths: ["Microsoft VS Code Insiders/Code - Insiders.exe"] },
    { id: "trae", name: "Trae", bins: ["trae"], winPaths: ["Trae/Trae.exe"] },
    { id: "windsurf", name: "Windsurf", bins: ["windsurf"], winPaths: ["Windsurf/Windsurf.exe"] },
    { id: "kiro", name: "Kiro", bins: ["kiro"], winPaths: ["Kiro/Kiro.exe"] },
    { id: "zed", name: "Zed", bins: ["zed"], winPaths: [] },
    { id: "webstorm", name: "WebStorm", bins: ["webstorm", "webstorm64"], winPaths: [] },
    { id: "idea", name: "IntelliJ IDEA", bins: ["idea", "idea64"], winPaths: [] },
    { id: "fleet", name: "Fleet", bins: ["fleet"], winPaths: ["Fleet/Fleet.exe"] },
    { id: "sublime", name: "Sublime Text", bins: ["subl"], winPaths: [] }
  ];
  const found = [];
  for (const item of candidates) {
    let binPath = findExecutableInPath(item.bins);
    if (!binPath && localPrograms && Array.isArray(item.winPaths)) {
      for (const rel of item.winPaths) {
        const full = join8(localPrograms, rel);
        if (existsSync9(full)) {
          binPath = full;
          break;
        }
      }
    }
    if (binPath) found.push({ id: item.id, name: item.name, path: binPath });
  }
  return found;
}
function openFileInIde(workspacePath, relFile, line = 0, ideId = "") {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!workspacePath || !existsSync9(workspacePath)) {
      return rejectOpen(new Error("工作区目录不存在"));
    }
    const cleanRel = String(relFile || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!cleanRel) return rejectOpen(new Error("未指定文件"));
    const rootAbs = resolve9(workspacePath);
    const absFile = resolve9(rootAbs, cleanRel);
    const relCheck = relative2(rootAbs, absFile);
    if (relCheck.startsWith("..") || isAbsolute4(relCheck)) {
      return rejectOpen(new Error("非法文件路径"));
    }
    if (!existsSync9(absFile)) {
      return rejectOpen(new Error("文件不存在或已被删除"));
    }
    const ides = detectInstalledIdes();
    if (!ides.length) {
      const err = new Error("未检测到已安装的 IDE");
      err.code = "NO_IDE";
      return rejectOpen(err);
    }
    const chosen = ideId && ides.find((i) => i.id === ideId) || ides[0];
    const targetLine = Number(line) > 0 ? Math.floor(Number(line)) : 0;
    const isVscodeFamily = ["antigravity-ide", "antigravity-code", "antigravity", "cursor", "vscode", "vscode-insiders", "trae", "windsurf", "kiro"].includes(chosen.id);
    const isJetbrains = ["webstorm", "idea", "pycharm", "goland"].includes(chosen.id);
    const isColonLine = chosen.id === "sublime" || chosen.id === "zed";
    const fileWithLine = targetLine > 0 ? `${absFile}:${targetLine}` : absFile;
    const okPayload = {
      ideId: chosen.id,
      ideName: chosen.name,
      message: `已在 ${chosen.name} 中打开`
    };
    if (process.platform === "darwin") {
      const cleanEnv = {
        HOME: homedir6(),
        PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin",
        USER: process.env.USER || "",
        LOGNAME: process.env.LOGNAME || process.env.USER || "",
        TMPDIR: process.env.TMPDIR || "/tmp"
      };
      if (chosen.cliPath && isVscodeFamily) {
        const cliArgs2 = targetLine > 0 ? [rootAbs, "-g", fileWithLine] : [rootAbs, absFile];
        execFile5(chosen.cliPath, cliArgs2, { env: cleanEnv, timeout: 15e3 }, (err) => {
          if (err) {
            execFile5("/usr/bin/open", ["-a", chosen.path, rootAbs, absFile], { env: cleanEnv }, (openErr) => openErr ? rejectOpen(openErr) : resolveOpen(okPayload));
          } else {
            resolveOpen(okPayload);
          }
        });
        return;
      }
      if (chosen.cliPath && isColonLine) {
        execFile5(chosen.cliPath, [rootAbs, fileWithLine], { env: cleanEnv, timeout: 15e3 }, (err) => err ? rejectOpen(err) : resolveOpen(okPayload));
        return;
      }
      if (isJetbrains) {
        const jbArgs = targetLine > 0 ? ["-a", chosen.path, "--args", rootAbs, "--line", String(targetLine), absFile] : ["-a", chosen.path, "--args", rootAbs, absFile];
        execFile5("/usr/bin/open", jbArgs, { env: cleanEnv }, (err) => err ? rejectOpen(err) : resolveOpen(okPayload));
        return;
      }
      execFile5("/usr/bin/open", ["-a", chosen.path, rootAbs, absFile], { env: cleanEnv }, (err) => err ? rejectOpen(err) : resolveOpen(okPayload));
      return;
    }
    const cliArgs = isVscodeFamily ? targetLine > 0 ? [rootAbs, "-g", fileWithLine] : [rootAbs, absFile] : isJetbrains ? targetLine > 0 ? [rootAbs, "--line", String(targetLine), absFile] : [rootAbs, absFile] : isColonLine ? [rootAbs, fileWithLine] : [rootAbs, absFile];
    if (process.platform === "win32") {
      let settled = false;
      const done = (payload) => {
        if (!settled) {
          settled = true;
          resolveOpen(payload);
        }
      };
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(chosen.path), ...cliArgs.map(quoteWinArg)].join(" ");
      const child2 = /\.(cmd|bat)$/i.test(chosen.path) ? spawn3("cmd.exe", ["/d", "/s", "/c", `"${cmdLine}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }) : spawn3(chosen.path, cliArgs, { detached: true, stdio: "ignore", windowsHide: true });
      child2.on("error", (err) => {
        if (!settled) {
          settled = true;
          rejectOpen(err);
        }
      });
      child2.unref();
      setTimeout(() => done(okPayload), 180);
      return;
    }
    const child = spawn3(chosen.path, cliArgs, { detached: true, stdio: "ignore" });
    child.on("error", (err) => rejectOpen(err));
    child.unref();
    setTimeout(() => resolveOpen(okPayload), 180);
  });
}
function openWorktreeTarget(worktreePath, target = "finder", ideId = "") {
  return new Promise((resolveOpen, rejectOpen) => {
    if (!worktreePath || !existsSync9(worktreePath)) {
      return rejectOpen(new Error("工作树目录不存在"));
    }
    const absPath = resolve9(worktreePath);
    if (target === "ide") {
      const ides = detectInstalledIdes();
      if (!ides.length) {
        return rejectOpen(new Error("未检测到已安装的 IDE"));
      }
      const chosen = ideId && ides.find((i) => i.id === ideId) || ides[0];
      if (process.platform === "darwin") {
        const openArgs = chosen.cliPath ? ["-n", "-a", chosen.path, "--args", "-n", absPath] : ["-a", chosen.path, absPath];
        const cleanEnv = {
          HOME: homedir6(),
          PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin:/opt/homebrew/bin",
          USER: process.env.USER || "",
          LOGNAME: process.env.LOGNAME || process.env.USER || "",
          TMPDIR: process.env.TMPDIR || "/tmp"
        };
        execFile5("/usr/bin/open", openArgs, { env: cleanEnv }, (err) => err ? rejectOpen(err) : resolveOpen(`已在 ${chosen.name} 中打开`));
      } else if (process.platform === "win32") {
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
        const cmdLine = `${quoteWinArg(chosen.path)} ${quoteWinArg(absPath)}`;
        const child = /\.(cmd|bat)$/i.test(chosen.path) ? spawn3("cmd.exe", ["/d", "/s", "/c", `"${cmdLine}"`], { detached: true, stdio: "ignore", windowsHide: true, windowsVerbatimArguments: true }) : spawn3(chosen.path, [absPath], { detached: true, stdio: "ignore", windowsHide: true });
        child.on("error", (err) => {
          if (!settled) {
            settled = true;
            rejectOpen(err);
          }
        });
        child.unref();
        setTimeout(() => done(`已在 ${chosen.name} 中打开`), 180);
      } else {
        const child = spawn3(chosen.path, [absPath], { detached: true, stdio: "ignore" });
        child.on("error", (err) => rejectOpen(err));
        child.unref();
        setTimeout(() => resolveOpen(`已在 ${chosen.name} 中打开`), 180);
      }
      return;
    }
    if (target === "terminal") {
      if (process.platform === "darwin") {
        const app2 = existsSync9("/Applications/Ghostty.app") ? "Ghostty" : "Terminal";
        execFile5("open", ["-a", app2, absPath], (err) => err ? rejectOpen(err) : resolveOpen(`已在 ${app2} 中打开`));
      } else if (process.platform === "win32") {
        let settled = false;
        const done = (msg) => {
          if (!settled) {
            settled = true;
            resolveOpen(msg);
          }
        };
        const termEnv = buildWinWorktreeTerminalEnv(process.env);
        const wtChild = spawn3("wt.exe", ["-d", absPath], { detached: true, stdio: "ignore", windowsHide: true, env: termEnv });
        wtChild.on("error", () => {
          try {
            const ps = spawn3("cmd.exe", ["/c", "start", '""', "/D", absPath, "powershell.exe"], {
              detached: true,
              stdio: "ignore",
              windowsHide: true,
              env: termEnv
            });
            ps.on("error", (err) => {
              if (!settled) {
                settled = true;
                rejectOpen(err);
              }
            });
            ps.unref();
            done("已在 PowerShell 中打开");
          } catch (err) {
            if (!settled) {
              settled = true;
              rejectOpen(err);
            }
          }
        });
        wtChild.unref();
        setTimeout(() => done("已在终端中打开"), 180);
      } else {
        const term = spawn3("x-terminal-emulator", ["--working-directory", absPath], { detached: true, stdio: "ignore" });
        term.on("error", () => rejectOpen(new Error("未找到可用的系统终端")));
        term.unref();
        setTimeout(() => resolveOpen("已在终端中打开"), 180);
      }
      return;
    }
    if (process.platform === "darwin") {
      execFile5("open", [absPath], (err) => err ? rejectOpen(err) : resolveOpen("已在访达中打开"));
    } else if (process.platform === "win32") {
      spawn3("explorer.exe", [absPath], { detached: true, stdio: "ignore", windowsHide: true }).unref();
      resolveOpen("已在资源管理器中打开");
    } else {
      spawn3("xdg-open", [absPath], { detached: true, stdio: "ignore" }).unref();
      resolveOpen("已在文件管理器中打开");
    }
  });
}
var ideEditorSettingsCache = null;
var ideEditorSettingsCacheAt = 0;
function readIdeEditorSettings() {
  const now = Date.now();
  if (ideEditorSettingsCache && now - ideEditorSettingsCacheAt < 15e3) {
    return ideEditorSettingsCache;
  }
  const res = { tabSize: 2, wordWrap: "on", fontSize: 12 };
  for (const p of getIdeUserSettingsPaths()) {
    try {
      if (!existsSync9(p)) continue;
      const raw = readFileSync8(p, "utf-8");
      const tabM = raw.match(/"editor\.tabSize"\s*:\s*(\d+)/);
      if (tabM) {
        const n = Number.parseInt(tabM[1], 10);
        if (n >= 1 && n <= 8) res.tabSize = n;
      }
      const wrapM = raw.match(/"editor\.wordWrap"\s*:\s*"([^"]+)"/);
      if (wrapM) res.wordWrap = wrapM[1];
      const fsM = raw.match(/"editor\.fontSize"\s*:\s*(\d+)/);
      if (fsM) {
        const n = Number.parseInt(fsM[1], 10);
        if (n >= 10 && n <= 24) res.fontSize = n;
      }
      break;
    } catch {
    }
  }
  ideEditorSettingsCache = res;
  ideEditorSettingsCacheAt = now;
  return res;
}
var ideWorktreeSettingEnsured = false;
function getIdeUserSettingsPaths() {
  const home = homedir6();
  const appNames = ["Antigravity", "Code", "Code - Insiders", "Cursor"];
  if (process.platform === "darwin") {
    const base = join8(home, "Library", "Application Support");
    return appNames.map((n) => join8(base, n, "User", "settings.json"));
  }
  if (process.platform === "win32") {
    const appData = process.env.APPDATA || join8(home, "AppData", "Roaming");
    return appNames.map((n) => join8(appData, n, "User", "settings.json"));
  }
  const xdg = process.env.XDG_CONFIG_HOME || join8(home, ".config");
  return appNames.map((n) => join8(xdg, n, "User", "settings.json"));
}
function patchJsoncDisableDetectWorktrees(raw) {
  const eol = raw.includes("\r\n") ? "\r\n" : "\n";
  if (!raw.trim()) {
    return `{${eol}  "git.detectWorktrees": false${eol}}${eol}`;
  }
  let inString = false;
  let escaped = false;
  let inLineComment = false;
  let inBlockComment = false;
  let stripped = "";
  let lastCloseBrace = -1;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === "\n") {
        inLineComment = false;
        stripped += "\n";
      }
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      stripped += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (ch === "}") {
      lastCloseBrace = i;
    }
    stripped += ch;
  }
  if (/"git\.detectWorktrees"\s*:/.test(stripped)) return null;
  if (lastCloseBrace < 0) return null;
  inString = false;
  escaped = false;
  inLineComment = false;
  inBlockComment = false;
  let lastSigIdx = -1;
  let lastSigChar = "";
  for (let i = 0; i < lastCloseBrace; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];
    if (inLineComment) {
      if (ch === "\n") inLineComment = false;
      continue;
    }
    if (inBlockComment) {
      if (ch === "*" && next === "/") {
        inBlockComment = false;
        i += 1;
      }
      continue;
    }
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') inString = false;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === '"') {
      inString = true;
      lastSigIdx = i;
      lastSigChar = ch;
      continue;
    }
    if (ch === "/" && next === "/") {
      inLineComment = true;
      i += 1;
      continue;
    }
    if (ch === "/" && next === "*") {
      inBlockComment = true;
      i += 1;
      continue;
    }
    if (!/\s/.test(ch)) {
      lastSigIdx = i;
      lastSigChar = ch;
    }
  }
  if (lastSigChar === "{") {
    const before = raw.slice(0, lastCloseBrace).replace(/[ \t]*$/, "");
    const prefix2 = before.endsWith("\n") ? before : `${before}${eol}`;
    return `${prefix2}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
  }
  let head = raw.slice(0, lastCloseBrace);
  if (lastSigIdx >= 0 && lastSigChar !== ",") {
    head = `${head.slice(0, lastSigIdx + 1)},${head.slice(lastSigIdx + 1)}`;
  }
  const headTrimRight = head.replace(/[ \t]*$/, "");
  const prefix = headTrimRight.endsWith("\n") ? headTrimRight : `${headTrimRight}${eol}`;
  return `${prefix}  "git.detectWorktrees": false${eol}${raw.slice(lastCloseBrace)}`;
}
function ensureIdeWorktreeDetectionDisabled() {
  if (ideWorktreeSettingEnsured) return;
  ideWorktreeSettingEnsured = true;
  for (const settingsPath of getIdeUserSettingsPaths()) {
    try {
      const userDir = dirname6(settingsPath);
      if (!existsSync9(userDir)) continue;
      const raw = existsSync9(settingsPath) ? readFileSync8(settingsPath, "utf-8") : "";
      const next = patchJsoncDisableDetectWorktrees(raw);
      if (next !== null && next !== raw) {
        writeFileSync3(settingsPath, next, "utf-8");
      }
    } catch {
    }
  }
}

// src/server/routes/repo.ts
function registerRepoRoutes(app2) {
  app2.api("/api/state", async (data) => {
    try {
      const fast = data.fast === "1" || data.fast === "true";
      const refreshBugs = data.refreshBugs === "1" || data.refreshBugs === "true";
      return await getRepoState(data.workspace, data.etag || "", {
        ...fast ? { reuseOtherCache: true } : {},
        ...refreshBugs ? { refreshBugs: true } : {}
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/diff", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const staged = data.staged === "1" || data.staged === "true";
      const untracked = data.untracked === "1" || data.untracked === "true";
      if (!file) return { ok: false, error: "未指定文件" };
      if (untracked) {
        const fullPath = fsPath(join9(repoRoot, file));
        if (!existsSync10(fullPath)) return { ok: false, error: "文件不存在" };
        const st = statSync5(fullPath);
        if (st.isDirectory()) {
          return { ok: true, diff: `@@ 新建未跟踪目录: ${file} @@` };
        }
        if (st.size > 200 * 1024) {
          const fd = openSync(fullPath, "r");
          try {
            const cap = Math.min(st.size, 512 * 1024);
            const buf = Buffer.alloc(cap);
            const bytesRead = readSync(fd, buf, 0, cap, 0);
            const sliceBuf = buf.subarray(0, bytesRead);
            if (sliceBuf.subarray(0, Math.min(bytesRead, 4096)).includes(0)) {
              return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，二进制文件不展示内容） @@` };
            }
            const text2 = sliceBuf.toString("utf-8").replace(/\r\n/g, "\n");
            return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，体积较大仅展示前 200 行） @@
` + text2.split("\n").slice(0, 200).map((l) => "+" + l).join("\n") };
          } finally {
            closeSync(fd);
          }
        }
        const rawBuf = readFileSync9(fullPath);
        if (rawBuf.subarray(0, Math.min(rawBuf.length, 4096)).includes(0)) {
          return { ok: true, diff: `@@ 新文件（${Math.round(st.size / 1024)} KB，二进制文件不展示内容） @@` };
        }
        const text = rawBuf.toString("utf-8");
        const lines = text.split(/\r?\n/).slice(0, 300).map((l) => "+" + l).join("\n");
        return { ok: true, diff: `@@ 新建未跟踪文件: ${file} @@
${lines}` };
      }
      const args = staged ? ["diff", "--cached", "--", file] : ["diff", "--", file];
      const { stdout } = await runGit(repoRoot, args);
      const diff = stdout.length > 15e4 ? stdout.slice(0, 15e4) + "\n... (diff 过长已截断)" : stdout;
      return { ok: true, diff: diff || "（无文本差异，可能为二进制文件或仅权限变更）" };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/file-change-line", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const staged = data.staged === "1" || data.staged === "true";
      const untracked = data.untracked === "1" || data.untracked === "true";
      const conflict = data.conflict === "1" || data.conflict === "true";
      if (!file) return { ok: false, line: 1 };
      if (untracked) return { ok: true, line: 1 };
      if (conflict) {
        const wt = readWorktreeFileSafe(repoRoot, file);
        return { ok: true, line: findFirstConflictMarkerLine(wt.text) };
      }
      const args = staged ? ["diff", "--cached", "-U0", "--", file] : ["diff", "-U0", "--", file];
      const { stdout } = await runGit(repoRoot, args);
      return { ok: true, line: parseFirstChangedLineFromDiff(stdout) };
    } catch {
      return { ok: true, line: 1 };
    }
  }, "GET");
  app2.api("/api/clipboard", async (data) => {
    const text = String(data?.text ?? "");
    if (!text) return { ok: false, error: "复制内容为空" };
    try {
      await copyTextToOsClipboard(text);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || "写入系统剪贴板失败" };
    }
  }, "POST");
  app2.api("/api/ides", async () => {
    return { ok: true, ides: detectInstalledIdes() };
  }, "GET");
  app2.api("/api/open-file-ide", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const line = Number(data.line) || 0;
      const ideId = String(data.ideId || "").trim();
      const res = await openFileInIde(repoRoot, file, line, ideId);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, noIde: err?.code === "NO_IDE", error: err.message };
    }
  }, "POST");
  app2.api("/api/open-url", async (data) => {
    const url = String(data?.url || "").trim();
    if (!/^https?:\/\//i.test(url)) return { ok: false, error: "无效的链接地址" };
    openUrlInBrowser(url);
    return { ok: true };
  }, "POST");
}

// src/server/routes/compare.ts
import { existsSync as existsSync11, readFileSync as readFileSync10, writeFileSync as writeFileSync4 } from "node:fs";
import { basename as basename6, resolve as resolve10, sep as sep4, toNamespacedPath as toNamespacedPath3 } from "node:path";
function registerCompareRoutes(app2) {
  app2.api("/api/file-compare", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const staged = data.staged === "1" || data.staged === "true";
      const untracked = data.untracked === "1" || data.untracked === "true";
      const conflict = data.conflict === "1" || data.conflict === "true";
      const conflictView = data.conflictView === "ours-theirs" ? "ours-theirs" : "ours-working";
      const ignoreWs = data.ignoreWs === "1" || data.ignoreWs === "true";
      const customLeftRef = String(data.leftRef || "").trim();
      const customRightRef = String(data.rightRef || "").trim();
      const customLeftFile = String(data.leftFile || "").trim();
      const customRightFile = String(data.rightFile || "").trim();
      if (!file) return { ok: false, error: "未指定文件" };
      const gitFile = file.replace(/\\/g, "/");
      const leftGitFile = (customLeftFile || file).replace(/\\/g, "/");
      const rightGitFile = (customRightFile || file).replace(/\\/g, "/");
      const maxBytes = 256 * 1024;
      const diffWsFlag = ignoreWs ? ["-w"] : [];
      const currentUserPromise = getGitCurrentUser(repoRoot).catch(() => ({ name: "", email: "" }));
      let leftTitle = "原始文件 (HEAD)";
      let rightTitle = "修改后 (工作区)";
      let leftText = "";
      let rightText = "";
      let leftRef = "INDEX";
      let rightRef = "WORKTREE";
      let diff = "";
      let isBinary = false;
      let truncated = false;
      let firstLine = 1;
      if (customLeftRef || customRightRef) {
        const lRef = customLeftRef || "HEAD";
        const rRef = customRightRef || "WORKTREE";
        if (!["WORKTREE", "INDEX", "EMPTY"].includes(lRef) && !isSafeGitRef(lRef)) {
          return { ok: false, error: `无效的左侧对比基线：${lRef}` };
        }
        if (!["WORKTREE", "INDEX", "EMPTY"].includes(rRef) && !isSafeGitRef(rRef)) {
          return { ok: false, error: `无效的右侧对比基线：${rRef}` };
        }
        leftRef = lRef;
        rightRef = rRef;
        const buildCustomDiffPromise = () => {
          if (lRef === "EMPTY" || rRef === "EMPTY") return Promise.resolve({ stdout: "" });
          if (lRef === "INDEX" && rRef === "WORKTREE") {
            return runGit(repoRoot, ["diff", ...diffWsFlag, "--", file]).catch(() => ({ stdout: "" }));
          }
          if (lRef === "HEAD" && rRef === "INDEX") {
            return runGit(repoRoot, ["diff", "--cached", ...diffWsFlag, "--", file]).catch(() => ({ stdout: "" }));
          }
          if (rRef === "WORKTREE" && lRef !== "WORKTREE") {
            return runGit(repoRoot, ["diff", ...diffWsFlag, lRef, "--", file]).catch(() => ({ stdout: "" }));
          }
          if (lRef !== "WORKTREE" && lRef !== "INDEX" && rRef !== "WORKTREE" && rRef !== "INDEX") {
            const specL = `${lRef}:${leftGitFile}`;
            const specR = `${rRef}:${rightGitFile}`;
            return runGit(repoRoot, ["diff", ...diffWsFlag, specL, specR]).catch(
              () => runGit(repoRoot, ["diff", ...diffWsFlag, lRef, rRef, "--", rightGitFile]).catch(() => ({ stdout: "" }))
            );
          }
          return Promise.resolve({ stdout: "" });
        };
        const [leftSide, rightSide, diffRes] = await Promise.all([
          readCompareSide(repoRoot, lRef, leftGitFile, customLeftFile || file, maxBytes),
          readCompareSide(repoRoot, rRef, rightGitFile, customRightFile || file, maxBytes),
          buildCustomDiffPromise()
        ]);
        leftTitle = leftSide.label;
        rightTitle = rightSide.label;
        leftText = leftSide.text || "";
        rightText = rightSide.text || "";
        isBinary = Boolean(leftSide.isBinary || rightSide.isBinary);
        truncated = Boolean(leftSide.truncated || rightSide.truncated);
        diff = diffRes.stdout || "";
        if (!diff && !isBinary && (lRef === "EMPTY" || rRef === "EMPTY")) {
          const prefix = lRef === "EMPTY" ? "+" : "-";
          const src = lRef === "EMPTY" ? rightText : leftText;
          diff = `@@ ${leftTitle} -> ${rightTitle} @@
` + src.split(/\r?\n/).slice(0, 400).map((l) => prefix + l).join("\n");
        }
        firstLine = parseFirstChangedLineFromDiff(diff);
      } else if (conflict) {
        leftRef = "HEAD";
        rightRef = conflictView === "ours-theirs" ? "THEIRS" : "WORKTREE";
        const [ours, diffRes, theirs] = await Promise.all([
          readGitBlobSafe(repoRoot, `:2:${gitFile}`),
          runGit(repoRoot, ["diff", ...diffWsFlag, "--", file]),
          conflictView === "ours-theirs" ? readGitBlobSafe(repoRoot, `:3:${gitFile}`) : Promise.resolve(null)
        ]);
        const headFallback = ours.ok ? ours : await readGitBlobSafe(repoRoot, `HEAD:${gitFile}`);
        leftTitle = "当前分支 (HEAD / Ours)";
        leftText = headFallback.text || "";
        if (conflictView === "ours-theirs") {
          rightTitle = "传入分支 (Theirs)";
          rightText = theirs?.text || "";
        } else {
          const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
          isBinary = wt.isBinary;
          truncated = wt.truncated;
          rightTitle = "工作区文件 (含冲突标记)";
          rightText = wt.text || "";
          firstLine = findFirstConflictMarkerLine(rightText);
        }
        diff = diffRes.stdout;
        if (conflictView === "ours-theirs") firstLine = parseFirstChangedLineFromDiff(diff);
      } else if (untracked) {
        leftRef = "EMPTY";
        rightRef = "WORKTREE";
        const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
        isBinary = wt.isBinary;
        truncated = wt.truncated;
        leftTitle = "原始文件 (无 / 新建文件)";
        rightTitle = "新建文件 (工作区)";
        leftText = "";
        rightText = wt.text || "";
        const lines = rightText.split(/\r?\n/).slice(0, 400).map((l) => "+" + l).join("\n");
        diff = `@@ 新建未跟踪文件: ${file} @@
${lines}`;
        firstLine = 1;
      } else if (staged) {
        leftRef = "HEAD";
        rightRef = "INDEX";
        const [headBlob, indexBlob, diffRes] = await Promise.all([
          readGitBlobSafe(repoRoot, `HEAD:${gitFile}`),
          readGitBlobSafe(repoRoot, `:0:${gitFile}`),
          runGit(repoRoot, ["diff", "--cached", ...diffWsFlag, "--", file])
        ]);
        leftTitle = headBlob.ok ? "原始文件 (HEAD)" : "原始文件 (新建)";
        rightTitle = indexBlob.ok ? "已暂存 (Staged)" : "已删除";
        leftText = headBlob.text || "";
        rightText = indexBlob.text || "";
        diff = diffRes.stdout;
        firstLine = parseFirstChangedLineFromDiff(diff);
      } else {
        leftRef = "INDEX";
        rightRef = "WORKTREE";
        const [indexBlob, diffRes] = await Promise.all([
          readGitBlobSafe(repoRoot, `:0:${gitFile}`),
          runGit(repoRoot, ["diff", ...diffWsFlag, "--", file])
        ]);
        const headBlob = indexBlob.ok ? indexBlob : await readGitBlobSafe(repoRoot, `HEAD:${gitFile}`);
        if (!indexBlob.ok) leftRef = "HEAD";
        const wt = readWorktreeFileSafe(repoRoot, file, maxBytes);
        isBinary = wt.isBinary;
        truncated = wt.truncated;
        leftTitle = indexBlob.ok ? "对比基线 (暂存区 / HEAD)" : "原始文件 (HEAD)";
        rightTitle = wt.exists ? "修改后 (工作区)" : "已删除 (工作区)";
        leftText = headBlob.text || "";
        rightText = wt.text || "";
        diff = diffRes.stdout;
        firstLine = parseFirstChangedLineFromDiff(diff);
      }
      if (!isBinary && (leftText.includes("\0") || rightText.includes("\0"))) {
        isBinary = true;
      }
      const clipSide = (s) => {
        if (!s) return "";
        if (s.length <= maxBytes) return s;
        truncated = true;
        return s.slice(0, maxBytes);
      };
      leftText = isBinary ? "" : clipSide(leftText);
      rightText = isBinary ? "" : clipSide(rightText);
      const currentUser = await currentUserPromise;
      const canRevertHunk = Boolean(!isBinary && !truncated && !conflict && !untracked && rightRef === "WORKTREE" && leftRef !== "WORKTREE" && leftRef !== "EMPTY");
      return {
        ok: true,
        file,
        conflict,
        conflictView,
        ignoreWs,
        leftRef,
        rightRef,
        leftTitle,
        rightTitle,
        leftText,
        rightText,
        diff: diff.length > 15e4 ? diff.slice(0, 15e4) + "\n... (diff 过长已截断)" : diff,
        firstLine,
        isBinary,
        truncated,
        canRevertHunk,
        currentUser,
        editorSettings: readIdeEditorSettings()
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/file-blame", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const ref = String(data.ref || "WORKTREE").trim();
      if (!file) return { ok: false, error: "未指定文件" };
      const gitFile = file.replace(/\\/g, "/");
      const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: "", email: "" }));
      if (ref === "EMPTY") {
        return { ok: true, ref, commits: {}, lines: [] };
      }
      let args;
      if (ref === "WORKTREE") {
        args = ["blame", "--porcelain", "--", gitFile];
      } else if (ref === "INDEX") {
        args = ["blame", "--porcelain", "HEAD", "--", gitFile];
      } else {
        if (!isSafeGitRef(ref)) return { ok: false, error: `无效的 ref：${ref}` };
        args = ["blame", "--porcelain", ref, "--", gitFile];
      }
      try {
        const { stdout } = await runGit(repoRoot, args, 2e4);
        const parsed = parsePorcelainBlame(stdout, currentUser);
        return { ok: true, ref, commits: parsed.commits, lines: parsed.lines };
      } catch (err) {
        const msg = String(err?.message || "");
        if (/no such path|fatal: cannot stat|exists on disk, but not in|does not exist/i.test(msg)) {
          return { ok: true, ref, untracked: true, commits: {}, lines: [] };
        }
        throw err;
      }
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/blame-commit", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const hash = String(data.hash || "").trim();
      const file = String(data.file || "").trim();
      const targetLine = Number.parseInt(String(data.line || "0"), 10) || 0;
      if (!/^[0-9a-f]{4,40}$/i.test(hash)) return { ok: false, error: "无效的提交哈希" };
      const gitFile = file.replace(/\\/g, "/");
      const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: "", email: "" }));
      const [metaRes, numstatRes, fileDiffRes] = await Promise.all([
        runGit(repoRoot, ["show", "-s", "--format=%H%x00%an%x00%ae%x00%at%x00%P%x00%s%x00%b", hash]),
        runGit(repoRoot, ["show", "--numstat", "--format=", hash]).catch(() => ({ stdout: "" })),
        gitFile ? runGit(repoRoot, ["show", "-U1", "--format=", hash, "--", gitFile]).catch(() => ({ stdout: "" })) : Promise.resolve({ stdout: "" })
      ]);
      const parts = metaRes.stdout.split("\0");
      const fullHash = (parts[0] || hash).trim();
      const author = (parts[1] || "").trim();
      const authorMail = (parts[2] || "").trim();
      const authorTime = Number.parseInt(parts[3] || "0", 10) || 0;
      const parents = (parts[4] || "").trim().split(/\s+/).filter(Boolean);
      const subject = (parts[5] || "").trim();
      const body = (parts[6] || "").trim();
      const files = numstatRes.stdout.split(/\r?\n/).filter(Boolean).map((row) => {
        const cols = row.split("	");
        const additions = cols[0] === "-" ? 0 : Number.parseInt(cols[0], 10) || 0;
        const deletions = cols[1] === "-" ? 0 : Number.parseInt(cols[1], 10) || 0;
        const rawPath = cols.slice(2).join("	").trim();
        const resolvedPath = parseNumstatNewPath(rawPath);
        return { file: resolvedPath, rawPath, additions, deletions };
      }).filter((f) => f.file);
      let snippetDiff = fileDiffRes.stdout || "";
      let fileInCommit = gitFile;
      if (!snippetDiff && gitFile && files.length) {
        const base = basename6(gitFile);
        const matched = files.find((f) => f.file === gitFile || f.rawPath.includes(gitFile) || basename6(f.file) === base);
        if (matched) {
          fileInCommit = matched.file;
          const retry = await runGit(repoRoot, ["show", "-U1", "--format=", hash, "--", matched.file]).catch(() => ({ stdout: "" }));
          snippetDiff = retry.stdout || "";
        }
      }
      const lineSnippet = snippetDiff ? extractLineSnippetFromDiff(snippetDiff, targetLine) : [];
      return {
        ok: true,
        hash: fullHash,
        shortHash: fullHash.slice(0, 7),
        author,
        authorMail,
        authorTime,
        isSelf: isSameGitUser(author, authorMail, currentUser),
        parentHash: parents[0] || "",
        subject,
        body,
        changedFilesCount: files.length,
        files: files.slice(0, 60),
        fileInCommit,
        lineSnippet
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/file-history", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const limit = Math.min(100, Math.max(5, Number.parseInt(String(data.limit || "40"), 10) || 40));
      const skip = Math.max(0, Number.parseInt(String(data.skip || "0"), 10) || 0);
      const query = String(data.query || "").trim().toLowerCase();
      if (!file) return { ok: false, error: "未指定文件" };
      const gitFile = file.replace(/\\/g, "/");
      const currentUser = await getGitCurrentUser(repoRoot).catch(() => ({ name: "", email: "" }));
      const fetchCount = query ? 200 : limit + 1;
      const args = [
        "log",
        "--follow",
        "--numstat",
        "--format=%x1e%H%x1f%h%x1f%P%x1f%an%x1f%ae%x1f%at%x1f%s",
        `-n`,
        String(fetchCount)
      ];
      if (!query && skip > 0) args.push(`--skip=${skip}`);
      args.push("--", gitFile);
      const { stdout } = await runGit(repoRoot, args, 2e4).catch(() => ({ stdout: "" }));
      const records = stdout.split("").filter((s) => s.trim());
      const parsed = [];
      for (const rec of records) {
        const recLines = rec.split(/\r?\n/);
        const header = recLines[0] || "";
        const cols = header.split("");
        if (cols.length < 7) continue;
        const hash = cols[0].trim();
        if (!/^[0-9a-f]{7,40}$/i.test(hash)) continue;
        const shortHash = cols[1].trim() || hash.slice(0, 7);
        const parents = (cols[2] || "").trim().split(/\s+/).filter(Boolean);
        const author = (cols[3] || "").trim();
        const authorMail = (cols[4] || "").trim();
        const authorTime = Number.parseInt(cols[5] || "0", 10) || 0;
        const subject = cols.slice(6).join("").trim();
        let additions = 0;
        let deletions = 0;
        let fileAtCommit = gitFile;
        for (let i = 1; i < recLines.length; i += 1) {
          const nl = recLines[i].trim();
          if (!nl) continue;
          const nc = nl.split("	");
          if (nc.length >= 3) {
            additions += nc[0] === "-" ? 0 : Number.parseInt(nc[0], 10) || 0;
            deletions += nc[1] === "-" ? 0 : Number.parseInt(nc[1], 10) || 0;
            fileAtCommit = parseNumstatNewPath(nc.slice(2).join("	"));
            break;
          }
        }
        const item = {
          hash,
          shortHash,
          parentHash: parents[0] || "",
          author,
          authorMail,
          authorTime,
          isSelf: isSameGitUser(author, authorMail, currentUser),
          subject,
          additions,
          deletions,
          fileAtCommit
        };
        if (query) {
          const hay = `${item.subject}
${item.author}
${item.shortHash}
${item.hash}`.toLowerCase();
          if (!hay.includes(query)) continue;
        }
        parsed.push(item);
      }
      const hasMore = !query && parsed.length > limit;
      const items = query ? parsed.slice(0, 100) : parsed.slice(0, limit);
      return { ok: true, items, hasMore };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/file-refs", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const gitFile = file.replace(/\\/g, "/");
      const [refsRes, commitsRes, headRes] = await Promise.all([
        runGit(repoRoot, ["for-each-ref", "--sort=-committerdate", "--format=%(refname:short)%09%(refname)", "refs/heads", "refs/remotes"]).catch(() => ({ stdout: "" })),
        gitFile ? runGit(repoRoot, ["log", "--follow", "-n", "15", "--format=%H%x09%h%x09%at%x09%s", "--", gitFile]).catch(() => ({ stdout: "" })) : Promise.resolve({ stdout: "" }),
        runGit(repoRoot, ["rev-parse", "--abbrev-ref", "HEAD"]).catch(() => ({ stdout: "" }))
      ]);
      const currentBranch = headRes.stdout.trim();
      const localBranches = [];
      const remoteBranches = [];
      for (const line of refsRes.stdout.split(/\r?\n/)) {
        if (!line.trim()) continue;
        const [shortName, fullName] = line.split("	");
        if (!shortName || !fullName || shortName.endsWith("/HEAD")) continue;
        if (fullName.startsWith("refs/heads/")) {
          if (localBranches.length < 30) localBranches.push(shortName);
        } else if (fullName.startsWith("refs/remotes/")) {
          if (remoteBranches.length < 25) remoteBranches.push(shortName);
        }
      }
      const recentCommits = commitsRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
        const cols = line.split("	");
        return {
          hash: cols[0] || "",
          shortHash: cols[1] || "",
          authorTime: Number.parseInt(cols[2] || "0", 10) || 0,
          subject: cols.slice(3).join("	").trim()
        };
      }).filter((c) => c.hash);
      return { ok: true, currentBranch, localBranches, remoteBranches, recentCommits };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/revert-hunk", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const file = String(data.file || "").trim();
      const hunk = data.hunk;
      if (!file || !hunk || typeof hunk !== "object") {
        return { ok: false, error: "参数不完整" };
      }
      const abs = resolve10(repoRoot, file);
      const rootPrefix = resolve10(repoRoot);
      if (abs !== rootPrefix && !abs.startsWith(rootPrefix + sep4)) {
        return { ok: false, error: "非法文件路径" };
      }
      const safeAbs = process.platform === "win32" ? toNamespacedPath3(abs) : abs;
      if (!existsSync11(safeAbs)) {
        return { ok: false, error: "工作区文件不存在，无法按块撤销" };
      }
      const rawBuf = readFileSync10(safeAbs);
      if (rawBuf.subarray(0, Math.min(rawBuf.length, 4096)).includes(0)) {
        return { ok: false, error: "二进制文件不支持按块撤销" };
      }
      const rawText = rawBuf.toString("utf-8");
      const eol = rawText.includes("\r\n") ? "\r\n" : "\n";
      const hasTrailingNewline = rawText.endsWith("\n");
      const lines = rawText.split(/\r?\n/);
      if (hasTrailingNewline && lines.length && lines[lines.length - 1] === "") {
        lines.pop();
      }
      const startLine = Number.parseInt(String(hunk.rightStartLine ?? 1), 10);
      const deleteCount = Math.max(0, Number.parseInt(String(hunk.rightDeleteCount ?? 0), 10));
      const expectedRight = Array.isArray(hunk.expectedRightLines) ? hunk.expectedRightLines.map(String) : null;
      const leftLines = Array.isArray(hunk.leftLines) ? hunk.leftLines.map(String) : [];
      const startIdx = Math.max(0, Math.min(lines.length, startLine - 1));
      if (expectedRight) {
        if (expectedRight.length !== deleteCount) {
          return { ok: false, error: "改动块校验参数不一致，请刷新后重试" };
        }
        for (let i = 0; i < deleteCount; i += 1) {
          if (lines[startIdx + i] !== expectedRight[i]) {
            return { ok: false, error: "文件内容已在外部发生变化，请刷新对比后重试" };
          }
        }
      }
      lines.splice(startIdx, deleteCount, ...leftLines);
      const nextText = lines.length ? lines.join(eol) + (hasTrailingNewline ? eol : "") : "";
      writeFileSync4(safeAbs, nextText, "utf-8");
      return { ok: true, message: "已撤销该改动块" };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/compare/open-host", async (data) => {
    try {
      if (isOrcaHost()) return { ok: false, fallback: true };
      const compareUrl = String(data?.compareUrl || "").trim();
      const compareParams = data?.params && typeof data.params === "object" ? data.params : null;
      if (!compareUrl) return { ok: false, fallback: true };
      const portFile = resolveAntigravityPortFile();
      if (!existsSync11(portFile)) return { ok: false, fallback: true };
      const cdpPort = readFileSync10(portFile, "utf8").trim().split(/\r?\n/)[0].trim();
      if (!cdpPort) return { ok: false, fallback: true };
      const evalScript = buildHostCompareScript(compareUrl, compareParams);
      const res = await fetch(`http://127.0.0.1:${cdpPort}/json`, { signal: AbortSignal.timeout(1500) });
      const targets = await res.json();
      const allPages = Array.isArray(targets) ? targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl && !String(t.url || "").startsWith("devtools://")) : [];
      const pages = [
        ...allPages.filter((t) => /^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(t.url || "")),
        ...allPages.filter((t) => !/^https?:\/\/(127\.0\.0\.1|localhost)\b/i.test(t.url || ""))
      ];
      if (!pages.length) return { ok: false, fallback: true };
      if (pages.length === 1 && get_cachedCompareCdpWsUrl() && pages[0].webSocketDebuggerUrl === get_cachedCompareCdpWsUrl()) {
        const ws = await connectCdpWs(get_cachedCompareCdpWsUrl(), 1800).catch(() => null);
        if (ws) {
          try {
            await ws.call("Runtime.evaluate", { expression: evalScript, returnByValue: true });
            ws.close();
            return { ok: true };
          } catch {
            ws.close();
            set_cachedCompareCdpWsUrl("");
          }
        }
      }
      const probes = await Promise.all(pages.map(async (page) => {
        let ws = null;
        try {
          ws = await connectCdpWs(page.webSocketDebuggerUrl, 1500);
          const probe = await ws.call("Runtime.evaluate", {
            expression: `(() => ({ has: !!Array.from(document.querySelectorAll('iframe')).find((f) => f.src && (f.src.includes('git-panel') || f.src.includes('git-branches'))), focused: document.hasFocus() }))()`,
            returnByValue: true
          });
          const val = probe?.result?.value || {};
          return { page, ws, has: Boolean(val.has), focused: Boolean(val.focused) };
        } catch {
          try {
            ws?.close();
          } catch {
          }
          return { page, ws: null, has: false, focused: false };
        }
      }));
      const picked = probes.find((p) => p.ws && p.has && p.focused) || probes.find((p) => p.ws && p.has) || probes.find((p) => p.ws);
      let ok = false;
      if (picked?.ws) {
        try {
          await picked.ws.call("Runtime.evaluate", { expression: evalScript, returnByValue: true });
          set_cachedCompareCdpWsUrl(picked.page.webSocketDebuggerUrl);
          ok = true;
        } catch {
          set_cachedCompareCdpWsUrl("");
        }
      }
      for (const p of probes) {
        try {
          p.ws?.close();
        } catch {
        }
      }
      return ok ? { ok: true } : { ok: false, fallback: true };
    } catch {
      return { ok: false, fallback: true };
    }
  }, "POST");
}

// src/server/routes/branch.ts
function registerBranchRoutes(app2) {
  app2.api("/api/create", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const name = String(data.name || "").trim();
    const base = String(data.base || "").trim();
    const checkout = data.checkout !== false;
    if (!name) return { ok: false, error: "请输入分支名称" };
    try {
      await runGit(repoRoot, ["check-ref-format", "--branch", name]);
    } catch {
      return { ok: false, error: `分支名不合法：${name}` };
    }
    let fetchedRemote = false;
    if (base) {
      const isRemoteBase = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${base}`]).then(() => true).catch(() => false);
      if (isRemoteBase) {
        try {
          await fetchRemoteBranch(repoRoot, base);
          fetchedRemote = true;
        } catch (fetchErr) {
          return { ok: false, error: `拉取最新 ${base} 失败：${fetchErr.message}` };
        }
      }
    }
    const args = checkout ? ["checkout", "--no-track", "-b", name] : ["branch", "--no-track", name];
    if (base) args.push(base);
    try {
      await runGit(repoRoot, args);
      const state = await getRepoState(repoRoot);
      const prefix = fetchedRemote ? `已拉取最新 ${base} 并` : "已";
      const message = checkout ? `${prefix}新建并切换到 ${name}` : `${prefix}新建分支 ${name}`;
      return { ok: true, message, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/checkout", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const branch = String(data.branch || "").trim();
    const isRemote = Boolean(data.isRemote);
    if (!branch) return { ok: false, error: "未指定目标分支" };
    try {
      if (isRemote) {
        const slashIdx = branch.indexOf("/");
        const localName = slashIdx > -1 ? branch.slice(slashIdx + 1) : branch;
        const exists = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${localName}`]).then(() => true).catch(() => false);
        if (exists) {
          await runGit(repoRoot, ["-c", "checkout.workers=0", "checkout", localName]);
        } else {
          await runGit(repoRoot, ["-c", "checkout.workers=0", "checkout", "-b", localName, "--track", branch]);
        }
        const state2 = await getRepoState(repoRoot, "", { reuseOtherCache: true });
        return { ok: true, message: `已切换到 ${localName}`, state: state2 };
      }
      await runGit(repoRoot, ["-c", "checkout.workers=0", "checkout", branch]);
      const state = await getRepoState(repoRoot, "", { reuseOtherCache: true });
      return { ok: true, message: `已切换到 ${branch}`, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/delete", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const branch = String(data.branch || "").trim();
    const force = Boolean(data.force);
    const deleteRemote = Boolean(data.deleteRemote);
    if (!branch) return { ok: false, error: "未指定要删除的分支" };
    if (deleteRemote && PROTECTED_REMOTE_BRANCHES.has(branch)) {
      return { ok: false, error: `受保护分支 ${branch} 不允许删除远端分支` };
    }
    try {
      await runGit(repoRoot, ["branch", force ? "-D" : "-d", branch]);
      let message = `已删除本地分支 ${branch}`;
      if (deleteRemote) {
        try {
          await runGit(repoRoot, ["push", "origin", "--delete", branch], 3e4);
          message = `已删除本地及远端分支 ${branch}`;
        } catch (remoteErr) {
          if (/remote ref does not exist/i.test(remoteErr.message || "")) {
            message = `已删除本地分支 ${branch}（远端无同名分支）`;
          } else {
            const state2 = await getRepoState(repoRoot).catch(() => null);
            return {
              ok: false,
              error: `本地分支 ${branch} 已删除，但删除远端分支失败：${remoteErr.message}`,
              state: state2
            };
          }
        }
      }
      const state = await getRepoState(repoRoot);
      return { ok: true, message, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/delete-remote", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const rawBranch = String(data.branch || "").trim();
    if (!rawBranch) return { ok: false, error: "未指定要删除的远程分支" };
    const slashIdx = rawBranch.indexOf("/");
    const remote = slashIdx > 0 ? rawBranch.slice(0, slashIdx) : "origin";
    const shortBranch = slashIdx > 0 ? rawBranch.slice(slashIdx + 1) : rawBranch;
    if (!shortBranch || PROTECTED_REMOTE_BRANCHES.has(shortBranch)) {
      return { ok: false, error: `受保护分支 ${shortBranch || rawBranch} 不允许删除` };
    }
    try {
      await runGit(repoRoot, ["push", remote, "--delete", shortBranch], 3e4);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: `已删除远程分支 ${remote}/${shortBranch}`, state };
    } catch (err) {
      if (/remote ref does not exist/i.test(err.message || "")) {
        await runGit(repoRoot, ["fetch", remote, "--prune"], 3e4).catch(() => {
        });
        const state = await getRepoState(repoRoot);
        return { ok: true, message: `远程分支 ${remote}/${shortBranch} 已不存在，已清理本地引用`, state };
      }
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/fetch", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const branch = String(data.branch || "").trim();
    const localBranch = String(data.localBranch || "").trim();
    try {
      if (branch) {
        const ok = await fetchRemoteBranch(repoRoot, branch);
        if (!ok) return { ok: false, error: `无效的远程分支名: ${branch}` };
        let message = `已拉取 ${branch}`;
        if (localBranch) {
          const ff = await fastForwardLocalBranch(repoRoot, branch, localBranch);
          if (ff) {
            message = `已更新本地 ${localBranch}`;
          } else {
            const curRes = await runGit(repoRoot, ["branch", "--show-current"]).catch(() => ({ stdout: "" }));
            if (localBranch !== curRes.stdout.trim()) {
              message = `已拉取 ${branch}（本地 ${localBranch} 有未推送提交，未快进）`;
            }
          }
        }
        const state2 = await getRepoState(repoRoot);
        return { ok: true, message, state: state2 };
      }
      await runGit(repoRoot, ["fetch", "--prune"], 6e4);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: "已 Fetch 远端更新", state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/pull", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    try {
      const curState = await getRepoState(repoRoot);
      if (curState.detached) {
        const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
        if (conflictMeta?.targetEnv) {
          const targetEnv = conflictMeta.targetEnv;
          const syncRes = await syncConflictWorktreeWithRemote(repoRoot, targetEnv);
          const state2 = await getRepoState(repoRoot);
          if (syncRes.dirty) {
            return { ok: false, error: "当前解冲突工作树存在未提交改动，请先完成合并提交或暂存后再同步远端", state: state2 };
          }
          if (syncRes.alreadyMerged) {
            return { ok: true, message: `提交已在 origin/${targetEnv} 中，可直接推送并销毁`, state: state2 };
          }
          return {
            ok: true,
            message: syncRes.mergedRemote ? `已同步 origin/${targetEnv} 最新提交` : `已是 origin/${targetEnv} 最新基线`,
            state: state2
          };
        }
      }
      const { stdout } = await runGit(repoRoot, ["pull", "--ff-only"], 6e4);
      const state = await getRepoState(repoRoot);
      return { ok: true, message: stdout.trim().split(/\r?\n/)[0] || "拉取成功", state };
    } catch (err) {
      const state = await getRepoState(repoRoot).catch(() => null);
      return { ok: false, error: err.message, ...state ? { state } : {} };
    }
  }, "POST");
  app2.api("/api/push", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const targetBranch = String(data.branch || "").trim();
    try {
      const curState = await getRepoState(repoRoot);
      if (targetBranch) {
        if (PROTECTED_REMOTE_BRANCHES.has(targetBranch)) {
          return { ok: false, error: `受保护分支 ${targetBranch} 不允许直接推送` };
        }
        const branchInfo = (curState.localBranches || []).find((b) => b.name === targetBranch);
        if (!branchInfo) {
          return { ok: false, error: `未找到本地分支 ${targetBranch}` };
        }
        const needsPublish2 = !branchInfo.upstream || branchInfo.gone;
        let args2;
        if (needsPublish2) {
          args2 = ["push", "-u", "origin", targetBranch];
        } else {
          const up = branchInfo.upstream;
          const slashIdx = up.indexOf("/");
          const remote = slashIdx > 0 ? up.slice(0, slashIdx) : "origin";
          const remoteBranch = slashIdx > 0 ? up.slice(slashIdx + 1) : targetBranch;
          args2 = ["push", remote, `${targetBranch}:${remoteBranch}`];
        }
        await runGit(repoRoot, args2, 6e4);
        const state2 = await getRepoState(repoRoot);
        const message2 = needsPublish2 ? `已发布并推送 ${targetBranch}` : `已推送 ${targetBranch}`;
        return { ok: true, message: message2, state: state2 };
      }
      if (curState.detached) {
        const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
        if (conflictMeta?.targetEnv) {
          const targetEnv = conflictMeta.targetEnv;
          const isCleanForCleanup = !curState.isMerging && (curState.changes?.total || 0) === 0;
          try {
            const pushRes = await pushConflictWorktreeWithMrFallback(repoRoot, targetEnv);
            if (pushRes.usedMrFallback && !pushRes.mrMerged) {
              const state3 = await getRepoState(repoRoot);
              return {
                ok: true,
                usedMrFallback: true,
                mrCreated: Boolean(pushRes.mrCreated),
                mrMerged: false,
                mrUrl: pushRes.mrUrl || "",
                mrError: pushRes.mrError || "",
                tempBranch: pushRes.tempBranch,
                targetEnv,
                message: `${targetEnv} 为受保护分支，已推送至临时分支 ${pushRes.tempBranch}，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`,
                state: state3
              };
            }
            const cleaned = isCleanForCleanup ? await cleanupConflictWorktreeAfterMerge(repoRoot, {
              tempBranch: pushRes.tempBranch || "",
              deleteRemoteTemp: true,
              fetchPruneInBackground: Boolean(pushRes.needsBackgroundFetchPrune)
            }) : null;
            if (!cleaned && pushRes.needsBackgroundFetchPrune) {
              const t = setTimeout(() => {
                runGit(repoRoot, ["fetch", "origin", "--prune"], 3e4).catch(() => {
                });
              }, 1500);
              if (typeof t.unref === "function") t.unref();
            }
            const state2 = cleaned ? cleaned.state : await getRepoState(repoRoot, "", { reuseOtherCache: true });
            const cleanTip = cleaned ? " 并销毁工作树" : isCleanForCleanup ? "" : "（有未提交改动，已保留工作树）";
            const msg = pushRes.alreadyMerged ? `提交已在 origin/${targetEnv} 中${cleaned ? "，已销毁工作树" : ""}` : pushRes.usedMrFallback ? `已自动建 MR 合入 ${targetEnv}${cleanTip}` : `已合入 origin/${targetEnv}${cleanTip}`;
            return {
              ok: true,
              usedMrFallback: Boolean(pushRes.usedMrFallback),
              mrCreated: Boolean(pushRes.mrCreated),
              mrMerged: Boolean(pushRes.mrMerged),
              mrUrl: pushRes.mrUrl || "",
              tempBranch: pushRes.tempBranch || "",
              targetEnv,
              message: msg,
              ...cleaned ? {
                switchedTo: cleaned.switchedTo,
                mainRepoRoot: cleaned.mainRepoRoot,
                deletedConversationIds: cleaned.deletedConversationIds
              } : {},
              state: state2
            };
          } catch (pushErr) {
            const rawErr = String(pushErr?.message || "");
            if (/non-fast-forward|fetch first|rejected/i.test(rawErr)) {
              await runGit(repoRoot, ["fetch", "origin", targetEnv], 3e4).catch(() => {
              });
              const alreadyMerged = await runGit(repoRoot, ["merge-base", "--is-ancestor", "HEAD", `origin/${targetEnv}`]).then(() => true).catch(() => false);
              if (alreadyMerged && isCleanForCleanup) {
                const cleaned = await cleanupConflictWorktreeAfterMerge(repoRoot, { deleteRemoteTemp: true });
                if (cleaned) {
                  return {
                    ok: true,
                    targetEnv,
                    alreadyMerged: true,
                    message: `检测到当前提交已合入 origin/${targetEnv}，已自动销毁临时解冲突工作树及临时分支`,
                    switchedTo: cleaned.switchedTo,
                    mainRepoRoot: cleaned.mainRepoRoot,
                    deletedConversationIds: cleaned.deletedConversationIds,
                    state: cleaned.state
                  };
                }
              }
            }
            const state2 = await getRepoState(repoRoot).catch(() => null);
            return {
              ok: false,
              error: formatPushError(pushErr.message, targetEnv),
              isNewConflict: Boolean(pushErr?.isNewConflict),
              ...state2 ? { state: state2 } : {}
            };
          }
        }
        return { ok: false, error: "当前处于 detached HEAD，无法直接推送，请先新建或切换到分支" };
      }
      const { needsPublish, args } = resolvePushArgs(curState);
      await runGit(repoRoot, args, 6e4);
      const state = await getRepoState(repoRoot);
      const message = needsPublish ? `已发布分支并推送到远端 (origin/${curState.currentBranch})` : `已推送到远端 (${curState.currentBranch})`;
      return { ok: true, message, state };
    } catch (err) {
      return { ok: false, error: formatPushError(err.message, targetBranch) };
    }
  }, "POST");
  app2.api("/api/merge", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const action = data.action || "merge";
    const branch = String(data.branch || "").trim();
    const fetchFirst = Boolean(data.fetchFirst);
    const autoPush = data.autoPush !== void 0 ? Boolean(data.autoPush) : fetchFirst;
    try {
      if (action === "abort") {
        const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
        const targetEnv = String(conflictMeta?.targetEnv || "").trim();
        const lockKey = targetEnv ? wtPathKey(repoRoot) : "";
        if (lockKey) {
          if (activeConflictFinishes.has(lockKey)) {
            return { ok: false, error: `目标分支 ${targetEnv} 正在处理中，请稍候` };
          }
          activeConflictFinishes.add(lockKey);
        }
        try {
          await runGit(repoRoot, ["merge", "--abort"]).catch((abortErr) => {
            if (!targetEnv) throw abortErr;
          });
          if (targetEnv) {
            const abortMsg = `已中止 ${targetEnv} 解冲突，删除临时工作树及冲突分支`;
            const cleaned = await cleanupConflictWorktreeAfterMerge(repoRoot, {
              deleteRemoteTemp: false,
              beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || repoRoot, targetEnv, {
                phase: "aborted",
                detail: abortMsg
              }, true)
            });
            if (cleaned) {
              return {
                ok: true,
                abortedConflictWorktree: true,
                targetEnv,
                finishEventId: cleaned.finishEventId || "",
                returnConversationId: cleaned.returnConversationId || "",
                switchedTo: cleaned.switchedTo,
                mainRepoRoot: cleaned.mainRepoRoot,
                message: abortMsg,
                state: cleaned.state
              };
            }
          }
          const state2 = await getRepoState(repoRoot);
          return { ok: true, message: "已中止合并并恢复工作区", state: state2 };
        } finally {
          if (lockKey) activeConflictFinishes.delete(lockKey);
        }
      }
      if (!branch) return { ok: false, error: "未指定要合并的分支" };
      const curBefore = (await runGit(repoRoot, ["branch", "--show-current"]).catch(() => ({ stdout: "" }))).stdout.trim();
      let localNote = "";
      if (fetchFirst) {
        await fetchRemoteBranch(repoRoot, branch);
        const localBranch = String(data.localBranch || "").trim();
        if (localBranch && localBranch !== curBefore) {
          const ff = await fastForwardLocalBranch(repoRoot, branch, localBranch);
          localNote = ff ? `，已同步本地 ${localBranch}` : `（本地 ${localBranch} 有未推送提交，未同步）`;
        }
      }
      let mergeRes;
      try {
        mergeRes = await runGit(repoRoot, ["merge", "--no-edit", branch], 6e4);
      } catch (mergeErr) {
        const midState = await getRepoState(repoRoot).catch(() => null);
        if (midState?.isMerging) {
          return { ok: false, error: `合并 ${branch} 存在冲突，请解决后提交${localNote}`, state: midState };
        }
        return { ok: false, error: String(mergeErr?.message || `合并 ${branch} 失败`) + localNote, state: midState };
      }
      let state = await getRepoState(repoRoot);
      const noChange = /Already up-to-date|Already up to date/i.test(mergeRes.stdout || "");
      let isMergeCommit = false;
      if (!noChange && !state.isMerging) {
        isMergeCommit = await runGit(repoRoot, ["rev-parse", "--verify", "-q", "HEAD^2"]).then(() => true).catch(() => false);
      }
      const mergeDesc = isMergeCommit ? "合并" : "快进合并";
      const head = noChange ? "已是最新" : `已${mergeDesc} ${branch}`;
      if (autoPush && !state.isMerging && !state.detached) {
        const { needsPublish, args } = resolvePushArgs(state);
        if (needsPublish || state.ahead > 0) {
          try {
            await runGit(repoRoot, args, 6e4);
            state = await getRepoState(repoRoot);
            const pushedMsg = needsPublish ? "并发布" : "并推送";
            return { ok: true, message: `${head}${pushedMsg}${localNote}`, state };
          } catch (pushErr) {
            return { ok: false, error: `${head}，自动推送失败：${pushErr.message}${localNote}`, state };
          }
        }
      }
      return { ok: true, message: `${head}${localNote}`, state };
    } catch (err) {
      const state = await getRepoState(repoRoot).catch(() => null);
      return { ok: false, error: err.message, state };
    }
  }, "POST");
}

// src/server/routes/changes.ts
import { existsSync as existsSync13, readFileSync as readFileSync12 } from "node:fs";
import { basename as basename7, dirname as dirname8, isAbsolute as isAbsolute5, join as join11 } from "node:path";

// src/server/ai/index.ts
import { spawn as spawn4 } from "node:child_process";
import { existsSync as existsSync12, mkdirSync as mkdirSync3, readFileSync as readFileSync11, statSync as statSync6, writeFileSync as writeFileSync5 } from "node:fs";
import { dirname as dirname7, join as join10, resolve as resolve11 } from "node:path";
import { homedir as homedir7 } from "node:os";
var lastWorkingModel = "";
var AI_PREF_FILE = join10(homedir7(), ".gemini", "git-branches-ai.json");
function formatShortModelName(model) {
  return String(model || "").replace(/^[^/\s]+--/, "").replace(/\[1m\]$/, "").trim();
}
function normalizeAiCustomConfig(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const protocol = src.protocol === "openai" ? "openai" : "anthropic";
  const authField = src.authField === "ANTHROPIC_API_KEY" ? "ANTHROPIC_API_KEY" : "ANTHROPIC_AUTH_TOKEN";
  return {
    protocol,
    baseUrl: String(src.baseUrl || "").trim().replace(/\/+$/, ""),
    apiKey: String(src.apiKey || "").trim(),
    authField,
    models: String(src.models || "").trim(),
    selectedModel: String(src.selectedModel || "").trim()
  };
}
function readAiPrefState() {
  const def = {
    mode: "claude-code",
    selectedModel: "",
    custom: normalizeAiCustomConfig({})
  };
  try {
    if (existsSync12(AI_PREF_FILE)) {
      const data = JSON.parse(readFileSync11(AI_PREF_FILE, "utf-8"));
      return {
        mode: data?.mode === "custom" ? "custom" : "claude-code",
        selectedModel: String(data?.selectedModel || "").trim(),
        custom: normalizeAiCustomConfig(data?.custom)
      };
    }
  } catch {
  }
  return def;
}
function writeAiPrefState(next) {
  try {
    mkdirSync3(dirname7(AI_PREF_FILE), { recursive: true });
    writeFileSync5(AI_PREF_FILE, JSON.stringify(next, null, 2), { encoding: "utf-8", mode: 384 });
  } catch {
  }
}
var aiPrefState = readAiPrefState();
var selectedAiModel = aiPrefState.selectedModel;
function writeAiPrefModel(model) {
  const nextModel = String(model || "").trim();
  if (aiPrefState.mode === "custom") {
    aiPrefState.custom.selectedModel = nextModel;
  } else {
    aiPrefState.selectedModel = nextModel;
    selectedAiModel = nextModel;
  }
  writeAiPrefState(aiPrefState);
}
function maskApiKey(key) {
  const k = String(key || "").trim();
  if (!k) return "";
  if (k.length <= 8) return `${k.slice(0, 2)}***`;
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}
function parseCustomModelList(modelsStr) {
  return String(modelsStr || "").split(/[\r\n,，]+/).map((s) => s.trim()).filter(Boolean);
}
function loadCandidateModelItems(modeOverride = "") {
  const effectiveMode = modeOverride || aiPrefState.mode;
  const items = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (model, label = "") => {
    const id = String(model || "").trim();
    if (!id || seen.has(id)) return;
    seen.add(id);
    const shortName = formatShortModelName(id);
    items.push({
      id,
      shortName,
      label: label ? String(label).replace(/（Claude）$/, "").trim() : shortName
    });
  };
  if (effectiveMode === "custom") {
    for (const m of parseCustomModelList(aiPrefState.custom.models)) {
      push(m, m);
    }
    if (aiPrefState.custom.selectedModel && !seen.has(aiPrefState.custom.selectedModel)) {
      push(aiPrefState.custom.selectedModel, aiPrefState.custom.selectedModel);
    }
    return items;
  }
  try {
    const settingsPath = join10(homedir7(), ".claude", "settings.json");
    if (existsSync12(settingsPath)) {
      const cfg = JSON.parse(readFileSync11(settingsPath, "utf-8"));
      const opts = Array.isArray(cfg?.modelPicker?.options) ? cfg.modelPicker.options : [];
      const optMap = new Map(opts.map((o) => [String(o?.model || "").trim(), String(o?.label || "")]));
      const pushEnv = (m) => push(m, optMap.get(String(m || "").trim()));
      if (cfg?.model) pushEnv(cfg.model);
      pushEnv(cfg?.env?.ANTHROPIC_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_HAIKU_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_SONNET_MODEL);
      pushEnv(cfg?.env?.ANTHROPIC_DEFAULT_OPUS_MODEL);
      const sorted = [...opts].sort((a, b) => {
        const score = (s) => /flash|mini|plus/i.test(s) ? 0 : /pro|5\.3|k2/i.test(s) ? 1 : 2;
        return score(a?.model || "") - score(b?.model || "");
      });
      for (const o of sorted) push(o?.model, o?.label);
    }
  } catch {
  }
  if (items.length === 0 && selectedAiModel && !seen.has(selectedAiModel)) {
    push(selectedAiModel);
  }
  return items;
}
function getSelectedAiModel(modeOverride = "") {
  const effectiveMode = modeOverride || aiPrefState.mode;
  const items = loadCandidateModelItems(effectiveMode);
  if (effectiveMode === "custom") {
    const cur = aiPrefState.custom.selectedModel;
    if (cur && items.some((m) => m.id === cur)) return cur;
    return items[0]?.id || cur || "";
  }
  if (selectedAiModel && items.some((m) => m.id === selectedAiModel)) return selectedAiModel;
  if (lastWorkingModel && items.some((m) => m.id === lastWorkingModel)) return lastWorkingModel;
  return items[0]?.id || selectedAiModel || "";
}
function loadCandidateModels() {
  const items = loadCandidateModelItems();
  const list = [];
  const push = (m) => {
    const v = String(m || "").trim();
    if (v && !list.includes(v)) list.push(v);
  };
  push(getSelectedAiModel());
  if (lastWorkingModel && items.some((m) => m.id === lastWorkingModel)) push(lastWorkingModel);
  for (const item of items) push(item.id);
  return list.slice(0, 8);
}
function buildCustomEndpointUrl(baseUrl, protocol) {
  const raw = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("请先填写自定义 API Base URL");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Base URL 格式无效，请填写完整的 http(s):// 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL 仅支持 http:// 或 https:// 协议");
  }
  if (protocol === "openai") {
    if (/\/chat\/completions$/i.test(raw)) return raw;
    if (/\/v\d+(?:alpha|beta)?$/i.test(raw)) return `${raw}/chat/completions`;
    return `${raw}/v1/chat/completions`;
  }
  if (/\/v\d+\/messages$/i.test(raw)) return raw;
  if (/\/v\d+$/i.test(raw)) return `${raw}/messages`;
  return `${raw}/v1/messages`;
}
async function runCustomApiPrompt(prompt, timeoutMs = 2e4, model = "", customCfg = null, onSpawn = null) {
  const cfg = normalizeAiCustomConfig(customCfg || aiPrefState.custom);
  const useModel = String(model || cfg.selectedModel || parseCustomModelList(cfg.models)[0] || "").trim();
  if (!useModel) throw new Error("请先在自定义配置中填写模型名称");
  const url = buildCustomEndpointUrl(cfg.baseUrl, cfg.protocol);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error("AI 请求超时（模型未及时响应）")), timeoutMs);
  if (typeof onSpawn === "function") {
    try {
      onSpawn({
        kill: () => controller.abort(new Error("已中止 AI 请求"))
      });
    } catch {
    }
  }
  try {
    const headers = { "Content-Type": "application/json" };
    let body;
    if (cfg.protocol === "openai") {
      if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;
      body = {
        model: useModel,
        messages: [{ role: "user", content: String(prompt || "") }]
      };
    } else {
      headers["anthropic-version"] = "2023-06-01";
      if (cfg.apiKey) {
        if (cfg.authField === "ANTHROPIC_API_KEY") {
          headers["x-api-key"] = cfg.apiKey;
        } else {
          headers.Authorization = `Bearer ${cfg.apiKey}`;
        }
      }
      body = {
        model: useModel,
        max_tokens: 4096,
        messages: [{ role: "user", content: String(prompt || "") }]
      };
    }
    const res = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
    }
    if (!res.ok) {
      const msg = json?.error?.message || json?.message || text.slice(0, 160) || `HTTP ${res.status}`;
      throw new Error(`API ${res.status}: ${msg}`);
    }
    if (cfg.protocol === "openai") {
      const content = json?.choices?.[0]?.message?.content;
      if (typeof content === "string") return content;
      if (Array.isArray(content)) {
        return content.map((p) => typeof p?.text === "string" ? p.text : "").join("");
      }
      throw new Error("OpenAI 兼容接口未返回有效文本内容");
    }
    const blocks = Array.isArray(json?.content) ? json.content : [];
    const out = blocks.filter((b) => b?.type === "text" && typeof b?.text === "string").map((b) => b.text).join("");
    if (out) return out;
    if (typeof json?.completion === "string") return json.completion;
    throw new Error("Anthropic 接口未返回有效文本内容");
  } catch (err) {
    if (err?.name === "AbortError") {
      throw new Error(controller.signal.reason?.message || "AI 请求已超时或中止");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}
async function runAiPrompt(prompt, cwd, timeoutMs = 2e4, model = "", onSpawn = null, overrideConfig = null) {
  const activeMode = overrideConfig?.mode || aiPrefState.mode;
  if (activeMode === "custom") {
    return runCustomApiPrompt(prompt, timeoutMs, model, overrideConfig?.custom || aiPrefState.custom, onSpawn);
  }
  return runClaudePrompt(prompt, cwd, timeoutMs, model, onSpawn);
}
function runClaudePrompt(prompt, cwd, timeoutMs = 2e4, model = "", onSpawn = null) {
  return new Promise((resolve15, reject) => {
    const bin = findClaudeBin();
    const args = ["-p", "--no-session-persistence", "--tools", "", "--effort", "low"];
    if (model) args.push("--model", model);
    const spawnEnv = {
      ...process.env,
      PATH: buildExtraPath()
    };
    let child;
    if (process.platform === "win32" && !/\.exe$/i.test(bin)) {
      const quoteWinArg = (s) => `"${String(s).replace(/"/g, '\\"')}"`;
      const cmdLine = [quoteWinArg(bin), ...args.map(quoteWinArg)].join(" ");
      child = spawn4("cmd.exe", ["/d", "/s", "/c", `"chcp 65001 >nul && ${cmdLine}"`], {
        cwd,
        windowsVerbatimArguments: true,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: spawnEnv
      });
    } else {
      child = spawn4(bin, args, {
        cwd,
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
        env: spawnEnv
      });
    }
    if (typeof onSpawn === "function") {
      try {
        onSpawn(child);
      } catch {
      }
    }
    const stdoutChunks = [];
    const stderrChunks = [];
    let stdout = "";
    let settled = false;
    const failFast = (msg) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      killChildTree(child);
      reject(new Error(msg));
    };
    const timer = setTimeout(() => failFast("AI 请求超时（模型未及时响应）"), timeoutMs);
    const checkChannelErr = (chunkText) => {
      const m = chunkText.match(/(?:API Error:\s*\d+[^\n]*|Credit balance is too low[^\n]*|rate_limit[^\n]*|invalid[_ ]x-api-key[^\n]*)/i);
      if (m && !/<commit>/i.test(stdout) && !/<resolved\b/i.test(stdout)) {
        failFast(m[0].slice(0, 140));
      }
    };
    child.stdout.on("data", (d) => {
      stdoutChunks.push(d);
      const s = decodeCliBuffer(d);
      stdout += s;
      checkChannelErr(s);
    });
    child.stderr.on("data", (d) => {
      stderrChunks.push(d);
      checkChannelErr(decodeCliBuffer(d));
    });
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.on("close", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      const fullOut = decodeCliBuffer(Buffer.concat(stdoutChunks));
      const fullErr = decodeCliBuffer(Buffer.concat(stderrChunks)).trim();
      if (code !== 0 && !fullOut.trim()) {
        if (/不是内部或外部命令|is not recognized as an internal or external command/i.test(fullErr)) {
          reject(new Error("未检测到 claude CLI，请先安装 Claude Code 并加入 PATH"));
        } else {
          reject(new Error(fullErr || `claude exited with code ${code}`));
        }
      } else {
        resolve15(fullOut);
      }
    });
    child.stdin.write(prompt);
    child.stdin.end();
  });
}
function sanitizeCommitMessage(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
  const tagMatch = text.match(/<commit>\s*([\s\S]*?)\s*<\/commit>/i);
  if (tagMatch) {
    text = tagMatch[1].trim();
  }
  const headerRe = /^(feat|fix|refactor|perf|style|docs|chore)(\([^)]+\))?:\s+\S+/;
  const fences = [...text.matchAll(/```(?:[a-zA-Z0-9_-]*)\s*\n([\s\S]*?)\n```/g)];
  for (const m of fences) {
    const inner = m[1].trim();
    if (inner.split(/\r?\n/).some((l) => headerRe.test(l.trim()))) {
      text = inner;
      break;
    }
  }
  const lines = text.split(/\r?\n/);
  const firstIdx = lines.findIndex((l) => headerRe.test(l.trim()));
  if (firstIdx === -1) return "";
  const kept = [];
  for (let i = firstIdx; i < lines.length; i++) {
    const t = lines[i].trim();
    if (i > firstIdx && (/^(>|---|###|说明[:：]|注[:：]|注意[:：]|如需|以上)/.test(t) || t.startsWith("```"))) {
      break;
    }
    kept.push(lines[i]);
  }
  return kept.join("\n").trim();
}
function inferLeafScope(files) {
  const viewScopes = [];
  const otherScopes = [];
  for (const f of files) {
    const parts = f.file.split("/").filter(Boolean);
    if (parts[0] === "src" && parts[1] === "views" && parts.length >= 4) {
      const idx = parts.findIndex((p, i) => i >= 2 && ["components", "hooks", "utils"].includes(p));
      const scopeIdx = idx > 2 ? idx - 1 : Math.min(parts.length - 2, 3);
      viewScopes.push(parts[scopeIdx]);
    } else if (parts[0] === "src" && parts[1] === "hooks" && parts[2]) {
      otherScopes.push(parts[2].replace(/\.(js|ts)$/, ""));
    } else if (parts[0] === "src" && parts[1] === "components" && parts[2]) {
      otherScopes.push(parts[2] === "hj" && parts[3] ? `hj-${parts[3]}` : parts[2]);
    } else if (parts[0] === "src" && parts[1]) {
      otherScopes.push(parts[1]);
    } else if (parts[0]) {
      otherScopes.push(parts[0]);
    }
  }
  const primary = viewScopes.length ? viewScopes : otherScopes;
  const unique = [...new Set(primary)];
  return unique.length === 1 ? unique[0] : unique[0] || "";
}
function parseDiffSummaries(diffText) {
  const byFile = /* @__PURE__ */ new Map();
  if (!diffText) return byFile;
  const analyzeBlock = (filePath, blockText, isNewFile = false) => {
    const lines = blockText.split(/\r?\n/);
    const added = [];
    const removed = [];
    const hunkContexts = [];
    for (const line of lines) {
      if (line.startsWith("@@")) {
        const m = line.match(/^@@[^@]*@@\s*(.+)$/);
        if (m && m[1].trim()) hunkContexts.push(m[1].trim());
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        added.push(line.slice(1));
      } else if (line.startsWith("-") && !line.startsWith("---")) {
        removed.push(line.slice(1));
      } else if (isNewFile && line.trim()) {
        added.push(line);
      }
    }
    const joinedAdded = added.join("\n");
    const joinedAll = [...added, ...removed].join("\n");
    const highlights = [];
    const pushUnique = (val) => {
      const clean = String(val || "").trim();
      if (clean && !highlights.includes(clean)) highlights.push(clean);
    };
    for (const m of joinedAdded.matchAll(/\b(use[A-Z][A-Za-z0-9_]*|Http[A-Z][A-Za-z0-9_]*)\b/g)) {
      pushUnique(m[1]);
    }
    for (const m of joinedAdded.matchAll(/\b(?:const|let|function)\s+([a-zA-Z_$][A-Za-z0-9_$]{2,})\s*=/g)) {
      if (!["res", "err", "val", "item", "data", "list", "flag", "msg"].includes(m[1])) {
        pushUnique(m[1]);
      }
    }
    const hasValidation = /\b(rules|validator|validate)\b/.test(joinedAdded);
    for (const m of joinedAdded.matchAll(/['"`]([\u4e00-\u9fa5][^'"`\n]{1,18})['"`]/g)) {
      pushUnique(m[1]);
    }
    for (const m of joinedAdded.matchAll(/(?::|@)([a-zA-Z][\w-]{2,})=/g)) {
      if (!["key", "class", "style", "data", "loading", "columns"].includes(m[1])) {
        pushUnique(m[1]);
      }
    }
    let actionDesc = "";
    if (hasValidation) actionDesc = "补充校验规则与拦截逻辑";
    else if (/\buseTableMaxHeight\b|max-height|maxHeight/.test(joinedAll)) actionDesc = "调整表格自适应高度配置";
    else if (added.length > 0 && removed.length === 0) actionDesc = "新增逻辑处理";
    else if (removed.length > 0 && added.length === 0) actionDesc = "移除冗余逻辑";
    else if (hunkContexts.length) {
      const fnMatch = hunkContexts[0].match(/\b([a-zA-Z_$][\w$]*)\s*[=(]/);
      actionDesc = fnMatch ? `调整 ${fnMatch[1]} 相关逻辑` : "调整业务实现与配置";
    } else {
      actionDesc = "调整业务实现与配置";
    }
    byFile.set(filePath, {
      addedCount: added.length,
      removedCount: removed.length,
      highlights: highlights.slice(0, 4),
      actionDesc,
      hasValidation
    });
  };
  const gitParts = diffText.split(/^diff --git /m);
  for (const part of gitParts) {
    if (!part.trim()) continue;
    const firstLine = part.split(/\r?\n/)[0];
    const m = firstLine.match(/^a\/(.+?)\s+b\/(.+)$/);
    if (m) analyzeBlock(m[2].trim(), part);
  }
  for (const m of diffText.matchAll(/【新增文件\s+([^\】]+)】\n([\s\S]*?)(?=\n【|$)/g)) {
    analyzeBlock(m[1].trim(), m[2], true);
  }
  return byFile;
}
function generateSmartCommitMessage(files, routeHints = [], diffText = "") {
  if (!files.length) return "";
  const hasAdded = files.some((f) => f.isUntracked || f.x === "A");
  const allDocs = files.every((f) => /\.(md|txt|doc)$/i.test(f.file));
  const allStyles = files.every((f) => /\.(css|scss|less)$/i.test(f.file));
  const type = allDocs ? "docs" : allStyles ? "style" : hasAdded ? "feat" : "fix";
  const diffMap = parseDiffSummaries(diffText);
  const scope = inferLeafScope(files);
  const scopeStr = scope ? `(${scope})` : "";
  const titleHint = routeHints.find((h) => scope && h.startsWith(`${scope}:`))?.split(": ")[1] || "";
  const verb = type === "feat" ? "新增" : type === "style" ? "调整" : type === "docs" ? "更新" : "优化";
  const targetLabel = titleHint || scope || files[0].name;
  const summaryTags = [];
  for (const info of diffMap.values()) {
    if (info.hasValidation && !summaryTags.includes("表单校验")) summaryTags.push("表单校验");
    if (info.actionDesc.includes("自适应高度") && !summaryTags.includes("表格高度自适应")) summaryTags.push("表格高度自适应");
  }
  const suffix = summaryTags.length ? `（${summaryTags.join("、")}）` : "相关逻辑";
  const title = `${type}${scopeStr}: ${verb}${targetLabel}${suffix}`;
  const bullets = [];
  for (const f of files.slice(0, 8)) {
    const tag = f.isUntracked || f.x === "A" ? "新增" : f.x === "D" || f.y === "D" ? "移除" : "更新";
    const cleanName = f.name.replace(/\.(vue|js|ts|scss|css)$/, "");
    const info = diffMap.get(f.file);
    if (info) {
      const detail = info.highlights.length ? `${info.highlights.join("、")}，+${info.addedCount}/-${info.removedCount}` : `+${info.addedCount}/-${info.removedCount}`;
      bullets.push(`- ${tag} ${cleanName}: ${info.actionDesc}（${detail}）`);
    } else {
      bullets.push(`- ${tag} ${cleanName} 模块实现`);
    }
  }
  return `${title}

${bullets.join("\n")}`;
}
async function buildCommitDiffContext(repoRoot, isStaged, targetFiles) {
  const chunks = [];
  if (isStaged) {
    const { stdout: stat } = await runGit(repoRoot, ["diff", "--cached", "--stat"]).catch(() => ({ stdout: "" }));
    const { stdout: diff } = await runGit(repoRoot, ["diff", "--cached", "--unified=2"]).catch(() => ({ stdout: "" }));
    if (stat.trim()) chunks.push(`【变更统计】
${stat.trim()}`);
    if (diff.trim()) chunks.push(`【代码差异】
${diff}`);
  } else {
    const { stdout: stat } = await runGit(repoRoot, ["diff", "--stat"]).catch(() => ({ stdout: "" }));
    const { stdout: diff } = await runGit(repoRoot, ["diff", "--unified=2"]).catch(() => ({ stdout: "" }));
    if (stat.trim()) chunks.push(`【已跟踪变更统计】
${stat.trim()}`);
    if (diff.trim()) chunks.push(`【已跟踪代码差异】
${diff}`);
    const untracked = targetFiles.filter((f) => f.isUntracked);
    for (const uf of untracked.slice(0, 6)) {
      const fullPath = join10(repoRoot, uf.file);
      try {
        if (existsSync12(fullPath) && statSync6(fullPath).isFile()) {
          const content = readFileSync11(fullPath, "utf-8").slice(0, 2200);
          chunks.push(`【新增文件 ${uf.file}】
${content}`);
        }
      } catch {
      }
    }
  }
  const combined = chunks.join("\n\n");
  return combined.length > 14e3 ? `${combined.slice(0, 14e3)}
...(其余差异已截断)` : combined;
}
async function generateAiCommitMessage(repoRoot, isStaged, targetFiles) {
  const filePaths = targetFiles.map((f) => f.file);
  const routeHints = collectRouterTitles(repoRoot, filePaths);
  const diffText = await buildCommitDiffContext(repoRoot, isStaged, targetFiles);
  if (!diffText.trim()) {
    return { message: generateSmartCommitMessage(targetFiles, routeHints, diffText), engine: "rule" };
  }
  const prompt = `你是资深前端工程助手。当前无工具可用，请根据以下 Git 差异生成规范的中文 Commit Message，并将最终纯文本严格包裹在 <commit> 和 </commit> 标签之间，不要输出任何额外说明或代码块。

规范要求：
1. 标题格式：<type>(<scope>): <动词开头的精炼中文总结>
   空一行后，用 Markdown 列表（- 开头）罗列 2~5 条清晰、具体的技术实现细节（提及关键组件名、函数名、接口名或业务规则）。
2. type 仅限：feat / fix / refactor / perf / style / docs / chore。
3. scope 精准下探到具体业务目录/模块名（如 orderList、userManage、useTable、data-table）；配套的 service 接口或 router 配置归入主业务模块作为细节条目，不要割裂拆标题；若涉及多个独立业务页面可按模块空行拆多标题块或合并为主模块。
4. 页面中文名称必须以提供的路由 meta.title 为准，严禁自行英文直译。
5. 严禁机械罗列文件路径清单。

${routeHints.length ? `【路由 meta.title 参考】
${routeHints.join("\n")}
` : ""}
【变更来源】${isStaged ? "暂存区 (staged)" : "工作区 (unstaged + untracked)"}
${diffText}`;
  const candidates = loadCandidateModels();
  const tryModels = candidates.length ? candidates : [""];
  let aiError = "";
  for (const model of tryModels) {
    try {
      const raw = await runAiPrompt(prompt, repoRoot, 2e4, model);
      const cleaned = sanitizeCommitMessage(raw);
      if (cleaned) {
        lastWorkingModel = model;
        const shortModel = formatShortModelName(model);
        return { message: cleaned, engine: "ai", model: shortModel };
      }
      aiError = "AI 返回格式未匹配";
    } catch (err) {
      aiError = err?.message || "AI 调用失败";
    }
  }
  return { message: generateSmartCommitMessage(targetFiles, routeHints, diffText), engine: "rule", aiError };
}
var aiResolveJobs = /* @__PURE__ */ new Map();
function normalizeWsJobKey(p) {
  const norm = resolve11(stripWinLongPrefix(uriToPath(String(p || "")))).normalize("NFC").replace(/[/\\]+$/, "");
  return process.platform === "win32" ? norm.toLowerCase() : norm;
}
function parseConflictBlocks(content) {
  const lines = String(content || "").split(/\r?\n/);
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (/^<{7}(?:\s|$)/.test(lines[i])) {
      const start = i;
      let mid = -1;
      let end = -1;
      let j = i + 1;
      while (j < lines.length) {
        if (mid === -1 && /^={7}$/.test(lines[j])) {
          mid = j;
        } else if (mid !== -1 && /^>{7}(?:\s|$)/.test(lines[j])) {
          end = j;
          break;
        }
        j += 1;
      }
      if (mid !== -1 && end !== -1) {
        const beforeStart = Math.max(0, start - 12);
        const afterEnd = Math.min(lines.length, end + 13);
        blocks.push({
          id: blocks.length + 1,
          startLine: start,
          endLine: end,
          beforeContext: lines.slice(beforeStart, start).join("\n"),
          afterContext: lines.slice(end + 1, afterEnd).join("\n"),
          rawBlock: lines.slice(start, end + 1).join("\n")
        });
        i = end + 1;
        continue;
      }
    }
    i += 1;
  }
  return { lines, blocks };
}
function stripOuterCodeFence(text) {
  const t = String(text || "");
  const m = t.match(/^\s*```[a-zA-Z0-9_-]*\r?\n([\s\S]*?)\r?\n```\s*$/);
  return m ? m[1] : t;
}
function extractResolvedBlocks(rawOutput, expectedCount) {
  let cleaned = String(rawOutput || "").replace(/<tool_call>[\s\S]*?<\/tool_call>/gi, "").trim();
  const map = /* @__PURE__ */ new Map();
  const re = /<resolved\s+id=["']?(\d+)["']?\s*>\r?\n?([\s\S]*?)\r?\n?<\/resolved>/gi;
  let m;
  while ((m = re.exec(cleaned)) !== null) {
    const id = parseInt(m[1], 10);
    const body = stripOuterCodeFence(m[2]);
    map.set(id, body);
  }
  if (map.size !== expectedCount) {
    throw new Error(`AI 返回冲突块数量不匹配（期望 ${expectedCount}，实际 ${map.size}）`);
  }
  return map;
}
function applyConflictResolutions(lines, blocks, resolvedMap, eol = "\n") {
  const result = [];
  let cursor = 0;
  for (const b of blocks) {
    for (let k = cursor; k < b.startLine; k += 1) {
      result.push(lines[k]);
    }
    const replacement = resolvedMap.get(b.id);
    if (typeof replacement !== "string") {
      throw new Error(`缺少冲突块 #${b.id} 的解决结果`);
    }
    if (/^<{7}(?:\s|$)|^={7}\r?$|^>{7}(?:\s|$)/m.test(replacement)) {
      throw new Error(`冲突块 #${b.id} 解决结果仍包含冲突标记`);
    }
    if (replacement.length > 0) {
      result.push(...replacement.split(/\r?\n/));
    }
    cursor = b.endLine + 1;
  }
  for (let k = cursor; k < lines.length; k += 1) {
    result.push(lines[k]);
  }
  return result.join(eol);
}
async function resolveSingleFileWithAi(repoRoot, relFile, model, onSpawn) {
  const absFile = fsPath(join10(repoRoot, relFile));
  if (!existsSync12(absFile)) {
    throw new Error(`冲突文件不存在：${relFile}`);
  }
  const rawContent = readFileSync11(absFile, "utf-8");
  const eol = rawContent.includes("\r\n") ? "\r\n" : "\n";
  const { lines, blocks } = parseConflictBlocks(rawContent);
  if (!blocks.length) {
    return { skipped: true };
  }
  const normRelFile = String(relFile || "").replace(/\\/g, "/");
  const isMemoryDoc = normRelFile.startsWith("ai/memory/") && normRelFile.endsWith(".md");
  const conflictDesc = blocks.map((b) => [
    `[CONFLICT ${b.id}]`,
    b.beforeContext ? `--- 上文参考 ---
${b.beforeContext}` : "",
    `--- 冲突块 ---
${b.rawBlock}`,
    b.afterContext ? `--- 下文参考 ---
${b.afterContext}` : ""
  ].filter(Boolean).join("\n")).join("\n\n");
  const prompt = `你是资深软件工程师。当前无工具可用，请解决文件 \`${relFile}\` 中的 Git 合并冲突。
${isMemoryDoc ? "注意：这是团队记忆索引/文档，请做内容级并集保留两边新增条目，不要丢失任何一方条目。\n" : ""}请仔细对比每个冲突块（<<<<<<< 到 >>>>>>>）上下两边代码的语义与上下文，合并出正确的代码。
严格按以下格式输出（先用一句简短中文在 <summary> 中说明解决策略，再输出每一个冲突块的最终替换代码，不要改动非冲突上下文）：
<summary>一句话说明怎么合并/取舍的</summary>
<resolved id="1">
解决后的代码内容
</resolved>

${conflictDesc}`;
  const rawOut = await runAiPrompt(prompt, repoRoot, 45e3, model, onSpawn);
  const resolvedMap = extractResolvedBlocks(rawOut, blocks.length);
  const summaryMatch = String(rawOut || "").match(/<summary>\s*([\s\S]*?)\s*<\/summary>/i);
  const summary = summaryMatch ? summaryMatch[1].trim().slice(0, 200) : `已合并 ${blocks.length} 处冲突`;
  const finalContent = applyConflictResolutions(lines, blocks, resolvedMap, eol);
  writeFileSync5(absFile, finalContent, "utf-8");
  const clip = (s) => s && s.length > 4e3 ? `${s.slice(0, 4e3)}
...(已截断)` : String(s || "");
  const blockDetails = blocks.map((b) => ({
    id: b.id,
    startLine: b.startLine + 1,
    endLine: b.endLine + 1,
    rawBlock: clip(b.rawBlock),
    resolved: clip(resolvedMap.get(b.id) ?? "")
  }));
  return { skipped: false, resolvedBlocks: blocks.length, summary, blocks: blockDetails };
}
function serializeAiJob(job) {
  if (!job) return null;
  return {
    status: job.status,
    model: job.model,
    shortName: job.shortName,
    totalFiles: job.totalFiles,
    doneFiles: job.doneFiles,
    currentFile: job.currentFile,
    resolvedFiles: job.resolvedFiles,
    details: job.details || [],
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    error: job.error || ""
  };
}
function buildCustomModelsUrl(baseUrl) {
  const raw = String(baseUrl || "").trim().replace(/\/+$/, "");
  if (!raw) throw new Error("请先填写自定义 API Base URL");
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error("Base URL 格式无效，请填写完整的 http(s):// 地址");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Base URL 仅支持 http:// 或 https:// 协议");
  }
  const stripped = raw.replace(/\/chat\/completions$/i, "").replace(/\/messages$/i, "").replace(/\/models$/i, "");
  if (/\/v\d+(?:alpha|beta)?$/i.test(stripped)) return `${stripped}/models`;
  return `${stripped}/v1/models`;
}
async function fetchCustomProviderModels(customCfg) {
  const cfg = normalizeAiCustomConfig(customCfg);
  const url = buildCustomModelsUrl(cfg.baseUrl);
  const doReq = async (useXApiKey) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error("获取模型列表超时")), 12e3);
    try {
      const headers = { Accept: "application/json" };
      if (cfg.protocol === "anthropic") {
        headers["anthropic-version"] = "2023-06-01";
      }
      if (cfg.apiKey) {
        if (useXApiKey) headers["x-api-key"] = cfg.apiKey;
        else headers.Authorization = `Bearer ${cfg.apiKey}`;
      }
      const res2 = await fetch(url, { method: "GET", headers, signal: controller.signal });
      const text2 = await res2.text();
      let json2 = null;
      try {
        json2 = JSON.parse(text2);
      } catch {
      }
      return { res: res2, text: text2, json: json2 };
    } finally {
      clearTimeout(timer);
    }
  };
  const primaryXApiKey = cfg.protocol === "anthropic" && cfg.authField === "ANTHROPIC_API_KEY";
  let { res, text, json } = await doReq(primaryXApiKey);
  if ((res.status === 401 || res.status === 403) && cfg.apiKey) {
    const fallback = await doReq(!primaryXApiKey);
    if (fallback.res.ok) ({ res, text, json } = fallback);
  }
  if (!res.ok) {
    const msg = json?.error?.message || json?.message || text.slice(0, 140) || `HTTP ${res.status}`;
    throw new Error(`获取模型失败 (${res.status}): ${msg}`);
  }
  const rawList = Array.isArray(json?.data) ? json.data : Array.isArray(json?.models) ? json.models : Array.isArray(json) ? json : [];
  const seen = /* @__PURE__ */ new Set();
  const models = [];
  for (const item of rawList) {
    const id = String(typeof item === "string" ? item : item?.id || item?.name || "").trim().replace(/^models\//, "");
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName = String(item?.display_name || item?.displayName || "").trim();
    const meta = String(item?.owned_by || item?.type || "").trim();
    models.push({ id, displayName, meta });
  }
  return models;
}
function get_aiPrefState() {
  return aiPrefState;
}
function set_aiPrefState(v) {
  aiPrefState = v;
}
function get_lastWorkingModel() {
  return lastWorkingModel;
}
function set_lastWorkingModel(v) {
  lastWorkingModel = v;
}

// src/server/routes/changes.ts
function registerChangesRoutes(app2) {
  app2.api("/api/gen-msg", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const state = await getRepoState(repoRoot);
      const isStaged = state.changes.stagedFiles.length > 0;
      const targetFiles = isStaged ? state.changes.stagedFiles : state.changes.files;
      if (!targetFiles.length) {
        return { ok: false, error: "当前没有改动文件，无法生成提交说明" };
      }
      const { message, engine, model, aiError } = await generateAiCommitMessage(repoRoot, isStaged, targetFiles);
      return { ok: true, message, engine, model, aiError, source: isStaged ? "staged" : "unstaged" };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/discard", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const discardAll = Boolean(data.all);
      if (discardAll) {
        const curState = await getRepoState(repoRoot);
        const unstaged = Array.isArray(curState?.changes?.unstagedFiles) ? curState.changes.unstagedFiles : [];
        if (!unstaged.length) {
          return { ok: true, message: "当前没有未暂存更改", state: curState };
        }
        const subPaths = await getSubmodulePaths(repoRoot);
        const subSet = new Set(subPaths.map((p) => String(p || "").replace(/\\/g, "/").replace(/\/+$/, "")));
        const { stdout: unmergedOut } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        const unmergedSet = new Set(unmergedOut.split(/\r?\n/).map((s) => s.trim().replace(/\\/g, "/")).filter(Boolean));
        const untrackedList = [];
        const trackedList = [];
        const conflictList = [];
        for (const item of unstaged) {
          const f = String(item?.file || "").trim();
          if (!f) continue;
          const norm = f.replace(/\\/g, "/").replace(/\/+$/, "");
          if (subSet.has(norm)) continue;
          if (item.isUntracked) {
            untrackedList.push(f);
          } else if (unmergedSet.has(norm)) {
            conflictList.push(f);
          } else {
            trackedList.push(f);
          }
        }
        const chunkSize = 50;
        for (let i = 0; i < trackedList.length; i += chunkSize) {
          await runGit(repoRoot, ["checkout", "--", ...trackedList.slice(i, i + chunkSize)]);
        }
        for (let i = 0; i < conflictList.length; i += chunkSize) {
          await runGit(repoRoot, ["checkout", "-m", "--", ...conflictList.slice(i, i + chunkSize)]);
        }
        for (let i = 0; i < untrackedList.length; i += chunkSize) {
          await runGit(repoRoot, ["clean", "-fd", "--", ...untrackedList.slice(i, i + chunkSize)]);
        }
        const totalCount = trackedList.length + conflictList.length + untrackedList.length;
        const state2 = await getRepoState(repoRoot);
        return { ok: true, message: `已放弃全部 ${totalCount} 项更改`, state: state2 };
      }
      const file = String(data.file || "").trim();
      const untracked = Boolean(data.untracked);
      if (!file) return { ok: false, error: "未指定文件" };
      let msg = `已撤销 ${basename7(file)} 的更改`;
      if (untracked) {
        await runGit(repoRoot, ["clean", "-fd", "--", file]);
      } else {
        const { stdout: unmergedOut } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        const unmergedSet = new Set(unmergedOut.split(/\r?\n/).map((s) => s.trim().replace(/\\/g, "/")).filter(Boolean));
        const normFile = file.replace(/\\/g, "/");
        if (unmergedSet.has(normFile)) {
          await runGit(repoRoot, ["checkout", "-m", "--", file]);
          msg = `已恢复冲突标记：${basename7(file)}`;
        } else {
          await runGit(repoRoot, ["checkout", "--", file]);
        }
      }
      const state = await getRepoState(repoRoot);
      return { ok: true, message: msg, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/stage", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = typeof data.file === "string" ? data.file : "";
    const action = data.action || "stage";
    try {
      if (action === "stage-all") {
        await stageAllExcludingSubmodules(repoRoot);
      } else if (action === "unstage-all") {
        await runGit(repoRoot, ["reset", "HEAD"]);
      } else if (action === "unstage" && file) {
        await runGit(repoRoot, ["reset", "HEAD", "--", file]);
      } else if (file) {
        await runGit(repoRoot, ["add", "--", file]);
      }
      const state = await getRepoState(repoRoot);
      return { ok: true, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/commit", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const message = String(data.message || "").trim();
    const stageAll = Boolean(data.stageAll);
    const andPush = Boolean(data.push);
    const gitDirRes = await runGit(repoRoot, ["rev-parse", "--git-dir"]).catch(() => ({ stdout: ".git" }));
    const gitDirRaw = gitDirRes.stdout.trim() || ".git";
    const gitDirAbs = isAbsolute5(gitDirRaw) ? gitDirRaw : join11(repoRoot, gitDirRaw);
    const isMerging = existsSync13(join11(gitDirAbs, "MERGE_HEAD"));
    if (!message && !isMerging) {
      return { ok: false, error: "请输入提交说明（Commit Message）" };
    }
    const conflictMetaPre = andPush ? await readWorktreeConflictMeta(repoRoot).catch(() => null) : null;
    const preTargetEnv = conflictMetaPre?.targetEnv || "";
    const conflictLockKey = andPush && preTargetEnv ? wtPathKey(repoRoot) : "";
    if (conflictLockKey) {
      if (activeConflictFinishes.has(conflictLockKey)) {
        return { ok: false, error: `目标分支 ${preTargetEnv} 正在合并推送中，请勿重复操作` };
      }
      activeConflictFinishes.add(conflictLockKey);
      setConflictFinishEvent(repoRoot, preTargetEnv, {
        sourceBranch: String(conflictMetaPre?.sourceBranch || "").trim(),
        phase: "committing",
        detail: `正在暂存并完成 ${preTargetEnv} 合并提交，随后推送并销毁临时工作树…`
      }, true);
    }
    try {
      if (isMerging) {
        const { stdout: unmergedOut } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        const unmergedList = unmergedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const stillConflicted = unmergedList.filter((rel) => fileHasConflictMarkers(join11(repoRoot, rel)));
        if (stillConflicted.length) {
          return {
            ok: false,
            error: `仍有 ${stillConflicted.length} 个文件存在未解决的冲突标记（${stillConflicted[0]}），请先解决后再完成合并`
          };
        }
        if (stageAll) {
          await stageAllExcludingSubmodules(repoRoot);
        } else {
          if (unmergedList.length) {
            await runGit(repoRoot, ["add", "--", ...unmergedList]);
          }
          const subPaths = await getSubmodulePaths(repoRoot);
          const excludes = subPaths.map((p) => `:(exclude)${p}`);
          await runGit(repoRoot, ["add", "-u", "--", ".", ...excludes]).catch(() => {
          });
        }
      } else if (stageAll) {
        await stageAllExcludingSubmodules(repoRoot);
      }
      if (!isMerging) {
        const stagedCheck = await runGit(repoRoot, ["diff", "--cached", "--name-only"]);
        if (!stagedCheck.stdout.trim()) {
          return { ok: false, error: "暂存区为空，请先暂存文件或勾选「全部暂存」" };
        }
      }
      const commitArgs = message ? ["commit", "-m", message] : ["commit", "--no-edit"];
      await runGit(repoRoot, commitArgs, 6e4);
      let msg = isMerging ? "合并提交成功" : "提交成功";
      let extraResult = {};
      if (andPush) {
        const headInfo = await readHeadAndGitDir(repoRoot).catch(() => ({ currentBranch: "" }));
        const isDetachedHead = !headInfo.currentBranch;
        if (isDetachedHead) {
          const conflictMeta = await readWorktreeConflictMeta(repoRoot).catch(() => null);
          if (conflictMeta?.targetEnv) {
            const targetEnv = conflictMeta.targetEnv;
            try {
              setConflictFinishEvent(repoRoot, targetEnv, {
                phase: "pushing",
                detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`
              });
              const pushRes = await pushConflictWorktreeWithMrFallback(repoRoot, targetEnv);
              if (pushRes.usedMrFallback && !pushRes.mrMerged) {
                msg = `${targetEnv} 为受保护分支，已完成提交并推送至临时分支 ${pushRes.tempBranch}，请点击上方按钮在 GitLab 完成 MR（目标分支 ${targetEnv}）`;
                setConflictFinishEvent(repoRoot, targetEnv, {
                  phase: "mr_fallback",
                  detail: msg,
                  mrUrl: pushRes.mrUrl || "",
                  mrCreated: Boolean(pushRes.mrCreated),
                  tempBranch: pushRes.tempBranch || "",
                  error: pushRes.mrError || ""
                });
                extraResult = {
                  usedMrFallback: true,
                  mrCreated: Boolean(pushRes.mrCreated),
                  mrMerged: false,
                  mrUrl: pushRes.mrUrl || "",
                  mrError: pushRes.mrError || "",
                  tempBranch: pushRes.tempBranch,
                  targetEnv
                };
              } else {
                const postStatus = await runGit(repoRoot, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "dirty" }));
                const isCleanForCleanup = !String(postStatus.stdout || "").trim();
                if (isCleanForCleanup) {
                  setConflictFinishEvent(repoRoot, targetEnv, {
                    phase: "cleaning",
                    detail: `已合入 origin/${targetEnv}，正在销毁临时工作树并切回 MR 面板…`,
                    mrUrl: pushRes.mrUrl || "",
                    mrCreated: Boolean(pushRes.mrCreated),
                    tempBranch: pushRes.tempBranch || ""
                  });
                }
                const doneMsg = (hasCleaned) => {
                  const keepTip = isCleanForCleanup ? "" : "（有未提交改动，已保留工作树）";
                  if (pushRes.alreadyMerged) {
                    return `提交已在 origin/${targetEnv} 中${hasCleaned ? "，已销毁工作树" : keepTip}`;
                  }
                  return pushRes.usedMrFallback ? `已自动建 MR 合入 ${targetEnv}${hasCleaned ? " 并销毁工作树" : keepTip}` : `已合入 origin/${targetEnv}${hasCleaned ? " 并销毁工作树" : keepTip}`;
                };
                const cleaned = isCleanForCleanup ? await cleanupConflictWorktreeAfterMerge(repoRoot, {
                  tempBranch: pushRes.tempBranch || "",
                  deleteRemoteTemp: true,
                  fetchPruneInBackground: Boolean(pushRes.needsBackgroundFetchPrune),
                  canSwitchConversation: Boolean(data.canSwitchConversation),
                  currentConversationId: String(data.currentConversationId || "").trim(),
                  beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || repoRoot, targetEnv, {
                    phase: "done",
                    detail: doneMsg(true),
                    mrUrl: pushRes.mrUrl || "",
                    mrCreated: Boolean(pushRes.mrCreated),
                    tempBranch: pushRes.tempBranch || ""
                  })
                }) : null;
                if (!cleaned && pushRes.needsBackgroundFetchPrune) {
                  const fetchCwd = inferMainRepoFromWorktreePath(repoRoot) || repoRoot;
                  const t = setTimeout(() => {
                    runGit(fetchCwd, ["fetch", "origin", "--prune"], 3e4).catch(() => {
                    });
                  }, 1500);
                  if (typeof t.unref === "function") t.unref();
                }
                msg = doneMsg(Boolean(cleaned));
                let finishEventId = cleaned?.finishEventId || "";
                if (!cleaned) {
                  const ev = setConflictFinishEvent(repoRoot, targetEnv, {
                    phase: "done",
                    detail: msg,
                    mrUrl: pushRes.mrUrl || "",
                    mrCreated: Boolean(pushRes.mrCreated),
                    tempBranch: pushRes.tempBranch || ""
                  });
                  finishEventId = ev?.id || "";
                }
                extraResult = {
                  usedMrFallback: Boolean(pushRes.usedMrFallback),
                  mrCreated: Boolean(pushRes.mrCreated),
                  mrMerged: Boolean(pushRes.mrMerged),
                  mrUrl: pushRes.mrUrl || "",
                  tempBranch: pushRes.tempBranch || "",
                  targetEnv,
                  finishEventId,
                  ...cleaned ? {
                    switchedTo: cleaned.switchedTo,
                    mainRepoRoot: cleaned.mainRepoRoot,
                    returnConversationId: cleaned.returnConversationId || "",
                    deletedConversationIds: cleaned.deletedConversationIds,
                    _cleanedState: cleaned.state,
                    _skipFinalState: Boolean(cleaned.skippedStateForSwitch)
                  } : {}
                };
              }
            } catch (pushErr) {
              const formatted = formatPushError(pushErr.message, targetEnv);
              const errMsg = pushErr?.isNewConflict ? `${isMerging ? "合并提交" : "提交"}已完成，${formatted}` : `${isMerging ? "合并提交" : "提交"}已完成，但推送失败：${formatted}`;
              setConflictFinishEvent(repoRoot, targetEnv, {
                phase: "error",
                detail: errMsg,
                error: errMsg
              });
              const state = await getRepoState(repoRoot, "", { reuseOtherCache: true }).catch(() => null);
              return {
                ok: false,
                error: errMsg,
                isNewConflict: Boolean(pushErr?.isNewConflict),
                state
              };
            }
          } else {
            const state = await getRepoState(repoRoot, "", { reuseOtherCache: true }).catch(() => null);
            return {
              ok: false,
              error: `${isMerging ? "合并提交" : "提交"}已完成，但当前处于 detached HEAD，无法直接推送，请先新建或切换到分支`,
              state
            };
          }
        } else {
          const curState = await getRepoState(repoRoot, "", { reuseOtherCache: true });
          const { needsPublish, args } = resolvePushArgs(curState);
          await runGit(repoRoot, args, 6e4);
          msg = needsPublish ? `已提交并发布分支到远端 (origin/${curState.currentBranch})` : `已提交并推送到远端 (${curState.currentBranch})`;
        }
      }
      const skipFinalState = Boolean(extraResult._skipFinalState);
      const cleanedState = extraResult._cleanedState;
      delete extraResult._cleanedState;
      delete extraResult._skipFinalState;
      const finalState = skipFinalState ? null : cleanedState || await getRepoState(repoRoot, "", { reuseOtherCache: true });
      return { ok: true, message: msg, ...extraResult, state: finalState };
    } catch (err) {
      const errMsg = formatPushError(err.message);
      if (andPush && preTargetEnv) {
        setConflictFinishEvent(repoRoot, preTargetEnv, {
          phase: "error",
          detail: errMsg,
          error: errMsg
        });
      }
      const state = await getRepoState(repoRoot).catch(() => null);
      return { ok: false, error: errMsg, state };
    } finally {
      if (conflictLockKey) {
        activeConflictFinishes.delete(conflictLockKey);
      }
    }
  }, "POST");
  app2.api("/api/stash", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const action = data.action || "push";
    const ref = String(data.ref || "").trim();
    const message = String(data.message || "").trim();
    try {
      if (action === "push") {
        const args = ["stash", "push", "-u"];
        if (message) args.push("-m", message);
        const { stdout } = await runGit(repoRoot, args);
        const state = await getRepoState(repoRoot);
        const tip = stdout.includes("No local changes") ? "当前工作区无改动可贮藏" : "已一键 Stash 贮藏当前改动";
        return { ok: true, message: tip, state };
      }
      if (!ref || !/^stash@\{\d+\}$/.test(ref)) {
        return { ok: false, error: "无效的 Stash 标识" };
      }
      if (action === "pop") {
        await runGit(repoRoot, ["stash", "pop", ref]);
        const state = await getRepoState(repoRoot);
        return { ok: true, message: `已弹出并恢复 ${ref}`, state };
      }
      if (action === "apply") {
        await runGit(repoRoot, ["stash", "apply", ref]);
        const state = await getRepoState(repoRoot);
        return { ok: true, message: `已应用 ${ref}（保留记录）`, state };
      }
      if (action === "drop") {
        await runGit(repoRoot, ["stash", "drop", ref]);
        const state = await getRepoState(repoRoot);
        return { ok: true, message: `已删除 ${ref}`, state };
      }
      return { ok: false, error: `未知操作：${action}` };
    } catch (err) {
      const state = await getRepoState(repoRoot).catch(() => null);
      return { ok: false, error: err.message, state };
    }
  }, "POST");
  app2.api("/api/commit-detail", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const hash = String(data.hash || "").trim();
      const file = String(data.file || "").trim();
      if (!/^[0-9a-f]{4,40}$/i.test(hash)) {
        return { ok: false, error: "无效的提交哈希" };
      }
      if (file) {
        const { stdout } = await runGit(repoRoot, ["show", "--format=", hash, "--", file]);
        const diff = stdout.length > 15e4 ? stdout.slice(0, 15e4) + "\n... (diff 过长已截断)" : stdout;
        return { ok: true, diff: diff || "（无文本差异）" };
      }
      const [metaRes, filesRes] = await Promise.all([
        runGit(repoRoot, ["show", "-s", "--format=%H	%an	%ai	%B", hash]),
        runGit(repoRoot, ["show", "--name-status", "--format=", hash])
      ]);
      const parts = metaRes.stdout.split("	");
      const fullHash = (parts[0] || hash).trim();
      const author = (parts[1] || "").trim();
      const date = (parts[2] || "").trim().slice(0, 19);
      const body = parts.slice(3).join("	").trim();
      const files = filesRes.stdout.split(/\r?\n/).filter(Boolean).map((line) => {
        const cols = line.split("	");
        const status = (cols[0] || "M").trim()[0];
        const filePath = (cols[2] || cols[1] || "").trim();
        return { status, file: filePath, name: basename7(filePath), dir: dirname8(filePath) === "." ? "" : dirname8(filePath) };
      }).filter((f) => f.file);
      return { ok: true, hash: fullHash, author, date, body, files: files.slice(0, 80) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/reset-last", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const { stdout: lastMsg } = await runGit(repoRoot, ["log", "-1", "--format=%B"]).catch(() => ({ stdout: "" }));
      await runGit(repoRoot, ["reset", "--soft", "HEAD~1"]);
      const state = await getRepoState(repoRoot);
      return {
        ok: true,
        message: "已撤回上次提交（保留暂存）",
        lastMessage: lastMsg.trim(),
        state
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/conflicts", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const { stdout } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
      const rawFiles = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      const files = rawFiles.filter((rel) => fileHasConflictMarkers(join11(repoRoot, rel)));
      const gitDirRes = await runGit(repoRoot, ["rev-parse", "--git-dir"]).catch(() => ({ stdout: ".git" }));
      const gitDirRaw = gitDirRes.stdout.trim() || ".git";
      const gitDirAbs = isAbsolute5(gitDirRaw) ? gitDirRaw : join11(repoRoot, gitDirRaw);
      let mergeSummary = "";
      const mergeMsgPath = join11(gitDirAbs, "MERGE_MSG");
      if (existsSync13(mergeMsgPath)) {
        mergeSummary = readFileSync12(mergeMsgPath, "utf-8").split(/\r?\n/)[0].trim();
      }
      const details = files.slice(0, 50).map((relPath) => {
        const absPath = join11(repoRoot, relPath);
        const hunks = [];
        let truncated = false;
        if (existsSync13(absPath)) {
          try {
            const text = readFileSync12(absPath, "utf-8");
            const lines = text.split(/\r?\n/);
            let i = 0;
            while (i < lines.length) {
              if (lines[i].startsWith("<<<<<<<")) {
                const startLine = i + 1;
                const oursLabel = lines[i].slice(7).trim() || "HEAD";
                const ours = [];
                const theirs = [];
                let theirsLabel = "";
                let mode = "ours";
                i++;
                while (i < lines.length && !lines[i].startsWith(">>>>>>>")) {
                  if (lines[i].startsWith("=======")) {
                    mode = "theirs";
                  } else if (mode === "ours") {
                    ours.push(lines[i]);
                  } else {
                    theirs.push(lines[i]);
                  }
                  i++;
                }
                if (i < lines.length && lines[i].startsWith(">>>>>>>")) {
                  theirsLabel = lines[i].slice(7).trim() || "incoming";
                }
                if (hunks.length < 15) {
                  hunks.push({
                    startLine,
                    endLine: i + 1,
                    oursLabel,
                    theirsLabel,
                    ours: ours.slice(0, 40).join("\n"),
                    theirs: theirs.slice(0, 40).join("\n"),
                    oursMore: Math.max(0, ours.length - 40),
                    theirsMore: Math.max(0, theirs.length - 40)
                  });
                } else {
                  truncated = true;
                }
              }
              i++;
            }
          } catch {
          }
        }
        return { file: relPath, hunks, hunkCount: hunks.length, truncated };
      });
      return { ok: true, repoRoot, mergeSummary, files: details };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "GET");
  app2.api("/api/resolve-conflict", async (data) => {
    const repoRoot = await resolveRepoRoot(data.workspace);
    const file = String(data.file || "").trim();
    const side = data.side === "theirs" ? "theirs" : data.side === "ours" ? "ours" : "";
    if (!file || !side) {
      return { ok: false, error: "参数无效，需指定冲突文件与解决版本（ours / theirs）" };
    }
    try {
      await runGit(repoRoot, ["checkout", `--${side}`, "--", file]);
      await runGit(repoRoot, ["add", "--", file]);
      const state = await getRepoState(repoRoot);
      const label = side === "ours" ? "“我的”版本" : "“他们的”版本";
      return { ok: true, message: `已使用${label}解决冲突：${file}`, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/restore-conflicts", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const requested = Array.isArray(data?.files) ? data.files.map((f) => String(f || "").trim()).filter(Boolean) : data?.file ? [String(data.file).trim()] : [];
      let targets = requested;
      if (!targets.length) {
        const { stdout } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        targets = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      }
      if (!targets.length) {
        return { ok: false, error: "未找到可恢复冲突的文件" };
      }
      let restored = 0;
      for (const rel of targets) {
        try {
          await runGit(repoRoot, ["checkout", "-m", "--", rel]);
          restored += 1;
        } catch {
        }
      }
      if (!restored) {
        return { ok: false, error: "恢复冲突标记失败（文件可能不在合并冲突上下文中）" };
      }
      const key = normalizeWsJobKey(repoRoot);
      aiResolveJobs.delete(key);
      const state = await getRepoState(repoRoot);
      return {
        ok: true,
        restored,
        message: `已恢复 ${restored} 个文件的原始冲突标记，可切换模型重解或手动选择`,
        state
      };
    } catch (err) {
      return { ok: false, error: err?.message || "恢复冲突失败" };
    }
  }, "POST");
}

// src/server/routes/worktree.ts
import { existsSync as existsSync14, mkdirSync as mkdirSync4, readFileSync as readFileSync13, statSync as statSync7, symlinkSync as symlinkSync2, writeFileSync as writeFileSync6 } from "node:fs";
import { basename as basename8, dirname as dirname9, join as join12 } from "node:path";
function registerWorktreeRoutes(app2) {
  app2.api("/api/worktree/create", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const worktrees = await getWorktreesBasic(repoRoot);
      const mainRepoRoot = worktrees[0]?.path || repoRoot;
      const mode = ["new-branch", "existing", "detach"].includes(data.mode) ? data.mode : "new-branch";
      const base = String(data.base || "").trim();
      const newBranch = String(data.newBranch || "").trim();
      const customDir = String(data.dirName || "").trim();
      const fetchFirst = data.fetchFirst !== false;
      const linkDeps = data.linkDeps !== false;
      const carryChanges = Boolean(data.carryChanges);
      if (mode === "new-branch") {
        if (!newBranch) return { ok: false, error: "请输入新分支名称" };
        try {
          await runGit(repoRoot, ["check-ref-format", "--branch", newBranch]);
        } catch {
          return { ok: false, error: `分支名不合法：${newBranch}` };
        }
        const existsLocal = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${newBranch}`]).then(() => true).catch(() => false);
        if (existsLocal) {
          return { ok: false, error: `本地分支 ${newBranch} 已存在，请换个名称或切换到「检出已有分支」模式` };
        }
      } else if (mode === "existing" && !base) {
        return { ok: false, error: "请选择要检出的分支" };
      }
      const slugSource = customDir || (mode === "new-branch" ? newBranch : base || "detach");
      const wtPath = resolveAutoWorktreePath(mainRepoRoot, slugSource);
      const creatingWtKey = wtPathKey(wtPath);
      activeWorktreeCreates.add(creatingWtKey);
      const clearCreatingFlag = () => activeWorktreeCreates.delete(creatingWtKey);
      try {
        const wtParentDir = dirname9(wtPath);
        mkdirSync4(wtParentDir, { recursive: true });
        const preModsName = detectMrModsName(mainRepoRoot, []);
        const depRelDirs = linkDeps ? discoverNodeModulesRelDirs(mainRepoRoot, preModsName, { bypassCache: true }) : [];
        const primaryDepRelDir = depRelDirs[0] ?? null;
        const primaryMainModules = primaryDepRelDir !== null ? resolveNodeModulesPath(mainRepoRoot, primaryDepRelDir) : "";
        const primaryWtModules = primaryDepRelDir !== null ? resolveNodeModulesPath(wtPath, primaryDepRelDir) : "";
        let parallelCloneJob = null;
        if (linkDeps && process.platform !== "win32" && primaryMainModules && existsSync14(primaryMainModules)) {
          parallelCloneJob = {
            cancelled: false,
            promise: stageCloneNodeModules(primaryMainModules, wtParentDir, primaryWtModules)
          };
        }
        const abortParallelClone = () => {
          if (!parallelCloneJob) return;
          parallelCloneJob.cancelled = true;
          parallelCloneJob.promise.then((r) => {
            if (r?.tmpDst) evictDirInBackground(r.tmpDst, wtParentDir);
          }).catch(() => {
          });
          parallelCloneJob = null;
        };
        let isRemoteBaseCache = null;
        const checkIsRemoteBase = async () => {
          if (!base) return false;
          if (isRemoteBaseCache !== null) return isRemoteBaseCache;
          isRemoteBaseCache = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/remotes/${base}`]).then(() => true).catch(() => false);
          return isRemoteBaseCache;
        };
        if (fetchFirst && base) {
          const isRemoteBase = await checkIsRemoteBase();
          if (isRemoteBase) {
            try {
              await fetchRemoteBranch(repoRoot, base);
            } catch (fetchErr) {
              abortParallelClone();
              return { ok: false, error: `拉取最新 ${base} 失败：${fetchErr.message}` };
            }
          }
        }
        let args = [];
        let label = "";
        let autoDetachedTip = "";
        if (mode === "new-branch") {
          args = ["worktree", "add", "--no-track", "-b", newBranch, wtPath];
          if (base) args.push(base);
          label = newBranch;
        } else if (mode === "detach") {
          args = ["worktree", "add", "--detach", wtPath, base || "HEAD"];
          label = `detached @ ${base || "HEAD"}`;
        } else {
          const isRemote = await checkIsRemoteBase();
          if (isRemote) {
            const slashIdx = base.indexOf("/");
            const localName = slashIdx > -1 ? base.slice(slashIdx + 1) : base;
            if (PROTECTED_REMOTE_BRANCHES.has(localName)) {
              args = ["worktree", "add", "--detach", wtPath, base];
              label = `detached @ ${base}`;
              autoDetachedTip = "（受保护分支已自动游离检出最新远端）";
            } else {
              const existsLocal = await runGit(repoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${localName}`]).then(() => true).catch(() => false);
              if (existsLocal) {
                const occupied = worktrees.find((w) => w.branch === localName);
                if (occupied) {
                  abortParallelClone();
                  return { ok: false, error: `分支 ${localName} 已在工作树「${occupied.name}」中检出，请直接切入或使用游离/新建分支模式` };
                }
                await fastForwardLocalBranch(mainRepoRoot, base, localName).catch(() => false);
                args = ["worktree", "add", wtPath, localName];
              } else {
                args = ["worktree", "add", "-b", localName, "--track", wtPath, base];
              }
              label = localName;
            }
          } else {
            const occupied = worktrees.find((w) => w.branch === base);
            if (occupied) {
              abortParallelClone();
              return { ok: false, error: `分支 ${base} 已在工作树「${occupied.name}」中检出，请直接切入或使用游离/新建分支模式` };
            }
            args = ["worktree", "add", wtPath, base];
            label = base;
          }
        }
        let stashedCarry = false;
        if (carryChanges) {
          const curSt = await runGit(repoRoot, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "" }));
          if (curSt.stdout.trim()) {
            const stashRes = await runGit(repoRoot, ["stash", "push", "-u", "-m", `git-branches: carry to ${basename8(wtPath)}`]);
            stashedCarry = !String(stashRes.stdout || "").includes("No local changes");
          }
        }
        const hasMissingReg = worktrees.some((w) => samePath(w.path, wtPath) && !existsSync14(w.path));
        if (hasMissingReg) {
          await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
        }
        try {
          await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", ...args], 6e4);
        } catch (createErr) {
          const msg = String(createErr?.message || "");
          if (!existsSync14(wtPath) && /missing but already registered worktree|already registered worktree/i.test(msg)) {
            await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
            const forceArgs = [args[0], args[1], "-f", ...args.slice(2)];
            try {
              await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", ...forceArgs], 6e4);
            } catch (retryErr) {
              abortParallelClone();
              if (stashedCarry) {
                await runGit(repoRoot, ["stash", "pop"]).catch(() => {
                });
              }
              throw retryErr;
            }
          } else {
            abortParallelClone();
            if (stashedCarry) {
              await runGit(repoRoot, ["stash", "pop"]).catch(() => {
              });
            }
            throw createErr;
          }
        }
        const triggerTaskPlan = Boolean(data.triggerTaskPlan);
        const shouldOpenSession = data.openSession !== false && !isOrcaHost();
        const earlySessionPromise = shouldOpenSession && !triggerTaskPlan ? ensureConversationForWorkspace(wtPath, label, false, {
          mainRepoName: basename8(mainRepoRoot),
          isMain: false,
          isConflict: false
        }).catch(() => null) : null;
        await initWorktreeSubmodules(mainRepoRoot, wtPath).catch(() => {
        });
        let depsRes = { count: 0, mode: "", cloningInBackground: false };
        if (linkDeps) {
          const modsName = preModsName;
          ensureExcludeNodeModules(mainRepoRoot, modsName);
          const linkType = process.platform === "win32" ? "junction" : "dir";
          const remainingRelDirs = depRelDirs.slice(1);
          const applyStagedPrimary = async (staged) => {
            if (!staged || parallelCloneJob?.cancelled || !existsSync14(wtPath) || primaryDepRelDir === null) {
              if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
              return { ok: false, mode: "" };
            }
            const wtBaseDir = primaryDepRelDir ? join12(wtPath, primaryDepRelDir) : wtPath;
            if (!existsSync14(wtBaseDir)) {
              if (staged?.tmpDst) evictDirInBackground(staged.tmpDst, wtParentDir);
              return { ok: false, mode: "" };
            }
            if (staged.ok && staged.tmpDst && !pathEntryExists(primaryWtModules)) {
              try {
                await renameWithRetry(staged.tmpDst, primaryWtModules);
                return { ok: true, mode: staged.mode };
              } catch {
                evictDirInBackground(staged.tmpDst, wtParentDir);
              }
            }
            if (!pathEntryExists(primaryWtModules) && primaryMainModules && existsSync14(primaryMainModules)) {
              try {
                symlinkSync2(primaryMainModules, primaryWtModules, linkType);
                return { ok: true, mode: "symlink" };
              } catch {
              }
            }
            return { ok: false, mode: "" };
          };
          const cloneRemainingDeps = async (jobRef = null) => {
            for (const relDir of remainingRelDirs) {
              if (jobRef?.cancelled) break;
              const srcNm = resolveNodeModulesPath(mainRepoRoot, relDir);
              const dstBase = relDir ? join12(wtPath, relDir) : wtPath;
              const dstNm = resolveNodeModulesPath(wtPath, relDir);
              if (existsSync14(srcNm) && existsSync14(dstBase)) {
                const subRes = await cloneSingleNodeModules(srcNm, dstNm);
                if (subRes.ok) {
                  depsRes.count += 1;
                  if (!depsRes.mode) depsRes.mode = subRes.mode;
                }
              }
            }
          };
          if (process.platform === "win32") {
            const winRes = await linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { preferSymlink: true });
            depsRes.count = winRes.count;
            depsRes.mode = winRes.mode;
          } else {
            if (!parallelCloneJob && primaryMainModules && existsSync14(primaryMainModules)) {
              parallelCloneJob = {
                cancelled: false,
                promise: stageCloneNodeModules(primaryMainModules, wtParentDir, primaryWtModules)
              };
            }
            if (parallelCloneJob) {
              const raceRes = await Promise.race([
                parallelCloneJob.promise.then((staged) => ({ done: true, staged })),
                new Promise((r) => setTimeout(() => r({ done: false }), 1500))
              ]);
              if (raceRes.done) {
                const applied = await applyStagedPrimary(raceRes.staged);
                if (applied.ok) {
                  depsRes.count += 1;
                  depsRes.mode = applied.mode;
                }
              } else {
                const jobRef = parallelCloneJob;
                const key = wtPathKey(wtPath);
                activeDepsClones.set(key, jobRef);
                depsRes.cloningInBackground = true;
                jobRef.promise.then(async (staged) => {
                  await applyStagedPrimary(staged);
                  await cloneRemainingDeps(jobRef);
                }).catch(() => {
                }).finally(() => {
                  if (activeDepsClones.get(key) === jobRef) activeDepsClones.delete(key);
                });
              }
            }
            if (!depsRes.cloningInBackground && remainingRelDirs.length) {
              await cloneRemainingDeps();
            }
          }
        }
        syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath);
        let carryTip = "";
        if (stashedCarry) {
          try {
            await runGit(wtPath, ["stash", "pop"]);
            carryTip = " · 已带入改动";
          } catch {
            carryTip = "（改动恢复有冲突，请检查）";
          }
        }
        const createdBranch = mode !== "detach" && !autoDetachedTip && label && !label.startsWith("detached @") ? label : "";
        let ztBoundTip = "";
        const incomingItems = Array.isArray(data.zentaoItems) && data.zentaoItems.length ? data.zentaoItems : data.zentaoItem && typeof data.zentaoItem === "object" ? [data.zentaoItem] : [];
        if (createdBranch && incomingItems.length) {
          const boundItems = await saveBranchZentaoBindings({
            mainRepoRoot,
            branch: createdBranch,
            worktreePath: wtPath,
            items: incomingItems
          }).catch(() => []);
          if (boundItems.length === 1) {
            ztBoundTip = ` · 绑定 ${boundItems[0].displayId || `#${boundItems[0].id}`}`;
          } else if (boundItems.length > 1) {
            ztBoundTip = ` · 绑定 ${boundItems[0].displayId || `#${boundItems[0].id}`} 等 ${boundItems.length} 项`;
          }
        }
        let sessionInfo = null;
        const planExtraContext = String(data.planExtraContext || "").trim().slice(0, 12e3);
        const planExtraDocs = Array.isArray(data.planExtraDocs) ? data.planExtraDocs.slice(0, 8) : [];
        if (earlySessionPromise) {
          sessionInfo = await earlySessionPromise;
        } else if (shouldOpenSession) {
          sessionInfo = await ensureConversationForWorkspace(wtPath, label, false, {
            mainRepoName: basename8(mainRepoRoot),
            isMain: false,
            isConflict: false,
            resolveInitialPrompt: triggerTaskPlan && createdBranch ? () => resolveZentaoPromptForBranch(mainRepoRoot, createdBranch, wtPath, "", planExtraContext, planExtraDocs) : void 0
          }).catch(() => null);
        }
        clearCreatingFlag();
        const willSwitchSession = Boolean(shouldOpenSession && sessionInfo?.conversationId);
        const state = willSwitchSession ? null : await getRepoState(repoRoot, "", { reuseOtherCache: true });
        const wtName = basename8(wtPath);
        const labelTip = label && label !== wtName ? ` (${label})` : "";
        const depsTip = depsRes.cloningInBackground ? " · 后台克隆依赖" : depsRes.count > 0 ? depsRes.mode === "symlink" ? " · 已共享依赖" : " · 已克隆依赖" : "";
        const ztPromptTip = sessionInfo?.zentaoPrompted ? " · 已触发计划" : "";
        return {
          ok: true,
          message: `已创建工作树 ${wtName}${labelTip}${ztBoundTip}${depsTip}${autoDetachedTip}${carryTip}${ztPromptTip}`,
          worktreePath: wtPath,
          branch: createdBranch || "",
          projectId: sessionInfo?.projectId || "",
          conversationId: sessionInfo?.conversationId || "",
          state
        };
      } finally {
        clearCreatingFlag();
      }
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/read-doc-file", async (data) => {
    try {
      const rawPaths = Array.isArray(data?.paths) ? data.paths : data?.path ? [data.path] : [];
      const docs = [];
      for (const raw of rawPaths.slice(0, 8)) {
        const s = String(raw || "").trim().replace(/^["']|["']$/g, "");
        if (!s) continue;
        const abs = stripWinLongPrefix(uriToPath(s));
        const fp = fsPath(abs);
        if (!abs || !existsSync14(fp)) continue;
        const st = statSync7(fp);
        if (!st.isFile()) continue;
        const name = basename8(abs);
        if (st.size > 512 * 1024) {
          docs.push({ name, path: abs, size: st.size, content: "", isBinary: true });
          continue;
        }
        const buf = readFileSync13(fp);
        const isBinary = buf.subarray(0, Math.min(buf.length, 4096)).includes(0);
        if (isBinary) {
          docs.push({ name, path: abs, size: st.size, content: "", isBinary: true });
        } else {
          const text = buf.toString("utf-8").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
          docs.push({
            name,
            path: abs,
            size: st.size,
            content: text.slice(0, 24e3),
            truncated: text.length > 24e3,
            isBinary: false
          });
        }
      }
      return { ok: true, docs };
    } catch (err) {
      return { ok: false, error: err?.message || "读取本地文档失败" };
    }
  }, "POST");
  app2.api("/api/worktree/remove", async (data) => {
    try {
      const wtPath = String(data.worktreePath || "").trim();
      const repoRoot = await resolveRepoRoot(data.workspace || wtPath);
      const worktrees = await getWorktreesState(repoRoot);
      const mainRepoRoot = worktrees[0]?.path || repoRoot;
      const force = Boolean(data.force);
      const deleteBranch = Boolean(data.deleteBranch);
      const deleteRemote = Boolean(data.deleteRemote);
      const branch = String(data.branch || "").trim();
      if (!wtPath) return { ok: false, error: "未指定要移除的工作树路径" };
      if (samePath(wtPath, mainRepoRoot)) {
        return { ok: false, error: "不允许移除主工作区" };
      }
      const targetWtInfo = worktrees.find((w) => samePath(w.path, wtPath));
      const effectiveBranch = branch || targetWtInfo?.branch || "";
      if (deleteRemote && effectiveBranch && PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
        return { ok: false, error: `受保护分支 ${effectiveBranch} 不允许删除远端分支` };
      }
      let isMergedToMainOrHead = Boolean(targetWtInfo?.isMergedToMain);
      if ((deleteBranch || deleteRemote) && effectiveBranch && !PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
        if (!isMergedToMainOrHead) {
          const mainBase = await detectMainBaseRef(mainRepoRoot).catch(() => ({ ref: "" }));
          if (mainBase.ref) {
            isMergedToMainOrHead = await runGit(mainRepoRoot, ["merge-base", "--is-ancestor", effectiveBranch, mainBase.ref]).then(() => true).catch(() => false);
          }
          if (!isMergedToMainOrHead) {
            isMergedToMainOrHead = await runGit(mainRepoRoot, ["merge-base", "--is-ancestor", effectiveBranch, "HEAD"]).then(() => true).catch(() => false);
          }
        }
        if (!force) {
          const unpushed = targetWtInfo?.unpushedCount || 0;
          if (unpushed > 0) {
            return {
              ok: false,
              needForce: true,
              reason: "unpushed",
              error: `分支 ${effectiveBranch} 仍有 ${unpushed} 个未推送提交，为防止丢代码已拦截，请先推送或点击「强制移除」`
            };
          }
          if (!isMergedToMainOrHead) {
            return {
              ok: false,
              needForce: true,
              reason: "unmerged",
              error: `分支 ${effectiveBranch} 尚未合入主干，直接删除可能丢失提交，请确认后点击「强移+强删本地」`
            };
          }
        }
      }
      let lockedTip = "";
      const modsName = detectMrModsName(mainRepoRoot, []);
      if (existsSync14(wtPath)) {
        const rmDepDirs = discoverNodeModulesRelDirs(mainRepoRoot, modsName);
        if ((rmDepDirs.length ? rmDepDirs : [""]).some((d) => pathEntryExists(resolveNodeModulesPath(wtPath, d)))) {
          ensureExcludeNodeModules(mainRepoRoot, modsName);
        }
        const subPaths = await getSubmodulePaths(mainRepoRoot);
        if (!force) {
          const wtStatus = await runGit(wtPath, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "" }));
          const subDirty = await Promise.all(
            subPaths.map(async (sp) => {
              const p = join12(wtPath, sp);
              if (!existsSync14(join12(p, ".git"))) return false;
              const s = await runGit(p, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "" }));
              return Boolean(s.stdout.trim());
            })
          );
          if (wtStatus.stdout.trim() || subDirty.some(Boolean)) {
            return {
              ok: false,
              needForce: true,
              reason: "dirty",
              error: "working tree contains modified or untracked files, use --force to delete it"
            };
          }
        }
        const rmRes = await removeWorktreeFast(mainRepoRoot, wtPath, modsName, subPaths, force);
        if (rmRes) deleteWorktreeNote(wtPath);
        if (rmRes?.partialDirLocked) {
          lockedTip = "（目录被占用，关终端后可清理）";
        }
      } else {
        await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
      }
      worktreeOtherCache.delete(wtPathKey(wtPath));
      const wtName = basename8(wtPath);
      let deletedLocal = false;
      let deletedRemote = false;
      let extraNote = "";
      if ((deleteBranch || deleteRemote) && effectiveBranch && !PROTECTED_REMOTE_BRANCHES.has(effectiveBranch)) {
        const hasLocalBranch = await runGit(mainRepoRoot, ["show-ref", "--verify", "--quiet", `refs/heads/${effectiveBranch}`]).then(() => true).catch(() => false);
        if (hasLocalBranch) {
          try {
            await runGit(mainRepoRoot, ["branch", force || isMergedToMainOrHead ? "-D" : "-d", effectiveBranch]);
            deletedLocal = true;
          } catch (bErr) {
            if (!force && /not fully merged/i.test(bErr.message || "")) {
              extraNote += "（本地分支未合入，已保留）";
            } else {
              extraNote += `（删本地分支失败：${bErr.message || "未知错误"}）`;
            }
          }
        }
        if (deleteRemote) {
          try {
            await runGit(mainRepoRoot, ["push", "origin", "--delete", effectiveBranch], 3e4);
            deletedRemote = true;
          } catch (remoteErr) {
            if (/remote ref does not exist/i.test(remoteErr.message || "")) {
              extraNote += "（远端无此分支）";
            } else {
              extraNote += `（删远端分支失败：${remoteErr.message}）`;
            }
          }
        }
      }
      const sameBranchName = effectiveBranch && effectiveBranch.toLowerCase() === wtName.toLowerCase();
      let removeMsg = `已移除工作树 ${wtName}`;
      if (deletedLocal && deletedRemote) {
        removeMsg = sameBranchName ? `已移除工作树及本地/远端分支 ${wtName}` : `已移除工作树 ${wtName}，并删本地/远端分支 ${effectiveBranch}`;
      } else if (deletedLocal) {
        removeMsg = sameBranchName ? `已移除工作树及本地分支 ${wtName}` : `已移除工作树 ${wtName}，并删本地分支 ${effectiveBranch}`;
      } else if (deletedRemote) {
        removeMsg = sameBranchName ? `已移除工作树及远端分支 ${wtName}` : `已移除工作树 ${wtName}，并删远端分支 ${effectiveBranch}`;
      }
      const sessionCleanup = isOrcaHost() ? { deletedProjectIds: [], deletedConversationIds: [] } : await deleteWorkspaceProjectAndConversations(wtPath, mainRepoRoot).catch((err) => {
        console.error("[git-branches] cleanup project failed:", err?.message || err);
        return {
          deletedProjectIds: [],
          deletedConversationIds: []
        };
      });
      invalidateWorkspaceSessionCache(wtPath);
      const nextWs = samePath(wtPath, repoRoot) ? mainRepoRoot : repoRoot;
      const state = await getRepoState(nextWs, "", { reuseOtherCache: true });
      return {
        ok: true,
        message: `${removeMsg}${extraNote}${lockedTip}`,
        switchedTo: nextWs,
        mainRepoRoot,
        deletedConversationIds: sessionCleanup.deletedConversationIds,
        state
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/prune", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      await runGit(repoRoot, ["worktree", "prune", "--expire", "now"]);
      const orphanRes = isOrcaHost() ? { removedProjects: 0, removedConversations: 0 } : await pruneOrphanWorktreeProjects().catch(() => ({ removedProjects: 0, removedConversations: 0 }));
      const state = await getRepoState(repoRoot);
      const orphanTip = orphanRes.removedProjects > 0 ? `（含 ${orphanRes.removedProjects} 个残留项目）` : "";
      return { ok: true, message: `已清理失效工作树${orphanTip}`, state };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/clean-merged", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const worktrees = await getWorktreesState(repoRoot);
      const mainRepoRoot = worktrees[0]?.path || repoRoot;
      const modsName = detectMrModsName(mainRepoRoot, []);
      const subPaths = await getSubmodulePaths(mainRepoRoot);
      const candidates = worktrees.filter((w) => !w.isMain && !w.detached && !w.conflictTarget && w.isMergedToMain && w.changesCount === 0 && w.conflictsCount === 0 && !w.isMerging && !(w.unpushedCount > 0));
      if (!candidates.length) {
        const state2 = await getRepoState(repoRoot);
        return { ok: true, message: "没有可清理的已合入工作树", cleanedCount: 0, deletedConversationIds: [], state: state2 };
      }
      let cleanedCount = 0;
      const deletedConversationIds = [];
      for (const wt of candidates) {
        if (existsSync14(wt.path)) {
          const stRes = await runGit(wt.path, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "dirty" }));
          if (stRes.stdout.trim()) continue;
          const subDirty = await Promise.all(
            subPaths.map(async (sp) => {
              const p = join12(wt.path, sp);
              if (!existsSync14(join12(p, ".git"))) return false;
              const s = await runGit(p, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "dirty" }));
              return Boolean(s.stdout.trim());
            })
          );
          if (subDirty.some(Boolean)) continue;
          try {
            await removeWorktreeFast(mainRepoRoot, wt.path, modsName, subPaths, true);
            deleteWorktreeNote(wt.path);
          } catch {
            continue;
          }
        } else {
          await pruneStaleWorktreeRegistration(mainRepoRoot, wt.path);
        }
        if (wt.branch && !PROTECTED_REMOTE_BRANCHES.has(wt.branch)) {
          await runGit(mainRepoRoot, ["branch", "-d", wt.branch]).catch(() => {
          });
        }
        const cleanup = isOrcaHost() ? { deletedProjectIds: [], deletedConversationIds: [] } : await deleteWorkspaceProjectAndConversations(wt.path, mainRepoRoot).catch(() => ({
          deletedProjectIds: [],
          deletedConversationIds: []
        }));
        deletedConversationIds.push(...cleanup.deletedConversationIds);
        cleanedCount += 1;
      }
      const nextWs = candidates.some((w) => samePath(w.path, repoRoot)) ? mainRepoRoot : repoRoot;
      const state = await getRepoState(nextWs);
      return {
        ok: true,
        cleanedCount,
        switchedTo: nextWs,
        mainRepoRoot,
        deletedConversationIds,
        message: cleanedCount > 0 ? `已清理 ${cleanedCount} 个已合入工作树` : "未清理（存在未提交改动）",
        state
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/link-deps", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const worktrees = await getWorktreesBasic(repoRoot);
      const mainRepoRoot = worktrees[0]?.path || repoRoot;
      const wtPath = String(data.worktreePath || "").trim();
      if (!wtPath || !existsSync14(wtPath)) return { ok: false, error: "工作树目录不存在" };
      const modsName = detectMrModsName(mainRepoRoot, []);
      const wtKey = wtPathKey(wtPath);
      if (activeDepsClones.has(wtKey)) {
        return { ok: true, cloningInBackground: true, message: "正在后台克隆依赖，请稍候" };
      }
      const jobRef = { cancelled: false };
      const workPromise = linkSharedNodeModules(mainRepoRoot, wtPath, modsName, { upgradeSymlink: true });
      const raceRes = await Promise.race([
        workPromise.then((depsRes2) => ({ done: true, depsRes: depsRes2 })),
        new Promise((r) => setTimeout(() => r({ done: false }), 1500))
      ]);
      if (!raceRes.done) {
        activeDepsClones.set(wtKey, jobRef);
        workPromise.catch(() => {
        }).finally(() => {
          if (activeDepsClones.get(wtKey) === jobRef) activeDepsClones.delete(wtKey);
        });
        const state2 = await getRepoState(repoRoot);
        return {
          ok: true,
          cloningInBackground: true,
          message: "正在后台克隆依赖…",
          state: state2
        };
      }
      const depsRes = raceRes.depsRes;
      if (depsRes.count === 0 && depsRes.error) {
        return { ok: false, error: depsRes.error };
      }
      const state = await getRepoState(repoRoot);
      let msg = "无需克隆（无依赖或已是实体目录）";
      if (depsRes.count > 0) {
        if (depsRes.mode === "cow") {
          msg = depsRes.upgraded ? "已升级为零拷贝依赖" : "已零拷贝克隆依赖";
        } else if (depsRes.mode === "hardlink") {
          msg = depsRes.upgraded ? "已升级为硬链依赖" : "已硬链克隆依赖";
        } else {
          msg = "已共享主仓库依赖";
        }
      }
      return {
        ok: true,
        mode: depsRes.mode,
        upgraded: depsRes.upgraded,
        message: msg,
        state
      };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/open", async (data) => {
    try {
      const wtPath = String(data.worktreePath || "").trim();
      const target = String(data.target || "finder").trim();
      const ideId = String(data.ideId || "").trim();
      const message = await openWorktreeTarget(wtPath, target, ideId);
      return { ok: true, message };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/worktree/session", async (data) => {
    const startedAt = Date.now();
    try {
      const wtPath = String(data.worktreePath || data.workspace || "").trim();
      if (!wtPath || !existsSync14(wtPath)) {
        return { ok: false, error: "工作树目录不存在" };
      }
      const branch = String(data.branch || "").trim();
      const forceNew = Boolean(data.forceNew);
      const bypassCache = Boolean(data.bypassCache);
      const triggerTaskPlan = Boolean(data.triggerTaskPlan);
      const taskKey = String(data.taskKey || "").trim();
      const promptOnly = Boolean(data.promptOnly);
      const hintedMain = String(data.mainRepoRoot || "").trim();
      let mainRepoRoot = hintedMain && existsSync14(hintedMain) ? hintedMain : inferMainRepoFromWorktreePath(wtPath);
      if (!mainRepoRoot) {
        const worktrees = await getWorktreesBasic(wtPath).catch(() => []);
        mainRepoRoot = worktrees[0]?.path || wtPath;
      }
      const isMain = typeof data.isMain === "boolean" ? data.isMain : samePath(wtPath, mainRepoRoot);
      const cMeta = isMain ? null : await readWorktreeConflictMeta(wtPath).catch(() => null);
      let effectiveBranch = branch;
      if (!effectiveBranch) {
        const head = await readHeadAndGitDir(wtPath).catch(() => null);
        if (head?.currentBranch && head.currentBranch !== "HEAD") {
          effectiveBranch = head.currentBranch;
        }
      }
      if (promptOnly) {
        const promptMeta = triggerTaskPlan && effectiveBranch ? await resolveZentaoPromptForBranch(mainRepoRoot, effectiveBranch, wtPath, taskKey) : null;
        if (!promptMeta?.prompt) {
          return { ok: false, error: "未能生成该任务的计划提示词（任务可能已完成或状态已变更）", timingMs: Date.now() - startedAt };
        }
        return {
          ok: true,
          prompt: promptMeta.prompt,
          title: promptMeta.title,
          item: promptMeta.item,
          timingMs: Date.now() - startedAt
        };
      }
      if (isOrcaHost()) {
        const mode = forceNew || triggerTaskPlan ? "new-thread" : "open";
        const planExtraContext = String(data.planExtraContext || "").trim().slice(0, 12e3);
        const planExtraDocs = Array.isArray(data.planExtraDocs) ? data.planExtraDocs.slice(0, 8) : [];
        let planPrompt = "";
        if (triggerTaskPlan && effectiveBranch && !cMeta) {
          try {
            const promptMeta = await resolveZentaoPromptForBranch(
              mainRepoRoot,
              effectiveBranch,
              wtPath,
              taskKey,
              planExtraContext,
              planExtraDocs
            );
            if (promptMeta?.prompt) planPrompt = promptMeta.prompt;
          } catch {
          }
        }
        const attached = await orcaAttachWorktree({
          worktreePath: wtPath,
          mainRepoRoot,
          mode,
          prompt: planPrompt,
          conflict: Boolean(cMeta)
        }).catch((err) => ({ ok: false, linked: false, workspaceId: "", error: err?.message || String(err) }));
        return {
          ok: true,
          conversationId: "",
          workspaceId: attached.workspaceId || "",
          orcaLinked: Boolean(attached.linked),
          timingMs: Date.now() - startedAt,
          message: attached.ok && attached.linked ? mode === "new-thread" ? "已在 SevMind 对应分支中新建会话" : "已切入 SevMind 对应分支树工作区" : "已切换工作区（未匹配到 SevMind 项目，仅切换本面板视图）"
        };
      }
      const info = await ensureConversationForWorkspace(wtPath, effectiveBranch, forceNew, {
        mainRepoName: basename8(mainRepoRoot),
        isMain,
        isConflict: Boolean(cMeta),
        bypassCache,
        resolveInitialPrompt: triggerTaskPlan && !cMeta && effectiveBranch ? () => resolveZentaoPromptForBranch(mainRepoRoot, effectiveBranch, wtPath, taskKey) : void 0
      });
      const sessionMsg = info.zentaoPrompted && info.zentaoItem ? `已创建新会话并触发 ${info.zentaoItem.displayId || `#${info.zentaoItem.id}`} 任务计划…` : info.created ? "已为该工作树创建新会话窗口" : "已切换到该工作树的会话窗口";
      return {
        ok: true,
        ...info,
        timingMs: Date.now() - startedAt,
        message: sessionMsg
      };
    } catch (err) {
      return { ok: false, error: err.message, timingMs: Date.now() - startedAt };
    }
  }, "POST");
  app2.api("/api/worktree/fix-bug", async (data) => {
    const startedAt = Date.now();
    try {
      const wtPath = String(data.worktreePath || data.workspace || "").trim();
      const bugs = Array.isArray(data.bugs) ? data.bugs : data.bug ? [data.bug] : [];
      if (!bugs.length) {
        return { ok: false, error: "未指定要修复的缺陷" };
      }
      const branch = String(data.branch || "").trim();
      const taskBinding = data.taskBinding || null;
      const promptOnly = Boolean(data.promptOnly);
      let effectiveBranch = branch;
      if (!effectiveBranch && wtPath && existsSync14(wtPath)) {
        const head = await readHeadAndGitDir(wtPath).catch(() => null);
        if (head?.currentBranch && head.currentBranch !== "HEAD") {
          effectiveBranch = head.currentBranch;
        }
      }
      let effectiveBugs = bugs;
      const tsCfg = readTaskSourceConfig();
      if (tsCfg.provider === "devcollab" && tsCfg.devcollab?.baseUrl && tsCfg.devcollab?.token) {
        const startedMap = /* @__PURE__ */ new Map();
        await runWithConcurrency(bugs, 4, async (bug) => {
          const bugId = String(bug?.id || "").trim();
          if (!bugId) return;
          const startRes = await startDevCollabItem(
            tsCfg.devcollab,
            { ...bug, type: "bug" },
            "开始修复缺陷",
            { workspace: wtPath, branch: effectiveBranch }
          ).catch(() => null);
          if (startRes?.ok && startRes.patchedFields) {
            startedMap.set(bugId, startRes.patchedFields);
          }
        });
        if (startedMap.size > 0) {
          effectiveBugs = bugs.map((bug) => {
            const patched = startedMap.get(String(bug?.id || "").trim());
            return patched ? { ...bug, ...patched } : bug;
          });
        }
      }
      const hintedMain = String(data.mainRepoRoot || "").trim();
      let mainRepoRoot = hintedMain && existsSync14(hintedMain) ? hintedMain : wtPath && existsSync14(wtPath) ? inferMainRepoFromWorktreePath(wtPath) : "";
      if (!mainRepoRoot && wtPath && existsSync14(wtPath)) {
        const worktrees = await getWorktreesBasic(wtPath).catch(() => []);
        mainRepoRoot = worktrees[0]?.path || wtPath;
      }
      const freshBindings = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : void 0;
      const built = buildDevCollabFixBugPrompt({
        bugs: effectiveBugs,
        branch: effectiveBranch,
        worktreePath: wtPath,
        taskBinding
      });
      if (promptOnly) {
        return {
          ok: true,
          title: built.title,
          prompt: built.prompt,
          codes: built.codes,
          bindings: freshBindings,
          timingMs: Date.now() - startedAt
        };
      }
      if (!wtPath || !existsSync14(wtPath)) {
        return { ok: false, error: "工作树目录不存在" };
      }
      if (isOrcaHost()) {
        const codeLabel2 = built.codes.join("、");
        return {
          ok: true,
          title: built.title,
          prompt: built.prompt,
          codes: built.codes,
          bindings: freshBindings,
          timingMs: Date.now() - startedAt,
          message: `已生成 ${codeLabel2} 缺陷修复指令`
        };
      }
      const isMain = typeof data.isMain === "boolean" ? data.isMain : samePath(wtPath, mainRepoRoot);
      const info = await ensureConversationForWorkspace(wtPath, effectiveBranch, true, {
        mainRepoName: basename8(mainRepoRoot),
        isMain,
        isConflict: false,
        bypassCache: true,
        resolveInitialPrompt: async () => ({
          title: built.title,
          prompt: built.prompt,
          item: effectiveBugs[0]
        })
      });
      const codeLabel = built.codes.join("、");
      return {
        ok: true,
        ...info,
        codes: built.codes,
        prompt: built.prompt,
        bindings: freshBindings,
        timingMs: Date.now() - startedAt,
        message: `已为该工作树新建会话并触发 ${codeLabel} 缺陷修复${built.skillName ? `（${built.skillName}）` : ""}`
      };
    } catch (err) {
      return { ok: false, error: err.message, timingMs: Date.now() - startedAt };
    }
  }, "POST");
  app2.api("/api/worktree/conflict-resolve", async (data) => {
    const startedAt = Date.now();
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const targetEnv = String(data.targetEnv || "uat").trim();
      if (!targetEnv || !/^[a-zA-Z0-9._/-]+$/.test(targetEnv)) {
        return { ok: false, error: "无效的目标环境分支名" };
      }
      const inputSourceBranch = String(data.sourceBranch || "").trim();
      const [worktrees, headInfo] = await Promise.all([
        getWorktreesBasic(repoRoot),
        inputSourceBranch ? Promise.resolve(null) : readHeadAndGitDir(repoRoot)
      ]);
      const mainRepoRoot = worktrees[0]?.path || repoRoot;
      const sourceBranch = inputSourceBranch || String(headInfo?.currentBranch || "").trim();
      if (!sourceBranch) {
        return { ok: false, error: "当前处于 detached HEAD，无法确定要合并的源分支" };
      }
      if (sourceBranch === targetEnv) {
        return { ok: false, error: `源分支与目标环境分支相同（${targetEnv}）` };
      }
      const slug = `resolve-${sanitizeSlug(targetEnv)}-${sanitizeSlug(sourceBranch).slice(0, 24)}`;
      const wtPath = resolveAutoWorktreePath(mainRepoRoot, slug);
      const existingWt = worktrees.find((w) => samePath(w.path, wtPath));
      if (existingWt && existsSync14(wtPath)) {
        const title2 = `解冲突 ${sourceBranch} → ${targetEnv}`;
        const [gd, sessionInfo2] = await Promise.all([
          resolveWorktreeGitDir(wtPath).catch(() => ""),
          data.openSession !== false && !isOrcaHost() ? ensureConversationForWorkspace(wtPath, title2, false, {
            mainRepoName: basename8(mainRepoRoot),
            isMain: false,
            isConflict: true
          }).catch(() => null) : Promise.resolve(null)
        ]);
        const hasConflicts2 = Boolean(gd && existsSync14(join12(gd, "MERGE_HEAD")));
        return {
          ok: true,
          reused: true,
          hasConflicts: hasConflicts2,
          worktreePath: wtPath,
          projectId: sessionInfo2?.projectId || "",
          conversationId: sessionInfo2?.conversationId || "",
          timingMs: Date.now() - startedAt,
          message: `检测到已有进行中的解冲突工作树 ${basename8(wtPath)}，已直接切入复用`
        };
      }
      const needsPrune = Boolean(
        existingWt && !existsSync14(wtPath) || worktrees.some((w) => w.prunable || w.path && !existsSync14(w.path))
      );
      const wtParentDir = dirname9(wtPath);
      mkdirSync4(wtParentDir, { recursive: true });
      await Promise.all([
        fetchRemoteBranch(mainRepoRoot, `origin/${targetEnv}`),
        needsPrune ? pruneStaleWorktreeRegistration(mainRepoRoot, wtPath).catch(() => {
        }) : Promise.resolve()
      ]);
      try {
        await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", "worktree", "add", "--detach", wtPath, `origin/${targetEnv}`], 6e4);
      } catch (addErr) {
        const msg = String(addErr?.message || "");
        if (!existsSync14(wtPath) && /missing but already registered worktree|already registered worktree/i.test(msg)) {
          await pruneStaleWorktreeRegistration(mainRepoRoot, wtPath);
          await runGit(mainRepoRoot, [...NO_HOOKS_ARGS, "-c", "checkout.workers=0", "worktree", "add", "-f", "--detach", wtPath, `origin/${targetEnv}`], 6e4);
        } else {
          throw addErr;
        }
      }
      ensureExcludeNodeModules(mainRepoRoot, "");
      const mainRootModules = join12(mainRepoRoot, "node_modules");
      const wtRootModules = join12(wtPath, "node_modules");
      if (existsSync14(mainRootModules) && !pathEntryExists(wtRootModules)) {
        try {
          symlinkSync2(mainRootModules, wtRootModules, process.platform === "win32" ? "junction" : "dir");
        } catch {
        }
      }
      syncLocalEnvAndAiConfigs(mainRepoRoot, wtPath);
      await writeWorktreeConflictMeta(wtPath, {
        targetEnv,
        sourceBranch,
        sourceWorkspace: repoRoot,
        createdAt: (/* @__PURE__ */ new Date()).toISOString()
      });
      const title = `解冲突 ${sourceBranch} → ${targetEnv}`;
      const mergeTask = (async () => {
        try {
          await runGit(wtPath, [...NO_HOOKS_ARGS, "merge", "--no-edit", "-m", `Merge branch '${sourceBranch}' into ${targetEnv}`, sourceBranch], 6e4);
          return false;
        } catch {
          const gd = await resolveWorktreeGitDir(wtPath);
          if (gd && existsSync14(join12(gd, "MERGE_HEAD"))) {
            try {
              const msgPath = join12(gd, "MERGE_MSG");
              if (existsSync14(msgPath)) {
                const rawMsg = readFileSync13(msgPath, "utf-8");
                const updatedMsg = rawMsg.replace(/^Merge branch .+$/m, `Merge branch '${sourceBranch}' into ${targetEnv}`);
                writeFileSync6(msgPath, updatedMsg, "utf-8");
              }
            } catch {
            }
            return true;
          }
          return false;
        }
      })();
      const sessionTask = data.openSession !== false && !isOrcaHost() ? ensureConversationForWorkspace(wtPath, title, false, {
        mainRepoName: basename8(mainRepoRoot),
        isMain: false,
        isConflict: true
      }).catch(() => null) : Promise.resolve(null);
      const [hasConflicts, sessionInfo] = await Promise.all([mergeTask, sessionTask]);
      return {
        ok: true,
        hasConflicts,
        worktreePath: wtPath,
        projectId: sessionInfo?.projectId || "",
        conversationId: sessionInfo?.conversationId || "",
        timingMs: Date.now() - startedAt,
        message: hasConflicts ? `已拉起解冲突工作树（检测到冲突，请在新会话点「AI 解决冲突」后推送至 ${targetEnv}）` : `合并 ${sourceBranch} 到最新 origin/${targetEnv} 无冲突，可直接点击「推送至 ${targetEnv} 并销毁」`
      };
    } catch (err) {
      return { ok: false, error: err.message, timingMs: Date.now() - startedAt };
    }
  }, "POST");
  app2.api("/api/worktree/conflict-finish", async (data) => {
    let activeWtPath = "";
    let activeTargetEnv = "";
    let lockKey = "";
    try {
      const wtPath = String(data.worktreePath || data.workspace || "").trim();
      if (!wtPath || !existsSync14(wtPath)) {
        return { ok: false, error: "解冲突工作树目录不存在" };
      }
      const meta = await readWorktreeConflictMeta(wtPath);
      const targetEnv = String(data.targetEnv || meta?.targetEnv || "").trim();
      if (!targetEnv) {
        return { ok: false, error: "未识别到目标环境分支" };
      }
      lockKey = wtPathKey(wtPath);
      if (activeConflictFinishes.has(lockKey)) {
        return { ok: false, error: `目标分支 ${targetEnv} 正在合并推送中，请勿重复操作` };
      }
      activeConflictFinishes.add(lockKey);
      activeWtPath = wtPath;
      activeTargetEnv = targetEnv;
      const sourceBranch = String(meta?.sourceBranch || "").trim();
      const gd = await resolveWorktreeGitDir(wtPath);
      let committedMerge = false;
      if (gd && existsSync14(join12(gd, "MERGE_HEAD"))) {
        setConflictFinishEvent(wtPath, targetEnv, {
          sourceBranch,
          phase: "committing",
          detail: `正在暂存并完成 ${targetEnv} 合并提交，随后推送并销毁临时工作树…`
        }, true);
        const { stdout: unmergedOut } = await runGit(wtPath, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        const unmergedList = unmergedOut.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        const stillConflicted = unmergedList.filter((rel) => fileHasConflictMarkers(join12(wtPath, rel)));
        if (stillConflicted.length) {
          const errMsg = `仍有 ${stillConflicted.length} 个文件存在未解决的冲突标记（${stillConflicted[0]}），请先解决后再完成合并`;
          setConflictFinishEvent(wtPath, targetEnv, { phase: "error", detail: errMsg, error: errMsg });
          return { ok: false, error: errMsg };
        }
        await stageAllExcludingSubmodules(wtPath);
        const customMsg = String(data.message || "").trim();
        const mergeMsgPath = join12(gd, "MERGE_MSG");
        const hasMergeMsg = existsSync14(mergeMsgPath) && Boolean(readFileSync13(mergeMsgPath, "utf-8").trim());
        const commitArgs = customMsg ? ["commit", "-m", customMsg] : hasMergeMsg ? ["commit", "--no-edit"] : ["commit", "-m", `Merge branch into ${targetEnv}`];
        await runGit(wtPath, commitArgs, 6e4);
        committedMerge = true;
      } else {
        setConflictFinishEvent(wtPath, targetEnv, {
          sourceBranch,
          phase: "pushing",
          detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`
        }, true);
      }
      const stRes = await runGit(wtPath, ["status", "--porcelain=v1"]).catch(() => ({ stdout: "" }));
      if (stRes.stdout.trim()) {
        const errMsg = committedMerge ? "已完成合并提交，但工作树仍有其他未提交更改，请先提交或清理后再推送" : "工作树存在未提交更改，请先提交或清理后再推送";
        setConflictFinishEvent(wtPath, targetEnv, { phase: "error", detail: errMsg, error: errMsg });
        const state = committedMerge ? await getRepoState(wtPath).catch(() => null) : null;
        return {
          ok: false,
          error: errMsg,
          ...state ? { state } : {}
        };
      }
      setConflictFinishEvent(wtPath, targetEnv, {
        phase: "pushing",
        detail: `正在推送并合入 origin/${targetEnv}，完成后自动销毁临时工作树并切回 MR 面板…`
      });
      const pushRes = await pushConflictWorktreeWithMrFallback(wtPath, targetEnv);
      const isMrFallbackOnly = Boolean(pushRes.usedMrFallback && !pushRes.mrMerged);
      setConflictFinishEvent(wtPath, targetEnv, {
        phase: "cleaning",
        detail: isMrFallbackOnly ? `已推送至临时分支 ${pushRes.tempBranch}，正在销毁临时工作树并切回主仓…` : `已合入 origin/${targetEnv}，正在销毁临时工作树并切回 MR 面板…`,
        mrUrl: pushRes.mrUrl || "",
        mrCreated: Boolean(pushRes.mrCreated),
        tempBranch: pushRes.tempBranch || ""
      });
      const buildFinalMsg = (hasCleaned) => pushRes.alreadyMerged ? `提交已在 origin/${targetEnv} 中${hasCleaned ? "，已销毁工作树" : ""}` : pushRes.usedMrFallback ? pushRes.mrMerged ? `已自动建 MR 合入 ${targetEnv}${hasCleaned ? " 并销毁工作树" : ""}` : `已推送至 ${pushRes.tempBranch}${hasCleaned ? " 并销毁工作树" : ""}，请在 GitLab 完成 MR → ${targetEnv}` : `已合入 origin/${targetEnv}${hasCleaned ? " 并销毁工作树" : ""}`;
      const cleaned = await cleanupConflictWorktreeAfterMerge(wtPath, {
        tempBranch: pushRes.tempBranch || "",
        deleteRemoteTemp: Boolean(!pushRes.usedMrFallback || pushRes.mrMerged),
        fetchPruneInBackground: Boolean(pushRes.needsBackgroundFetchPrune),
        canSwitchConversation: Boolean(data.canSwitchConversation),
        currentConversationId: String(data.currentConversationId || "").trim(),
        beforeSessionSwitch: (mainRoot) => setConflictFinishEvent(mainRoot || wtPath, targetEnv, {
          phase: isMrFallbackOnly ? "mr_fallback" : "done",
          detail: buildFinalMsg(true),
          mrUrl: pushRes.mrUrl || "",
          mrCreated: Boolean(pushRes.mrCreated),
          tempBranch: pushRes.tempBranch || "",
          error: pushRes.mrError || ""
        })
      });
      if (!cleaned && pushRes.needsBackgroundFetchPrune) {
        const fetchCwd = inferMainRepoFromWorktreePath(wtPath) || wtPath;
        const t = setTimeout(() => {
          runGit(fetchCwd, ["fetch", "origin", "--prune"], 3e4).catch(() => {
          });
        }, 1500);
        if (typeof t.unref === "function") t.unref();
      }
      if (cleaned) {
        return {
          ok: true,
          usedMrFallback: pushRes.usedMrFallback,
          mrCreated: Boolean(pushRes.mrCreated),
          mrMerged: Boolean(pushRes.mrMerged),
          mrUrl: pushRes.mrUrl || "",
          mrError: pushRes.mrError || "",
          tempBranch: pushRes.tempBranch || "",
          targetEnv,
          finishEventId: cleaned.finishEventId || "",
          returnConversationId: cleaned.returnConversationId || "",
          message: buildFinalMsg(true),
          switchedTo: cleaned.switchedTo,
          mainRepoRoot: cleaned.mainRepoRoot,
          deletedConversationIds: cleaned.deletedConversationIds,
          state: cleaned.state
        };
      }
      const ev = setConflictFinishEvent(wtPath, targetEnv, {
        phase: isMrFallbackOnly ? "mr_fallback" : "done",
        detail: buildFinalMsg(false),
        mrUrl: pushRes.mrUrl || "",
        mrCreated: Boolean(pushRes.mrCreated),
        tempBranch: pushRes.tempBranch || "",
        error: pushRes.mrError || ""
      });
      return {
        ok: true,
        usedMrFallback: pushRes.usedMrFallback,
        mrCreated: Boolean(pushRes.mrCreated),
        mrMerged: Boolean(pushRes.mrMerged),
        mrUrl: pushRes.mrUrl || "",
        tempBranch: pushRes.tempBranch || "",
        targetEnv,
        finishEventId: ev?.id || "",
        message: buildFinalMsg(false)
      };
    } catch (err) {
      const errMsg = formatPushError(err.message, activeTargetEnv);
      if (activeWtPath && activeTargetEnv) {
        setConflictFinishEvent(activeWtPath, activeTargetEnv, {
          phase: "error",
          detail: errMsg,
          error: errMsg
        });
      }
      const state = activeWtPath && existsSync14(activeWtPath) ? await getRepoState(activeWtPath).catch(() => null) : null;
      return {
        ok: false,
        error: errMsg,
        isNewConflict: Boolean(err?.isNewConflict),
        ...state ? { state } : {}
      };
    } finally {
      if (lockKey) {
        activeConflictFinishes.delete(lockKey);
      }
    }
  }, "POST");
  app2.api("/api/worktree/note", async (data) => {
    try {
      const wtPath = uriToPath(String(data.worktreePath || ""));
      if (!wtPath) return { ok: false, error: "缺少工作树路径" };
      const saved = setWorktreeNote(wtPath, String(data.note ?? ""));
      if (!saved.ok) return { ok: false, error: "保存备注失败" };
      const repoRoot = await resolveRepoRoot(data.workspace || wtPath);
      const state = await getRepoState(repoRoot, "", { reuseOtherCache: true });
      return {
        ok: true,
        note: saved.note,
        message: saved.note ? "已保存工作树备注" : "已清空工作树备注",
        state
      };
    } catch (err) {
      return { ok: false, error: err?.message || "保存备注失败" };
    }
  }, "POST");
}

// src/server/routes/mr.ts
import { resolve as resolve12 } from "node:path";
function registerMrRoutes(app2) {
  app2.api("/api/create-mr/start", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const scriptPath = findMrScriptPath(repoRoot);
      if (!scriptPath) {
        return { ok: false, error: "当前仓库未找到 MR 批量脚本" };
      }
      const curState = await getRepoState(repoRoot);
      const pkg = ["root", "mods", "all"].includes(data.pkg) ? data.pkg : "root";
      const modsTarget = String(curState.modsName || "").trim();
      const subs = Array.isArray(curState.submodules) ? curState.submodules : [];
      const modsSub = modsTarget && subs.find((s) => s.name === modsTarget || s.relPath === modsTarget) || subs[0] || null;
      if (pkg !== "root" && modsSub && curState.mainRepoRoot && !/^$/i.test(curState.mainRepoRoot)) {
        await repairSubmoduleOrigin(curState.mainRepoRoot, repoRoot, modsSub.relPath || modsSub.name).catch(() => {
        });
      }
      let sourceBranch = "";
      if (pkg === "root") {
        if (curState.detached || !curState.currentBranch) {
          return { ok: false, error: "当前处于 detached HEAD，无法创建 MR" };
        }
        sourceBranch = curState.currentBranch;
      } else if (pkg === "mods") {
        if (!modsSub || modsSub.detached || !modsSub.currentBranch) {
          return { ok: false, error: "子包当前处于 detached HEAD 或未就绪，无法创建 MR" };
        }
        sourceBranch = modsSub.currentBranch;
      } else {
        if (curState.detached || !curState.currentBranch) {
          return { ok: false, error: "主仓库处于 detached HEAD，无法创建 MR" };
        }
        if (modsSub && (modsSub.detached || !modsSub.currentBranch)) {
          return { ok: false, error: "子包处于 detached HEAD，无法创建 MR" };
        }
        sourceBranch = modsSub && modsSub.currentBranch === curState.currentBranch ? curState.currentBranch : "";
      }
      const targets = Array.isArray(data.targets) ? data.targets.map((t) => String(t).trim()).filter(Boolean) : [];
      if (!targets.length) {
        return { ok: false, error: "请至少选择一个目标分支（如 uat / test）" };
      }
      let cleanupJenkins = null;
      if (data.jenkins) {
        const mainRoot = curState.mainRepoRoot || inferMainRepoFromWorktreePath(repoRoot);
        if (mainRoot) {
          cleanupJenkins = prepareWorktreeJenkinsConfig(mainRoot, repoRoot);
        }
      }
      let job;
      try {
        job = spawnMrJob({
          repoRoot,
          scriptPath,
          pkg,
          sourceBranch,
          targets,
          autoMerge: data.autoMerge !== false,
          toMaster: Boolean(data.toMaster),
          jenkins: Boolean(data.jenkins),
          title: String(data.title || "").trim(),
          onFinish: cleanupJenkins ? (finishedJobId) => {
            const hasOtherActive = Array.from(mrJobs.values()).some(
              (j) => j.id !== finishedJobId && j.running && samePath(j.repoRoot, repoRoot)
            );
            if (!hasOtherActive) cleanupJenkins?.();
          } : void 0
        });
      } catch (spawnErr) {
        cleanupJenkins?.();
        throw spawnErr;
      }
      return { ok: true, jobId: job.id };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
  app2.api("/api/create-mr/status", async (data) => {
    const job = mrJobs.get(String(data.jobId || ""));
    if (!job) return { ok: false, error: "未找到 MR 执行任务" };
    const urlMatches = [...new Set(
      (stripAnsi(job.output).match(/https?:\/\/[^\s"'<>）)]+/g) || []).map((u) => u.replace(/[.,;:!?'"\)\]}。，；：！？、]+$/g, "").replace(/\/+$/, "")).filter(Boolean)
    )].filter((u) => !/\.git(?:[?#]|$)/i.test(u) && !/\/merge_requests\/new(?:[?#]|$)/i.test(u));
    const state = job.running && !job.mrPhaseDone ? null : await getRepoState(job.repoRoot).catch(() => null);
    return {
      ok: true,
      running: job.running,
      mrPhaseDone: Boolean(job.mrPhaseDone),
      inJenkinsPhase: Boolean(job.inJenkinsPhase),
      jenkinsTimedOut: Boolean(job.jenkinsTimedOut),
      jenkinsBuilds: job.inJenkinsPhase ? parseJenkinsBuildsFromJob(job) : [],
      code: job.code,
      output: job.output,
      urls: urlMatches,
      waitingConflictChoice: job.waitingConflictChoice,
      waitingJenkinsChoice: job.waitingJenkinsChoice,
      jenkinsChoices: job.jenkinsChoices,
      pendingPrompt: job.pendingPrompt,
      state
    };
  }, "GET");
  app2.api("/api/create-mr/jenkins-builds", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const builds = getJenkinsBuildsForRepo(repoRoot);
      return { ok: true, builds };
    } catch (err) {
      return { ok: false, error: err.message, builds: [] };
    }
  }, "GET");
  app2.api("/api/create-mr/dismiss-jenkins", async (data) => {
    const jobId = String(data.jobId || "").trim();
    const env = String(data.env || "").trim();
    if (!jobId || !env) return { ok: false, error: "缺少 jobId 或 env" };
    const ok = dismissJenkinsBuild(jobId, env);
    return { ok };
  }, "POST");
  app2.api("/api/create-mr/input", async (data) => {
    const job = mrJobs.get(String(data.jobId || ""));
    if (!job || !job.running || !job.child?.stdin?.writable) {
      return { ok: false, error: "当前任务未处于等待输入状态" };
    }
    const input = String(data.input ?? "");
    clearTimeout(job.promptTimer);
    job.promptTimer = null;
    job.pendingPrompt = "";
    job.waitingConflictChoice = false;
    job.waitingJenkinsChoice = false;
    job.jenkinsChoices = [];
    job.output += `${input || "(回车跳过)"}
`;
    job.child.stdin.write(`${input}
`);
    return { ok: true };
  }, "POST");
  app2.api("/api/create-mr/cancel", async (data) => {
    const job = mrJobs.get(String(data.jobId || ""));
    if (!job) return { ok: false, error: "未找到 MR 执行任务" };
    if (job.running && job.child) {
      try {
        job.child.kill("SIGTERM");
      } catch {
      }
      job.output += "\n[已手动中止 MR 脚本]\n";
      job.running = false;
      job.code = -1;
      clearTimeout(job.promptTimer);
      job.pendingPrompt = "";
      job.waitingConflictChoice = false;
      job.waitingJenkinsChoice = false;
      job.jenkinsChoices = [];
      clearTimeout(job.timer);
    }
    return { ok: true };
  }, "POST");
  app2.api("/api/create-mr/stop-jenkins", async (data) => {
    const job = mrJobs.get(String(data.jobId || ""));
    if (!job) return { ok: false, error: "未找到 MR 执行任务" };
    const env = String(data.env || "").trim();
    const res = await stopJenkinsBuild({
      repoRoot: job.repoRoot,
      scriptPath: job.scriptPath,
      env,
      queueId: String(data.queueId || "").trim(),
      buildNumber: String(data.buildNumber || "").trim()
    });
    if (res.ok) {
      job.output += `
🛑 已请求终止 [${env}] Jenkins 构建${res.target ? ` (${res.target})` : ""}
`;
    }
    return res;
  }, "POST");
  app2.api("/api/mr/conflict-events", async (data) => {
    const ws = String(data.mainRepoRoot || data.workspace || "").trim();
    if (!ws) return { ok: true, events: [] };
    return { ok: true, events: getConflictFinishEvents(ws) };
  }, "GET");
  app2.api("/api/mr/check-status", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const targets = Array.isArray(data.targets) ? data.targets.map((t) => String(t || "").trim()).filter(Boolean) : [];
      if (!targets.length) return { ok: true, envs: {} };
      const localOnly = Boolean(data.localOnly);
      const envs = {};
      const needFetchTargets = [];
      for (const env of targets) {
        const remoteRef = `origin/${env}`;
        const mergedLocal = await runGit(repoRoot, ["merge-base", "--is-ancestor", "HEAD", remoteRef]).then(() => true).catch(() => false);
        if (mergedLocal) {
          envs[env] = { merged: true, hasConflict: false };
        } else {
          needFetchTargets.push(env);
        }
      }
      if (needFetchTargets.length) {
        if (localOnly) {
          for (const env of needFetchTargets) {
            envs[env] = { merged: false, hasConflict: true };
          }
          return { ok: true, envs };
        }
        const commonDirRaw = await runGit(repoRoot, ["rev-parse", "--git-common-dir"]).then((r) => String(r.stdout || "").trim()).catch(() => "");
        const commonDirKey = normalizeWsJobKey(commonDirRaw ? resolve12(repoRoot, commonDirRaw) : repoRoot);
        const fetchKey = `${commonDirKey}::${[...needFetchTargets].sort().join(",")}`;
        let fetchPromise = mrCheckFetchInFlight.get(fetchKey);
        if (!fetchPromise) {
          fetchPromise = runSerializedRepoFetch(
            commonDirKey,
            () => runGit(repoRoot, ["fetch", "origin", ...needFetchTargets], 3e4).catch(() => {
            })
          ).finally(() => {
            if (mrCheckFetchInFlight.get(fetchKey) === fetchPromise) {
              mrCheckFetchInFlight.delete(fetchKey);
            }
          });
          mrCheckFetchInFlight.set(fetchKey, fetchPromise);
        }
        await fetchPromise;
        for (const env of needFetchTargets) {
          const remoteRef = `origin/${env}`;
          const merged = await runGit(repoRoot, ["merge-base", "--is-ancestor", "HEAD", remoteRef]).then(() => true).catch(() => false);
          let hasConflict = !merged;
          if (!merged) {
            hasConflict = await runGit(repoRoot, ["merge-tree", "--write-tree", "HEAD", remoteRef]).then(() => false).catch(() => true);
          }
          envs[env] = { merged, hasConflict };
        }
      }
      return { ok: true, envs };
    } catch (err) {
      return { ok: false, error: err?.message || "检测 MR 状态失败" };
    }
  }, "POST");
  app2.api("/api/mr/close-conflicts", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const urls = Array.isArray(data.urls) ? data.urls : [];
      if (!urls.length) {
        return { ok: false, error: "未提供需要关闭的 MR 链接" };
      }
      const res = await closeGitLabMrsByUrls(repoRoot, urls);
      if (!res.closed.length && res.failed.length) {
        return { ok: false, error: res.failed[0].error || "关闭 MR 失败", ...res };
      }
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }, "POST");
}

// src/server/routes/ai.ts
import { join as join13 } from "node:path";
import { homedir as homedir8 } from "node:os";
function registerAiRoutes(app2) {
  app2.api("/api/ai/models", async () => {
    const models = loadCandidateModelItems();
    const selected = getSelectedAiModel();
    return {
      ok: true,
      mode: get_aiPrefState().mode,
      selectedModel: selected,
      selectedShortName: formatShortModelName(selected),
      lastWorkingModel: get_lastWorkingModel(),
      models
    };
  }, "GET");
  app2.api("/api/ai/config", async () => {
    const c = get_aiPrefState().custom;
    return {
      ok: true,
      mode: get_aiPrefState().mode,
      custom: {
        protocol: c.protocol,
        baseUrl: c.baseUrl,
        hasApiKey: Boolean(c.apiKey),
        apiKeyMasked: maskApiKey(c.apiKey),
        authField: c.authField,
        models: c.models,
        selectedModel: c.selectedModel
      }
    };
  }, "GET");
  app2.api("/api/ai/config", async (data) => {
    try {
      const nextMode = data?.mode === "custom" ? "custom" : "claude-code";
      const prevCustom = get_aiPrefState().custom;
      const incoming = data?.custom && typeof data.custom === "object" ? data.custom : {};
      const clearApiKey = Boolean(incoming.clearApiKey);
      const rawKey = typeof incoming.apiKey === "string" ? incoming.apiKey.trim() : "";
      const finalApiKey = clearApiKey ? "" : rawKey || prevCustom.apiKey;
      const nextCustom = normalizeAiCustomConfig({
        protocol: incoming.protocol ?? prevCustom.protocol,
        baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
        apiKey: finalApiKey,
        authField: incoming.authField ?? prevCustom.authField,
        models: incoming.models ?? prevCustom.models,
        selectedModel: incoming.selectedModel ?? prevCustom.selectedModel
      });
      if (nextMode === "custom") {
        buildCustomEndpointUrl(nextCustom.baseUrl, nextCustom.protocol);
        const list = parseCustomModelList(nextCustom.models);
        if (!list.length) throw new Error("请至少填写一个模型名称");
        if (!nextCustom.selectedModel || !list.includes(nextCustom.selectedModel)) {
          nextCustom.selectedModel = list[0];
        }
      }
      set_aiPrefState({
        ...get_aiPrefState(),
        mode: nextMode,
        custom: nextCustom
      });
      writeAiPrefState(get_aiPrefState());
      set_lastWorkingModel("");
      const models = loadCandidateModelItems();
      const selected = getSelectedAiModel();
      return {
        ok: true,
        mode: get_aiPrefState().mode,
        selectedModel: selected,
        selectedShortName: formatShortModelName(selected),
        models,
        custom: {
          protocol: nextCustom.protocol,
          baseUrl: nextCustom.baseUrl,
          hasApiKey: Boolean(nextCustom.apiKey),
          apiKeyMasked: maskApiKey(nextCustom.apiKey),
          authField: nextCustom.authField,
          models: nextCustom.models,
          selectedModel: nextCustom.selectedModel
        }
      };
    } catch (err) {
      return { ok: false, error: err?.message || "保存 AI 配置失败" };
    }
  }, "POST");
  app2.api("/api/ai/model", async (data) => {
    const model = String(data?.model || "").trim();
    if (!model) return { ok: false, error: "请选择有效的模型" };
    writeAiPrefModel(model);
    return {
      ok: true,
      mode: get_aiPrefState().mode,
      selectedModel: getSelectedAiModel(),
      selectedShortName: formatShortModelName(getSelectedAiModel()),
      models: loadCandidateModelItems()
    };
  }, "POST");
  app2.api("/api/ai/test", async (data) => {
    const started = Date.now();
    const useMode = data?.mode ? data.mode === "custom" ? "custom" : "claude-code" : get_aiPrefState().mode;
    let overrideConfig = null;
    let targetModel = String(data?.model || "").trim();
    if (useMode === "custom") {
      const incoming = data?.custom && typeof data.custom === "object" ? data.custom : {};
      const prevCustom = get_aiPrefState().custom;
      const rawKey = typeof incoming.apiKey === "string" ? incoming.apiKey.trim() : "";
      const mergedCustom = normalizeAiCustomConfig({
        protocol: incoming.protocol ?? prevCustom.protocol,
        baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
        apiKey: incoming.clearApiKey ? "" : rawKey || prevCustom.apiKey,
        authField: incoming.authField ?? prevCustom.authField,
        models: incoming.models ?? prevCustom.models,
        selectedModel: incoming.selectedModel ?? prevCustom.selectedModel
      });
      overrideConfig = { mode: "custom", custom: mergedCustom };
      if (!targetModel) {
        targetModel = mergedCustom.selectedModel || parseCustomModelList(mergedCustom.models)[0] || "";
      }
      if (!targetModel) {
        return { ok: false, error: "请先在自定义配置中填写模型名称" };
      }
    } else {
      overrideConfig = { mode: "claude-code" };
      const ccItems = loadCandidateModelItems("claude-code");
      if (!targetModel || ccItems.length > 0 && !ccItems.some((m) => m.id === targetModel)) {
        targetModel = getSelectedAiModel("claude-code") || "";
      }
      if (!targetModel) {
        return { ok: false, error: "未检测到可用 AI 模型配置（~/.claude/settings.json）" };
      }
    }
    let cwd = homedir8();
    try {
      if (data?.workspace) cwd = await resolveRepoRoot(data.workspace);
    } catch {
    }
    try {
      const reply = await runAiPrompt("请只回复 OK，不要输出其他任何内容。", cwd, 15e3, targetModel, null, overrideConfig);
      const latencyMs = Date.now() - started;
      if (useMode === get_aiPrefState().mode) set_lastWorkingModel(targetModel);
      return {
        ok: true,
        model: targetModel,
        shortName: formatShortModelName(targetModel),
        latencyMs,
        reply: String(reply || "").trim().slice(0, 60)
      };
    } catch (err) {
      return {
        ok: false,
        model: targetModel,
        shortName: formatShortModelName(targetModel),
        latencyMs: Date.now() - started,
        error: err?.message || "模型测试失败"
      };
    }
  }, "POST");
  app2.api("/api/ai/fetch-models", async (data) => {
    try {
      const incoming = data?.custom && typeof data.custom === "object" ? data.custom : {};
      const prevCustom = get_aiPrefState().custom;
      const rawKey = typeof incoming.apiKey === "string" ? incoming.apiKey.trim() : "";
      const mergedCustom = normalizeAiCustomConfig({
        protocol: incoming.protocol ?? prevCustom.protocol,
        baseUrl: incoming.baseUrl ?? prevCustom.baseUrl,
        apiKey: incoming.clearApiKey ? "" : rawKey || prevCustom.apiKey,
        authField: incoming.authField ?? prevCustom.authField,
        models: incoming.models ?? prevCustom.models,
        selectedModel: incoming.selectedModel ?? prevCustom.selectedModel
      });
      const models = await fetchCustomProviderModels(mergedCustom);
      return { ok: true, models };
    } catch (err) {
      return { ok: false, error: err?.message || "获取模型列表失败" };
    }
  }, "POST");
  app2.api("/api/ai-resolve-conflicts", async (data) => {
    try {
      const repoRoot = await resolveRepoRoot(data.workspace);
      const key = normalizeWsJobKey(repoRoot);
      const existing = aiResolveJobs.get(key);
      if (existing && existing.status === "running") {
        return { ok: true, alreadyRunning: true, job: serializeAiJob(existing) };
      }
      const requestedSingle = String(data?.file || "").trim();
      const requestedList = Array.isArray(data?.files) ? data.files.map((f) => String(f || "").trim()).filter(Boolean) : requestedSingle ? [requestedSingle] : [];
      let files = [];
      if (requestedList.length) {
        files = requestedList.filter((f) => fileHasConflictMarkers(join13(repoRoot, f)));
      } else {
        const { stdout } = await runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"]).catch(() => ({ stdout: "" }));
        const rawFiles = stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
        files = rawFiles.filter((f) => fileHasConflictMarkers(join13(repoRoot, f)));
      }
      if (!files.length) {
        return { ok: false, error: requestedList.length ? "所选文件已无冲突标记" : "当前未检测到冲突文件" };
      }
      const model = String(data?.model || getSelectedAiModel() || "").trim();
      if (!model) {
        return { ok: false, noCli: true, error: "未检测到本地 Claude 模型配置" };
      }
      const job = {
        status: "running",
        model,
        shortName: formatShortModelName(model),
        totalFiles: files.length,
        doneFiles: 0,
        currentFile: files[0],
        resolvedFiles: [],
        details: [],
        startedAt: Date.now(),
        finishedAt: 0,
        error: "",
        cancelled: false,
        child: null
      };
      aiResolveJobs.set(key, job);
      (async () => {
        try {
          for (const f of files) {
            if (job.cancelled) {
              job.status = "cancelled";
              job.finishedAt = Date.now();
              return;
            }
            job.currentFile = f;
            const fileRes = await resolveSingleFileWithAi(repoRoot, f, model, (child) => {
              job.child = child;
            });
            job.child = null;
            job.doneFiles += 1;
            job.resolvedFiles.push(f);
            if (fileRes && !fileRes.skipped) {
              job.details.push({
                file: f,
                summary: fileRes.summary || "",
                resolvedBlocks: fileRes.resolvedBlocks || 0,
                blocks: fileRes.blocks || []
              });
            }
          }
          set_lastWorkingModel(model);
          job.status = "done";
          job.currentFile = "";
          job.finishedAt = Date.now();
        } catch (err) {
          job.child = null;
          if (job.cancelled) {
            job.status = "cancelled";
          } else {
            job.status = "error";
            job.error = err?.message || "AI 解决冲突失败";
          }
          job.finishedAt = Date.now();
        }
      })();
      return { ok: true, job: serializeAiJob(job) };
    } catch (err) {
      return { ok: false, error: err?.message || "启动 AI 解决冲突失败" };
    }
  }, "POST");
  app2.api("/api/ai-resolve-status", async (data) => {
    try {
      const rawWs = String(data?.workspace || "").trim();
      let job = rawWs ? aiResolveJobs.get(normalizeWsJobKey(rawWs)) || null : null;
      if (!job && rawWs) {
        const repoRoot = await resolveRepoRoot(rawWs);
        job = aiResolveJobs.get(normalizeWsJobKey(repoRoot)) || null;
      }
      return { ok: true, job: serializeAiJob(job) };
    } catch (err) {
      return { ok: false, error: err?.message || "查询进度失败" };
    }
  }, "GET");
  app2.api("/api/ai-resolve-cancel", async (data) => {
    try {
      const rawWs = String(data?.workspace || "").trim();
      let job = rawWs ? aiResolveJobs.get(normalizeWsJobKey(rawWs)) || null : null;
      if (!job && rawWs) {
        const repoRoot = await resolveRepoRoot(rawWs);
        job = aiResolveJobs.get(normalizeWsJobKey(repoRoot)) || null;
      }
      if (job && job.status === "running") {
        job.cancelled = true;
        job.status = "cancelled";
        job.finishedAt = Date.now();
        try {
          if (job.child) killChildTree(job.child);
        } catch {
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message };
    }
  }, "POST");
}

// src/server/routes/zentao.ts
function registerZentaoRoutes(app2) {
  app2.api("/api/task-source/config", async () => {
    try {
      const cfg = readTaskSourceConfig({ bypassCache: true });
      const summary = getTaskSourceSummary({ bypassCache: true });
      return {
        ok: true,
        provider: cfg.provider,
        activeProvider: summary.activeProvider,
        label: summary.label,
        devcollab: {
          baseUrl: cfg.devcollab.baseUrl,
          hasToken: Boolean(cfg.devcollab.token),
          tokenMasked: maskSecretToken(cfg.devcollab.token),
          assigneeId: cfg.devcollab.assigneeId,
          assigneeName: cfg.devcollab.assigneeName,
          projectIds: cfg.devcollab.projectIds,
          mcp: getDevCollabMcpStatus(cfg.devcollab.baseUrl)
        },
        zentao: {
          baseUrl: cfg.zentao.baseUrl,
          account: cfg.zentao.account,
          hasPassword: Boolean(cfg.zentao.password || cfg.zentao.token),
          realname: cfg.zentao.realname
        }
      };
    } catch (err) {
      return { ok: false, error: err?.message || "读取任务源配置失败" };
    }
  }, "GET");
  app2.api("/api/task-source/test", async (data) => {
    try {
      const saved = readTaskSourceConfig({ bypassCache: true });
      if (data?.provider === "zentao") {
        const baseUrl2 = String(data?.baseUrl ?? saved.zentao.baseUrl ?? "").trim().replace(/\/+$/, "");
        const account = String(data?.account ?? saved.zentao.account ?? "").trim();
        const password = String(data?.password ?? "") || saved.zentao.password;
        const token2 = !password ? saved.zentao.token : "";
        if (!baseUrl2) return { ok: false, error: "请填写禅道地址（如 https://zentao.example.com）" };
        if (!/^https?:\/\//i.test(baseUrl2)) return { ok: false, error: "禅道地址必须以 http:// 或 https:// 开头" };
        if (!account) return { ok: false, error: "请填写禅道登录账号" };
        if (!password && !token2) return { ok: false, error: "请填写禅道登录密码" };
        return await testZentaoConnection({ baseUrl: baseUrl2, account, password, token: token2 });
      }
      const baseUrl = String(data?.baseUrl ?? saved.devcollab.baseUrl ?? "").trim().replace(/\/+$/, "");
      const token = String(data?.token || "").trim() || saved.devcollab.token;
      const projectIds = Array.isArray(data?.projectIds) ? data.projectIds : saved.devcollab.projectIds;
      if (!baseUrl) return { ok: false, error: "请填写研发协作平台地址（如 https://...）" };
      if (!/^https?:\/\//i.test(baseUrl)) return { ok: false, error: "平台地址必须以 http:// 或 https:// 开头" };
      if (!token) return { ok: false, error: "请填写个人访问令牌（dcp_...）" };
      return await testDevCollabConnection({ baseUrl, token, projectIds });
    } catch (err) {
      return { ok: false, error: err?.message || "测试连接失败" };
    }
  }, "POST");
  app2.api("/api/task-source/config", async (data) => {
    try {
      const saved = readTaskSourceConfig({ bypassCache: true });
      const provider = ["none", "devcollab", "zentao"].includes(data?.provider) ? data.provider : saved.provider;
      const dcIn = data?.devcollab && typeof data.devcollab === "object" ? data.devcollab : {};
      const ztIn = data?.zentao && typeof data.zentao === "object" ? data.zentao : {};
      const nextBaseUrl = dcIn.baseUrl !== void 0 ? String(dcIn.baseUrl || "").trim().replace(/\/+$/, "") : saved.devcollab.baseUrl;
      if (nextBaseUrl && !/^https?:\/\//i.test(nextBaseUrl)) {
        return { ok: false, error: "平台地址必须以 http:// 或 https:// 开头" };
      }
      const nextZtBaseUrl = ztIn.baseUrl !== void 0 ? String(ztIn.baseUrl || "").trim().replace(/\/+$/, "") : saved.zentao.baseUrl;
      if (nextZtBaseUrl && !/^https?:\/\//i.test(nextZtBaseUrl)) {
        return { ok: false, error: "禅道地址必须以 http:// 或 https:// 开头" };
      }
      const nextToken = dcIn.clearToken ? "" : String(dcIn.token || "").trim() || saved.devcollab.token;
      const nextZtPassword = ztIn.clearPassword ? "" : ztIn.password !== void 0 && String(ztIn.password) !== "" ? String(ztIn.password) : saved.zentao.password;
      const nextZtToken = ztIn.clearPassword ? "" : String(ztIn.token || "").trim() || saved.zentao.token;
      const nextProjectIds = Array.isArray(dcIn.projectIds) ? [...new Set(dcIn.projectIds.map((x) => String(x || "").trim()).filter(Boolean))] : saved.devcollab.projectIds;
      const nextCfg = {
        version: 1,
        provider,
        devcollab: {
          baseUrl: nextBaseUrl,
          token: nextToken,
          assigneeId: dcIn.assigneeId !== void 0 ? String(dcIn.assigneeId || "").trim() : saved.devcollab.assigneeId,
          assigneeName: dcIn.assigneeName !== void 0 ? String(dcIn.assigneeName || "").trim() : saved.devcollab.assigneeName,
          projectIds: nextProjectIds
        },
        zentao: {
          baseUrl: nextZtBaseUrl,
          account: ztIn.account !== void 0 ? String(ztIn.account || "").trim() : saved.zentao.account,
          password: nextZtPassword,
          token: nextZtToken,
          realname: ztIn.realname !== void 0 ? String(ztIn.realname || "").trim() : saved.zentao.realname
        }
      };
      const { ok } = writeTaskSourceConfig(nextCfg);
      if (!ok) return { ok: false, error: "保存任务源配置文件失败" };
      let mcpSyncWarning = "";
      if (dcIn.removeMcp === true) {
        const rmRes = syncDevCollabMcpConfig({ baseUrl: nextBaseUrl, token: nextToken, remove: true });
        if (!rmRes.ok) mcpSyncWarning = rmRes.error || "移除 MCP 配置失败";
      } else if (dcIn.syncMcp === true && nextBaseUrl && nextToken) {
        const syncRes = syncDevCollabMcpConfig({ baseUrl: nextBaseUrl, token: nextToken });
        if (!syncRes.ok) mcpSyncWarning = syncRes.error || "同步 MCP 配置失败";
      }
      const mcp = getDevCollabMcpStatus(nextBaseUrl);
      const summary = getTaskSourceSummary({ bypassCache: true });
      const repoRoot = data?.workspace ? await resolveRepoRoot(data.workspace).catch(() => "") : "";
      const nextState = repoRoot ? await getRepoState(repoRoot, "", { reuseOtherCache: true }).catch(() => null) : null;
      const baseMsg = summary.available ? `已保存任务源配置（当前启用：${summary.label}）` : "已保存任务源配置（当前未启用任务关联）";
      return {
        ok: true,
        message: mcpSyncWarning ? `${baseMsg}，但 MCP 同步失败：${mcpSyncWarning}` : baseMsg,
        mcp,
        mcpSyncWarning,
        taskSource: summary,
        state: nextState
      };
    } catch (err) {
      return { ok: false, error: err?.message || "保存任务源配置失败" };
    }
  }, "POST");
  app2.api("/api/zentao/tasks", async (data) => {
    try {
      const repoRoot = data?.workspace ? await resolveRepoRoot(data.workspace).catch(() => "") : "";
      let mainRepoRoot = data?.mainRepoRoot || repoRoot;
      if (repoRoot) {
        const inferred = inferMainRepoFromWorktreePath(repoRoot);
        if (inferred) mainRepoRoot = inferred;
      }
      const forceRefresh = Boolean(data?.refresh);
      const tsSummary = getTaskSourceSummary({ bypassCache: forceRefresh });
      const cfg = readTaskSourceConfig({ bypassCache: forceRefresh });
      const bindings = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : {};
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return {
          ok: false,
          error: "未启用任务源，请先在顶部「任务源」开启并保存配置",
          provider: "none",
          providerLabel: "",
          available: false,
          loggedIn: false,
          baseUrl: "",
          warning: "",
          finishedMeta: { loadedPages: 1, pageTotal: 1, total: 0, hasMore: false },
          items: [],
          bindings
        };
      }
      const isZentao = cfg.provider === "zentao";
      const live = isZentao ? await fetchZentaoItems(cfg.zentao, { forceRefresh }) : await fetchDevCollabItems(cfg.devcollab, { forceRefresh });
      const freshBindings = mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : {};
      const boundBranchByTaskKey = /* @__PURE__ */ new Map();
      for (const [bName, bItem] of Object.entries(freshBindings)) {
        for (const sub of extractBindingItems(bItem)) {
          if (sub?.key && !boundBranchByTaskKey.has(sub.key)) {
            boundBranchByTaskKey.set(sub.key, bName);
          }
        }
      }
      const byKey = /* @__PURE__ */ new Map();
      for (const it of live.items) {
        if (it?.key) byKey.set(it.key, it);
      }
      const selfDcAssigneeId = !isZentao ? String(cfg.devcollab?.assigneeId || "").trim() : "";
      for (const bItem of Object.values(freshBindings)) {
        for (const sub of extractBindingItems(bItem)) {
          if (!sub?.key || byKey.has(sub.key)) continue;
          if (!isZentao && sub.type === "bug" && String(sub.status || "").trim().toLowerCase() === "active" && selfDcAssigneeId && sub.assigneeId && String(sub.assigneeId) !== selfDcAssigneeId) {
            continue;
          }
          byKey.set(sub.key, { ...sub, scopeTag: "bound" });
        }
      }
      const items = Array.from(byKey.values()).map((it) => ({
        ...it,
        boundBranch: boundBranchByTaskKey.get(it.key) || ""
      })).sort((a, b) => {
        const aActive = a.scopeTag === "assigned" ? 1 : 0;
        const bActive = b.scopeTag === "assigned" ? 1 : 0;
        if (aActive !== bActive) return bActive - aActive;
        const aOpen = ["doing", "wait", "pause", "active"].includes(a.status) ? 1 : 0;
        const bOpen = ["doing", "wait", "pause", "active"].includes(b.status) ? 1 : 0;
        if (aOpen !== bOpen) return bOpen - aOpen;
        return String(b.code || b.id).localeCompare(String(a.code || a.id), void 0, { numeric: true });
      });
      return {
        ok: true,
        provider: cfg.provider,
        providerLabel: isZentao ? "禅道" : "研发协作平台",
        available: tsSummary.available || items.length > 0,
        loggedIn: isZentao ? tsSummary.zentaoConfigured : tsSummary.devcollabConfigured,
        baseUrl: isZentao ? cfg.zentao.baseUrl : cfg.devcollab.baseUrl,
        warning: live.warning || "",
        finishedMeta: { loadedPages: 1, pageTotal: 1, total: 0, hasMore: false },
        items,
        bindings: freshBindings
      };
    } catch (err) {
      return { ok: false, error: err?.message || "获取任务列表失败" };
    }
  }, "POST");
  app2.api("/api/zentao/lookup", async (data) => {
    try {
      const type = data?.type === "bug" ? "bug" : "task";
      const cfg = readTaskSourceConfig();
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return { ok: false, error: "未启用任务源，请先在顶部「任务源」开启并保存配置" };
      }
      const item = cfg.provider === "zentao" ? await lookupZentaoItem(cfg.zentao, data?.id, type) : await lookupDevCollabItem(cfg.devcollab, data?.id, type);
      return { ok: true, item };
    } catch (err) {
      return { ok: false, error: err?.message || "查询任务失败" };
    }
  }, "POST");
  app2.api("/api/zentao/detail", async (data) => {
    try {
      const raw = data?.item && typeof data.item === "object" ? data.item : data;
      const id = String(raw?.id || "").trim();
      if (!id) return { ok: false, error: "缺少任务 ID" };
      const cfg = readTaskSourceConfig();
      const itemProvider = raw?.provider === "zentao" || cfg.provider === "zentao" && raw?.provider !== "devcollab" ? "zentao" : "devcollab";
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return { ok: false, error: "未启用任务源，请先在顶部「任务源」开启并保存配置" };
      }
      const binding = {
        id,
        type: raw?.type === "bug" ? "bug" : "task",
        code: String(raw?.code || "").trim(),
        displayId: String(raw?.displayId || raw?.code || "").trim(),
        title: String(raw?.title || "").trim(),
        story: String(raw?.story || "").trim(),
        storyCode: String(raw?.storyCode || "").trim(),
        storyTitle: String(raw?.storyTitle || "").trim(),
        status: String(raw?.status || "").trim(),
        statusLabel: String(raw?.statusLabel || "").trim(),
        rawState: String(raw?.rawState || "").trim(),
        assigneeName: String(raw?.assigneeName || "").trim(),
        url: String(raw?.url || "").trim()
      };
      if (itemProvider === "zentao") {
        const ztFetched = await fetchZentaoDetailForNewSession(cfg.zentao, binding);
        if (!ztFetched) {
          return { ok: false, error: "未能拉取到该禅道任务明细，请检查禅道配置与编号" };
        }
        return { ok: true, detail: buildZentaoDetailView(ztFetched) };
      }
      const fetched = await fetchDevCollabDetailForNewSession(binding);
      if (!fetched) {
        return { ok: false, error: "未配置研发协作平台任务源，请先在右上角「任务源」中配置" };
      }
      if (!fetched.taskDetail && !fetched.defectDetail) {
        return { ok: false, error: "未能拉取到该任务明细，可能已被删除或无权访问" };
      }
      return {
        ok: true,
        detail: buildDevCollabDetailView(fetched)
      };
    } catch (err) {
      return { ok: false, error: err?.message || "获取任务明细失败" };
    }
  }, "POST");
  app2.api("/api/zentao/attachment", async (data) => {
    try {
      const attachmentId = String(data?.attachmentId || "").trim();
      if (!attachmentId) return { ok: false, error: "缺少附件 ID" };
      const cfg = readTaskSourceConfig();
      if (cfg.provider !== "devcollab" && !cfg.devcollab?.token) {
        return { ok: false, error: "未配置研发协作平台任务源" };
      }
      return await fetchDevCollabAttachmentImage(cfg.devcollab, attachmentId);
    } catch (err) {
      return { ok: false, error: err?.message || "拉取附件图片失败" };
    }
  }, "POST");
  app2.api("/api/zentao/defect-retest-meta", async (data) => {
    try {
      const cfg = readTaskSourceConfig();
      if (cfg.provider !== "devcollab" && !cfg.devcollab?.token) {
        return { ok: false, error: "未配置研发协作平台任务源" };
      }
      const rawItem = data?.item || { id: data?.id, code: data?.code, projectId: data?.projectId };
      return await fetchDevCollabDefectRetestMeta(cfg.devcollab, rawItem);
    } catch (err) {
      return { ok: false, error: err?.message || "获取复测表单数据失败" };
    }
  }, "POST");
  app2.api("/api/zentao/upload-image", async (data) => {
    try {
      const cfg = readTaskSourceConfig();
      if (cfg.provider !== "devcollab" && !cfg.devcollab?.token) {
        return { ok: false, error: "未配置研发协作平台任务源" };
      }
      return await uploadDevCollabProjectImage(cfg.devcollab, {
        projectId: String(data?.projectId || "").trim(),
        filename: String(data?.filename || "").trim(),
        contentBase64: String(data?.contentBase64 || "")
      });
    } catch (err) {
      return { ok: false, error: err?.message || "上传图片失败" };
    }
  }, "POST");
  app2.api("/api/zentao/bind", async (data) => {
    try {
      const workspace = String(data?.workspace || "").trim();
      const repoRoot = workspace ? await resolveRepoRoot(workspace) : "";
      let mainRepoRoot = String(data?.mainRepoRoot || "").trim();
      if (!mainRepoRoot && repoRoot) {
        mainRepoRoot = inferMainRepoFromWorktreePath(repoRoot) || repoRoot;
      }
      const branch = String(data?.branch || "").trim();
      const worktreePath = String(data?.worktreePath || "").trim();
      if (!mainRepoRoot || !branch) {
        return { ok: false, error: "缺少仓库路径或分支名称" };
      }
      const cfg = readTaskSourceConfig();
      const dcCfg = cfg.devcollab;
      const store = readLocalZentaoBindingsStore();
      const bKey = ztBindingKey(mainRepoRoot, branch);
      const rawItem = data?.item;
      const action = String(data?.action || (rawItem ? "replace" : "clear")).trim().toLowerCase();
      if (!rawItem || action === "clear") {
        const existing = computeZentaoBindingsForRepo(mainRepoRoot)[branch];
        delete store.bindings[bKey];
        if (existing?.key) {
          store.unbound[bKey] = { key: existing.key, unboundAt: (/* @__PURE__ */ new Date()).toISOString() };
        }
        writeLocalZentaoBindingsStore(store);
        const nextState2 = repoRoot ? await getRepoState(repoRoot, "", { reuseOtherCache: true }).catch(() => null) : null;
        return {
          ok: true,
          toggled: "cleared",
          message: `已解除分支 ${branch} 的全部任务绑定`,
          bindings: computeZentaoBindingsForRepo(mainRepoRoot),
          state: nextState2
        };
      }
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return { ok: false, error: "未启用任务源，请先在顶部「任务源」开启并保存配置" };
      }
      const activeBaseUrl = cfg.provider === "zentao" ? cfg.zentao.baseUrl : dcCfg.baseUrl;
      const normalized = normalizeZtItem(
        { ...rawItem, provider: rawItem.provider || cfg.provider },
        rawItem.type || "task",
        activeBaseUrl
      );
      if (!normalized) {
        return { ok: false, error: "无效的任务信息" };
      }
      const existingItems = extractBindingItems(store.bindings[bKey]);
      const alreadyExists = existingItems.some((x) => x.key === normalized.key);
      let nextItems = [];
      let toggled = "replaced";
      if (action === "toggle") {
        if (alreadyExists) {
          nextItems = existingItems.filter((x) => x.key !== normalized.key);
          toggled = "removed";
        } else {
          nextItems = [...existingItems, normalized];
          toggled = "added";
        }
      } else if (action === "remove") {
        nextItems = existingItems.filter((x) => x.key !== normalized.key);
        toggled = "removed";
      } else if (action === "add") {
        nextItems = alreadyExists ? existingItems.map((x) => x.key === normalized.key ? normalized : x) : [...existingItems, normalized];
        toggled = "added";
      } else {
        nextItems = [normalized];
        toggled = "replaced";
      }
      const stored = buildStoredBindingRecord(nextItems, branch, worktreePath);
      if (stored) {
        store.bindings[bKey] = stored;
        delete store.unbound[bKey];
      } else {
        delete store.bindings[bKey];
        store.unbound[bKey] = { key: normalized.key, unboundAt: (/* @__PURE__ */ new Date()).toISOString() };
      }
      writeLocalZentaoBindingsStore(store);
      const nextBindings = computeZentaoBindingsForRepo(mainRepoRoot);
      const nextState = repoRoot ? await getRepoState(repoRoot, "", { reuseOtherCache: true }).catch(() => null) : null;
      const displayLabel = normalized.displayId || normalized.code || normalized.id;
      const message = toggled === "removed" ? `已取消关联 ${displayLabel}` : `已关联 ${displayLabel}（当前共 ${nextItems.length} 项）`;
      return {
        ok: true,
        toggled,
        message,
        binding: nextBindings[branch] || null,
        item: normalized,
        bindings: nextBindings,
        state: nextState
      };
    } catch (err) {
      return { ok: false, error: err?.message || "绑定任务失败" };
    }
  }, "POST");
  app2.api("/api/zentao/start", async (data) => {
    try {
      const cfg = readTaskSourceConfig();
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return { ok: false, error: "请先在顶部「任务源」配置任务数据源" };
      }
      const workspace = String(data?.workspace || "").trim();
      let mainRepoRoot = String(data?.mainRepoRoot || "").trim();
      if (!mainRepoRoot && workspace) {
        mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => "");
      }
      const rawItem = data?.item;
      if (!rawItem?.id) {
        return { ok: false, error: "缺少需要开始的任务信息" };
      }
      const branch = String(data?.branch || "").trim();
      const useZentao = rawItem?.provider === "zentao" || cfg.provider === "zentao" && rawItem?.provider !== "devcollab";
      const res = useZentao ? await startZentaoItem(cfg.zentao, rawItem) : await startDevCollabItem(cfg.devcollab, rawItem, data?.reason || "", { workspace, branch });
      if (!res.ok) return res;
      const updatedItem = { ...rawItem, ...res.patchedFields };
      return {
        ok: true,
        alreadyStarted: Boolean(res.alreadyStarted),
        message: res.message,
        item: updatedItem,
        bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : void 0
      };
    } catch (err) {
      return { ok: false, error: err?.message || "同步开始任务失败" };
    }
  }, "POST");
  app2.api("/api/zentao/reassign", async (data) => {
    try {
      const cfg = readTaskSourceConfig();
      if (cfg.provider !== "devcollab" && !cfg.devcollab?.token) {
        return { ok: false, error: "请先在顶部「任务源」配置研发协作平台" };
      }
      const workspace = String(data?.workspace || "").trim();
      let mainRepoRoot = String(data?.mainRepoRoot || "").trim();
      if (!mainRepoRoot && workspace) {
        mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => "");
      }
      const rawItem = data?.item;
      if (!rawItem?.id) {
        return { ok: false, error: "缺少需要改派的缺陷信息" };
      }
      const branch = String(data?.branch || "").trim();
      const res = await reassignDevCollabDefect(
        cfg.devcollab,
        rawItem,
        {
          assigneeId: String(data?.assigneeId || "").trim(),
          assigneeName: String(data?.assigneeName || "").trim(),
          reason: String(data?.reason || "")
        },
        { workspace, branch }
      );
      if (!res.ok) return res;
      const updatedItem = { ...rawItem, ...res.patchedFields };
      return {
        ok: true,
        message: res.message,
        item: updatedItem,
        bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : void 0
      };
    } catch (err) {
      return { ok: false, error: err?.message || "改派缺陷失败" };
    }
  }, "POST");
  app2.api("/api/zentao/complete", async (data) => {
    try {
      const cfg = readTaskSourceConfig();
      if (!["devcollab", "zentao"].includes(cfg.provider)) {
        return { ok: false, error: "请先在顶部「任务源」配置任务数据源" };
      }
      const workspace = String(data?.workspace || "").trim();
      let mainRepoRoot = String(data?.mainRepoRoot || "").trim();
      if (!mainRepoRoot && workspace) {
        mainRepoRoot = inferMainRepoFromWorktreePath(workspace) || await resolveRepoRoot(workspace).catch(() => "");
      }
      const rawItem = data?.item;
      if (!rawItem?.id) {
        return { ok: false, error: "缺少需要完成的任务信息" };
      }
      const branch = String(data?.branch || "").trim();
      const useZentao = rawItem?.provider === "zentao" || cfg.provider === "zentao" && rawItem?.provider !== "devcollab";
      const res = useZentao ? await completeZentaoItem(cfg.zentao, rawItem, data?.reason || "") : await completeDevCollabItem(cfg.devcollab, rawItem, data?.reason || "", {
        workspace,
        branch,
        resolution: data?.resolution,
        assigneeId: data?.assigneeId,
        duplicateOf: data?.duplicateOf
      });
      if (!res.ok) return res;
      const updatedItem = { ...rawItem, ...res.patchedFields };
      return {
        ok: true,
        alreadyDone: Boolean(res.alreadyDone),
        message: res.message,
        item: updatedItem,
        bindings: mainRepoRoot ? computeZentaoBindingsForRepo(mainRepoRoot) : void 0
      };
    } catch (err) {
      return { ok: false, error: err?.message || "同步完成任务失败" };
    }
  }, "POST");
}

// src/server/routes/updater.ts
import { execFile as execFile6 } from "node:child_process";
import { cpSync as cpSync2, existsSync as existsSync16, mkdirSync as mkdirSync5, readFileSync as readFileSync15, readdirSync as readdirSync4, rmSync, writeFileSync as writeFileSync7 } from "node:fs";
import { dirname as dirname10, join as join15, resolve as resolve13 } from "node:path";
import { homedir as homedir9 } from "node:os";

// src/server/updater/index.ts
import { existsSync as existsSync15, readFileSync as readFileSync14 } from "node:fs";
import { join as join14 } from "node:path";
var UPDATE_CACHE_TTL_MS = 6 * 60 * 60 * 1e3;
var updateCheckMemCache = null;
function parseSemverTuple(raw) {
  const m = String(raw || "").trim().match(/(\d+)\.(\d+)\.(\d+)/);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : [0, 0, 0];
}
function compareSemver(a, b) {
  const pa = parseSemverTuple(a);
  const pb = parseSemverTuple(b);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] - pb[i];
  }
  return 0;
}
function readLocalPluginManifest() {
  const candidates = [
    join14(__dirname, "sevmind-plugin.json"),
    join14(__dirname, "..", "..", "plugin.json")
  ];
  for (const filePath of candidates) {
    if (!existsSync15(filePath)) continue;
    try {
      const pkg = JSON.parse(readFileSync14(filePath, "utf8"));
      return {
        name: String(pkg?.id || pkg?.name || "").trim(),
        version: String(pkg?.version || "1.0.0").trim()
      };
    } catch {
    }
  }
  return { name: "", version: "1.0.0" };
}
function readLocalPluginVersion() {
  return readLocalPluginManifest().version;
}
async function fetchRemoteReleaseInfo(pluginDir) {
  const rawHeaders = { "User-Agent": "antigravity-plugins", "Cache-Control": "no-cache" };
  const apiHeaders = { "User-Agent": "antigravity-plugins", Accept: "application/vnd.github+json" };
  try {
    const cacheBust = `t=${Date.now()}`;
    const res = await fetch(
      `https://api.github.com/repos/RunAiWan/antigravity-plugins/contents/${pluginDir}/plugin.json?ref=main&${cacheBust}`,
      { headers: apiHeaders, signal: AbortSignal.timeout(5e3) }
    );
    if (res.ok) {
      const json = await res.json();
      const content = json?.content ? Buffer.from(String(json.content).replace(/\s+/g, ""), "base64").toString("utf8") : "";
      const parsed = content ? JSON.parse(content) : null;
      const ver = String(parsed?.version || "").trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: "https://github.com/RunAiWan/antigravity-plugins/releases",
          notes: ""
        };
      }
    }
  } catch {
  }
  try {
    const rawRes = await fetch(
      `https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/${pluginDir}/plugin.json?t=${Date.now()}`,
      { headers: rawHeaders, signal: AbortSignal.timeout(5e3) }
    );
    if (rawRes.ok) {
      const json = await rawRes.json();
      const ver = String(json?.version || "").trim();
      if (ver) {
        return {
          remoteVersion: ver,
          releaseUrl: "https://github.com/RunAiWan/antigravity-plugins/releases",
          notes: ""
        };
      }
    }
  } catch {
  }
  return null;
}
function get_updateCheckMemCache() {
  return updateCheckMemCache;
}
function set_updateCheckMemCache(v) {
  updateCheckMemCache = v;
}

// src/server/routes/updater.ts
function runGitUpdate(args, timeoutMs = 3e4) {
  const env = { ...process.env, PATH: buildExtraPath() };
  return new Promise((resolvePromise, rejectPromise) => {
    execFile6("git", args, { timeout: timeoutMs, windowsHide: true, env }, (err) => {
      if (err) rejectPromise(err);
      else resolvePromise();
    });
  });
}
var SUPPORTED_UPDATE_PLUGINS = /* @__PURE__ */ new Set(["git-panel", "git-branches"]);
function registerUpdaterRoutes(app2) {
  const checkUpdateHandler = async (data) => {
    const manifest = readLocalPluginManifest();
    const localVersion = manifest.version;
    const force = data?.force === "1" || data?.force === "true" || data?.force === 1 || data?.force === true;
    if (!SUPPORTED_UPDATE_PLUGINS.has(manifest.name)) {
      return {
        ok: true,
        localVersion,
        remoteVersion: "",
        hasUpdate: false,
        channelUnsupported: true,
        releaseUrl: "",
        notes: ""
      };
    }
    const now = Date.now();
    if (!force && get_updateCheckMemCache() && now - get_updateCheckMemCache().at < UPDATE_CACHE_TTL_MS) {
      return { ...get_updateCheckMemCache().data, localVersion, hasUpdate: compareSemver(get_updateCheckMemCache().data.remoteVersion, localVersion) > 0 };
    }
    const cachePath = join15(homedir9(), ".gemini", "antigravity", "cache", `antigravity-plugins-update-${manifest.name}.json`);
    if (!force && existsSync16(cachePath)) {
      try {
        const cached = JSON.parse(readFileSync15(cachePath, "utf8"));
        if (cached && now - Number(cached.at || 0) < UPDATE_CACHE_TTL_MS && cached.remoteVersion) {
          const out2 = {
            ok: true,
            localVersion,
            remoteVersion: cached.remoteVersion,
            hasUpdate: compareSemver(cached.remoteVersion, localVersion) > 0,
            releaseUrl: cached.releaseUrl || "https://github.com/RunAiWan/antigravity-plugins/releases",
            notes: cached.notes || ""
          };
          set_updateCheckMemCache({ at: Number(cached.at), data: out2 });
          return out2;
        }
      } catch {
      }
    }
    const remote = await fetchRemoteReleaseInfo(manifest.name);
    if (!remote) return { ok: false, localVersion, hasUpdate: false };
    const out = {
      ok: true,
      localVersion,
      remoteVersion: remote.remoteVersion,
      hasUpdate: compareSemver(remote.remoteVersion, localVersion) > 0,
      releaseUrl: remote.releaseUrl,
      notes: remote.notes
    };
    set_updateCheckMemCache({ at: now, data: out });
    try {
      mkdirSync5(dirname10(cachePath), { recursive: true });
      writeFileSync7(cachePath, JSON.stringify({ at: now, ...remote }), "utf8");
    } catch {
    }
    return out;
  };
  app2.api("/api/plugin/check-update", checkUpdateHandler, "GET");
  app2.api("/api/plugin/check-update", checkUpdateHandler, "POST");
  const SEVMIND_PLUGIN_REPO = "https://github.com/RunAiWan/antigravity-plugins.git";
  const SEVMIND_PLUGIN_SUBDIR = "git-panel";
  function sourceDirHasBuild(sourceDir) {
    if (!sourceDir || !existsSync16(join15(sourceDir, "package.json"))) return false;
    return existsSync16(join15(sourceDir, "scripts", "build-sevmind.mjs"));
  }
  function resolveSevMindPluginSourceDir() {
    const fromDist = resolve13(__dirname, "..", "..");
    if (sourceDirHasBuild(fromDist)) return fromDist;
    const cached = join15(homedir9(), ".sevmind", "git-panel-src", SEVMIND_PLUGIN_SUBDIR);
    if (sourceDirHasBuild(cached)) return cached;
    return "";
  }
  function runCommand(command, args, cwd, timeoutMs) {
    const env = { ...process.env, PATH: buildExtraPath() };
    return new Promise((resolvePromise, rejectPromise) => {
      execFile6(
        command,
        args,
        {
          cwd,
          timeout: timeoutMs,
          windowsHide: true,
          env,
          shell: process.platform === "win32",
          maxBuffer: 16 * 1024 * 1024
        },
        (err, stdout, stderr) => {
          if (err) {
            const detail = String(stderr || stdout || err.message || "").trim().split(/\r?\n/).slice(-4).join(" | ");
            rejectPromise(new Error(detail || err.message));
          } else {
            resolvePromise(String(stdout || ""));
          }
        }
      );
    });
  }
  function copyBuiltSevMindPlugin(sourceOutDir, targetOutDir) {
    if (resolve13(sourceOutDir) === resolve13(targetOutDir)) return;
    for (const name of readdirSync4(sourceOutDir)) {
      cpSync2(join15(sourceOutDir, name), join15(targetOutDir, name), { recursive: true, force: true });
    }
  }
  async function applySevMindUpdate() {
    const pluginOutDir = __dirname;
    let sourceDir = resolveSevMindPluginSourceDir();
    const manualFallback = () => {
      const cdTarget = sourceDir || join15(homedir9(), ".sevmind", "git-panel-src", SEVMIND_PLUGIN_SUBDIR);
      return `cd "${cdTarget}" && git pull --ff-only && npm run build:sevmind`;
    };
    try {
      if (!sourceDir) {
        const cacheRoot = join15(homedir9(), ".sevmind", "git-panel-src");
        const cloneDir = join15(cacheRoot, SEVMIND_PLUGIN_SUBDIR);
        mkdirSync5(cacheRoot, { recursive: true });
        if (existsSync16(join15(cacheRoot, ".git"))) {
          try {
            await runCommand("git", ["-C", cacheRoot, "pull", "--ff-only"], cacheRoot, 6e4);
          } catch {
            await runCommand("git", ["-C", cacheRoot, "fetch", "--depth", "1", "origin", "main"], cacheRoot, 6e4);
            await runCommand("git", ["-C", cacheRoot, "reset", "--hard", "origin/main"], cacheRoot, 3e4);
          }
        } else {
          if (existsSync16(cacheRoot)) {
            try {
              rmSync(cacheRoot, { recursive: true, force: true });
            } catch {
            }
          }
          await runCommand("git", ["clone", "--depth", "1", SEVMIND_PLUGIN_REPO, cacheRoot], homedir9(), 9e4);
        }
        sourceDir = cloneDir;
      } else {
        const inside = await runCommand("git", ["-C", sourceDir, "rev-parse", "--is-inside-work-tree"], sourceDir, 1e4);
        if (inside.trim() === "true") {
          try {
            await runCommand("git", ["-C", sourceDir, "pull", "--ff-only"], sourceDir, 6e4);
          } catch (pullErr) {
            const status = await runCommand("git", ["-C", sourceDir, "status", "--porcelain"], sourceDir, 1e4);
            if (status.trim()) {
              throw new Error(`本地仓库有未提交改动，无法自动快进更新：${pullErr?.message || pullErr}`);
            }
            await runCommand("git", ["-C", sourceDir, "fetch", "--depth", "1", "origin", "main"], sourceDir, 6e4);
            await runCommand("git", ["-C", sourceDir, "reset", "--hard", "origin/main"], sourceDir, 3e4);
          }
        }
      }
      if (!existsSync16(join15(sourceDir, "node_modules"))) {
        await runCommand("npm", ["install", "--no-audit", "--no-fund"], sourceDir, 18e4);
      }
      await runCommand("npm", ["run", "build:sevmind"], sourceDir, 18e4);
      const builtOutDir = join15(sourceDir, "dist", "sevmind-plugin");
      if (!existsSync16(join15(builtOutDir, "sevmind-plugin.json"))) {
        throw new Error(`构建产物缺失: ${builtOutDir}`);
      }
      copyBuiltSevMindPlugin(builtOutDir, pluginOutDir);
      set_updateCheckMemCache(null);
      const cachePath = join15(homedir9(), ".gemini", "antigravity", "cache", `antigravity-plugins-update-git-panel.json`);
      try {
        rmSync(cachePath, { force: true });
      } catch {
      }
      const newVer = readLocalPluginVersion();
      return {
        ok: true,
        updated: true,
        restarting: false,
        hotReload: true,
        version: newVer,
        message: `已从远程仓库更新至 v${newVer}，正在刷新…`
      };
    } catch (err) {
      return {
        ok: false,
        needExternalCmd: true,
        command: manualFallback(),
        error: err?.message || "从远程仓库更新失败"
      };
    }
  }
  app2.api("/api/plugin/apply-update", async () => {
    if (isOrcaHost()) {
      return await applySevMindUpdate();
    }
    const manifest = readLocalPluginManifest();
    if (!SUPPORTED_UPDATE_PLUGINS.has(manifest.name)) {
      return {
        ok: false,
        needExternalCmd: false,
        error: `当前插件（${manifest.name || "unknown"}）暂未接入公开仓库自动更新通道`
      };
    }
    const pluginDirName = manifest.name;
    const sidecarSubDir = pluginDirName.replace(/-/g, "_");
    const repoDir = join15(homedir9(), ".antigravity-plugins");
    const winCmd = "irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.ps1 | iex";
    const unixCmd = "curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/install.sh | sh";
    const fallbackCmd = process.platform === "win32" ? winCmd : unixCmd;
    try {
      if (existsSync16(join15(repoDir, ".git"))) {
        try {
          await runGitUpdate(["-C", repoDir, "pull", "--ff-only"], 3e4);
        } catch {
          await runGitUpdate(["-C", repoDir, "fetch", "--depth", "1", "origin", "main"], 35e3);
          await runGitUpdate(["-C", repoDir, "reset", "--hard", "origin/main"], 15e3);
        }
      } else {
        if (existsSync16(repoDir)) {
          try {
            rmSync(repoDir, { recursive: true, force: true });
          } catch {
          }
        }
        await runGitUpdate(["clone", "--depth", "1", "https://github.com/RunAiWan/antigravity-plugins.git", repoDir], 45e3);
      }
      const destRoot = join15(homedir9(), ".gemini", "config", "plugins");
      const src = join15(repoDir, pluginDirName);
      const dest = join15(destRoot, pluginDirName);
      const mainMjsPath = join15(dest, "sidecars", sidecarSubDir, "main.mjs");
      const oldMainBuf = existsSync16(mainMjsPath) ? readFileSync15(mainMjsPath) : null;
      if (existsSync16(src) && existsSync16(dest)) {
        const srcPluginJson = join15(src, "plugin.json");
        if (existsSync16(srcPluginJson)) cpSync2(srcPluginJson, join15(dest, "plugin.json"), { force: true });
        const srcLogo = join15(src, "assets", "logo.svg");
        if (existsSync16(srcLogo)) {
          mkdirSync5(join15(dest, "assets"), { recursive: true });
          cpSync2(srcLogo, join15(dest, "assets", "logo.svg"), { force: true });
        }
        const srcSidecars = join15(src, "sidecars");
        if (existsSync16(srcSidecars)) {
          cpSync2(srcSidecars, join15(dest, "sidecars"), { recursive: true, force: true });
        }
      }
      const newMainBuf = existsSync16(mainMjsPath) ? readFileSync15(mainMjsPath) : null;
      const backendChanged = Boolean(
        oldMainBuf && !newMainBuf || !oldMainBuf && newMainBuf || oldMainBuf && newMainBuf && Buffer.compare(oldMainBuf, newMainBuf) !== 0
      );
      set_updateCheckMemCache(null);
      const cachePath = join15(homedir9(), ".gemini", "antigravity", "cache", `antigravity-plugins-update-${manifest.name}.json`);
      try {
        rmSync(cachePath, { force: true });
      } catch {
      }
      const newVer = readLocalPluginVersion();
      if (backendChanged) {
        setTimeout(() => {
          try {
            process.exit(0);
          } catch {
          }
        }, 600);
        return {
          ok: true,
          updated: true,
          restarting: true,
          hotReload: false,
          version: newVer,
          message: `已更新至 v${newVer}，请重开面板或重启应用生效`
        };
      }
      return {
        ok: true,
        updated: true,
        restarting: false,
        hotReload: true,
        version: newVer,
        message: `已更新至 v${newVer}，正在刷新…`
      };
    } catch (err) {
      return { ok: false, needExternalCmd: true, command: fallbackCmd, error: err?.message || "自动更新失败，已复制更新命令到剪贴板，请在外部终端执行" };
    }
  }, "POST");
}

// src/server/services/index.ts
import { execFile as execFile7, spawn as spawn5 } from "node:child_process";
import {
  closeSync as closeSync2,
  existsSync as existsSync17,
  mkdirSync as mkdirSync6,
  openSync as openSync2,
  readdirSync as readdirSync5,
  readFileSync as readFileSync16,
  readlinkSync,
  readSync as readSync2,
  statSync as statSync8,
  unlinkSync as unlinkSync3,
  writeFileSync as writeFileSync8
} from "node:fs";
import { homedir as homedir10 } from "node:os";
import { basename as basename9, delimiter as delimiter2, isAbsolute as isAbsolute6, join as join16, relative as relative3, resolve as resolve14 } from "node:path";
import tls from "node:tls";
var GHOSTTY_REGISTRY_FILE = join16(homedir10(), ".gemini", "ghostty-terminal-sessions.json");
var PANEL_SERVICES_DIR = join16(homedir10(), ".gemini", "git-panel-services");
var PANEL_REGISTRY_FILE = join16(PANEL_SERVICES_DIR, "registry.json");
var HOST_WATCHDOG_SCRIPT_FILE = join16(PANEL_SERVICES_DIR, "host-watchdog.cjs");
var MAX_INCREMENTAL_LOG_READ_BYTES = 128 * 1024;
var tlsProbeCache = /* @__PURE__ */ new Map();
var devConfigCache = /* @__PURE__ */ new Map();
var SOURCE_LABELS = {
  ghostty: "悬浮终端",
  panel: "工作台",
  agent: "Agent 后台",
  external: "外部终端"
};
var managedServices = /* @__PURE__ */ new Map();
var registryHydrated = false;
var cachedHostPid = null;
var hostPidPromise = null;
function ensurePanelServicesDir() {
  try {
    mkdirSync6(PANEL_SERVICES_DIR, { recursive: true });
  } catch {
  }
}
function safeUnlinkFile(filePath) {
  if (!filePath) return;
  try {
    if (existsSync17(filePath)) unlinkSync3(filePath);
  } catch {
  }
}
function persistManagedServicesRegistry() {
  try {
    ensurePanelServicesDir();
    const list = [];
    for (const rec of managedServices.values()) {
      list.push({
        rootPid: rec.rootPid,
        hostPid: rec.hostPid || void 0,
        cwd: rec.cwd,
        runCwd: rec.runCwd,
        script: rec.script,
        packageManager: rec.packageManager,
        command: rec.command,
        startedAt: rec.startedAt,
        logFile: rec.logFile,
        urls: rec.urls,
        exited: rec.exited,
        exitCode: rec.exitCode,
        exitedAt: rec.exitedAt
      });
    }
    writeFileSync8(PANEL_REGISTRY_FILE, JSON.stringify({ updatedAt: Date.now(), services: list }, null, 2), "utf-8");
  } catch {
  }
}
async function resolveAntigravityHostPid() {
  if (cachedHostPid !== null && cachedHostPid > 1 && isPidAlive(cachedHostPid)) {
    return cachedHostPid;
  }
  if (hostPidPromise) return hostPidPromise;
  hostPidPromise = (async () => {
    try {
      const parentMap = /* @__PURE__ */ new Map();
      if (process.platform === "win32") {
        const ps = "[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false);Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress";
        const out = await execOut("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", ps], 4e3);
        if (out.trim()) {
          const parsed = JSON.parse(out.trim());
          const rows = Array.isArray(parsed) ? parsed : [parsed];
          for (const r of rows) {
            const pid = Number(r?.ProcessId) || 0;
            const ppid = Number(r?.ParentProcessId) || 0;
            const cmd = String(r?.CommandLine || r?.Name || "").trim();
            if (pid > 0) parentMap.set(pid, { ppid, cmd });
          }
        }
      } else {
        const out = await execOut("ps", ["-axo", "pid=,ppid=,command="], 3e3);
        for (const line of out.split(/\r?\n/)) {
          const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
          if (!m) continue;
          const pid = Number(m[1]) || 0;
          const ppid = Number(m[2]) || 0;
          if (pid > 0) parentMap.set(pid, { ppid, cmd: (m[3] || "").trim() });
        }
      }
      let cur = process.ppid;
      let guard = 0;
      let topAntigravityPid = 0;
      let lsPid = 0;
      while (cur && cur > 1 && guard++ < 16) {
        const info = parentMap.get(cur);
        if (!info) break;
        const cmd = info.cmd;
        const isMainHost = process.platform === "win32" ? /Antigravity\.exe/i.test(cmd) && !/--type=/i.test(cmd) : /Antigravity\.app\/Contents\/MacOS\/Antigravity(?:\s|$)/i.test(cmd) || /Antigravity/i.test(cmd) && !/Helper|language_server|sidecar/i.test(cmd);
        if (isMainHost) {
          topAntigravityPid = cur;
        } else if (/language_server/i.test(cmd) && !lsPid) {
          lsPid = cur;
        }
        if (info.ppid === cur || info.ppid <= 1) break;
        cur = info.ppid;
      }
      const resolved = topAntigravityPid || lsPid || (process.ppid > 1 ? process.ppid : 0);
      if (resolved > 1) cachedHostPid = resolved;
      return resolved;
    } catch {
      const fallback = process.ppid > 1 ? process.ppid : 0;
      if (fallback > 1) cachedHostPid = fallback;
      return fallback;
    } finally {
      hostPidPromise = null;
    }
  })();
  return hostPidPromise;
}
var HOST_WATCHDOG_SOURCE = `'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');

const hostPid = Number(process.argv[2]) || 0;
const registryFile = String(process.argv[3] || '');
const pidFile = String(process.argv[4] || '');

if (hostPid <= 1 || !registryFile) process.exit(0);

function isAlive(pid) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readRegistry() {
  try {
    if (!fs.existsSync(registryFile)) return [];
    const raw = JSON.parse(fs.readFileSync(registryFile, 'utf-8'));
    return Array.isArray(raw && raw.services) ? raw.services : [];
  } catch {
    return [];
  }
}

function cleanupPidFile() {
  if (!pidFile) return;
  try {
    if (fs.existsSync(pidFile) && Number(fs.readFileSync(pidFile, 'utf-8').trim()) === process.pid) {
      fs.unlinkSync(pidFile);
    }
  } catch {}
}

function sleepSync(ms) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Math.min(80, end - Date.now())); } catch {}
  }
}

function terminateTree(rootPid) {
  if (!isAlive(rootPid)) return;
  if (process.platform === 'win32') {
    try { spawnSync('taskkill', ['/T', '/PID', String(rootPid)], { windowsHide: true, timeout: 3000 }); } catch {}
    sleepSync(800);
    if (isAlive(rootPid)) {
      try { spawnSync('taskkill', ['/F', '/T', '/PID', String(rootPid)], { windowsHide: true, timeout: 3500 }); } catch {}
    }
    return;
  }
  const sendSig = (sig) => {
    try { process.kill(-rootPid, sig); } catch {}
    try { process.kill(rootPid, sig); } catch {}
  };
  sendSig('SIGTERM');
  const deadline = Date.now() + 1200;
  while (Date.now() < deadline && isAlive(rootPid)) {
    sleepSync(80);
  }
  if (isAlive(rootPid)) {
    sendSig('SIGKILL');
  }
}

function shutdownHostServices() {
  const list = readRegistry();
  const now = Date.now();
  let changed = false;
  for (const item of list) {
    if (!item || item.exited) continue;
    if (Number(item.hostPid) !== hostPid) continue;
    const pid = Number(item.rootPid) || 0;
    if (pid > 1 && isAlive(pid)) {
      terminateTree(pid);
    }
    item.exited = true;
    item.exitedAt = now;
    changed = true;
    if (item.logFile) {
      try { if (fs.existsSync(item.logFile)) fs.unlinkSync(item.logFile); } catch {}
    }
  }
  if (changed) {
    try {
      fs.writeFileSync(registryFile, JSON.stringify({ updatedAt: now, services: list }, null, 2), 'utf-8');
    } catch {}
  }
  cleanupPidFile();
  process.exit(0);
}

try {
  if (pidFile) fs.writeFileSync(pidFile, String(process.pid), 'utf-8');
} catch {}

let idleTicks = 0;
const timer = setInterval(() => {
  if (!isAlive(hostPid)) {
    clearInterval(timer);
    shutdownHostServices();
    return;
  }
  const list = readRegistry();
  const hasActive = list.some(
    (s) => s && !s.exited && Number(s.hostPid) === hostPid && isAlive(Number(s.rootPid) || 0),
  );
  if (!hasActive) {
    idleTicks += 1;
    if (idleTicks >= 3) {
      clearInterval(timer);
      cleanupPidFile();
      process.exit(0);
    }
  } else {
    idleTicks = 0;
  }
}, 2000);
`;
function ensureHostWatchdog(hostPid) {
  if (!hostPid || hostPid <= 1) return;
  try {
    ensurePanelServicesDir();
    const pidFile = join16(PANEL_SERVICES_DIR, `watchdog-${hostPid}.pid`);
    if (existsSync17(pidFile)) {
      const existingPid = Number(readFileSync16(pidFile, "utf-8").trim()) || 0;
      if (existingPid > 1 && isPidAlive(existingPid)) {
        return;
      }
    }
    writeFileSync8(HOST_WATCHDOG_SCRIPT_FILE, HOST_WATCHDOG_SOURCE, "utf-8");
    const wd = spawn5(
      process.execPath,
      [HOST_WATCHDOG_SCRIPT_FILE, String(hostPid), PANEL_REGISTRY_FILE, pidFile],
      {
        cwd: PANEL_SERVICES_DIR,
        detached: true,
        stdio: "ignore",
        windowsHide: true,
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }
      }
    );
    wd.unref();
  } catch {
  }
}
function syncManagedServiceLogFromFile(rec) {
  if (!rec.logFile) return;
  let fd = null;
  try {
    if (!existsSync17(rec.logFile)) return;
    const st = statSync8(rec.logFile);
    if (!st.isFile()) return;
    const size = st.size;
    if (size < rec.logReadOffset) {
      rec.logReadOffset = 0;
    }
    if (size <= rec.logReadOffset) return;
    let startOffset = rec.logReadOffset;
    if (size - startOffset > MAX_INCREMENTAL_LOG_READ_BYTES) {
      startOffset = size - MAX_INCREMENTAL_LOG_READ_BYTES;
      rec.partialLine = "";
    }
    const bytesToRead = size - startOffset;
    const buf = Buffer.allocUnsafe(bytesToRead);
    fd = openSync2(rec.logFile, "r");
    let totalRead = 0;
    while (totalRead < bytesToRead) {
      const n = readSync2(fd, buf, totalRead, bytesToRead - totalRead, startOffset + totalRead);
      if (n <= 0) break;
      totalRead += n;
    }
    rec.logReadOffset = startOffset + totalRead;
    if (totalRead > 0) {
      appendManagedLogChunk(rec, buf.subarray(0, totalRead));
    }
  } catch {
  } finally {
    if (fd !== null) {
      try {
        closeSync2(fd);
      } catch {
      }
    }
  }
}
function isTrackedManagedPid(pid) {
  const rec = managedServices.get(pid);
  return Boolean(rec && !rec.exited);
}
function hydrateManagedServicesFromDisk() {
  if (registryHydrated) return;
  registryHydrated = true;
  const nowMs = Date.now();
  const activeLogFiles = /* @__PURE__ */ new Set();
  let changed = false;
  try {
    if (existsSync17(PANEL_REGISTRY_FILE)) {
      const raw = JSON.parse(readFileSync16(PANEL_REGISTRY_FILE, "utf-8"));
      const list = Array.isArray(raw?.services) ? raw.services : [];
      for (const item of list) {
        if (!item || !Number.isInteger(item.rootPid) || item.rootPid <= 1) continue;
        const alive = !item.exited && isPidAlive(item.rootPid);
        const exitedAt = alive ? void 0 : item.exitedAt || nowMs;
        if (!alive && exitedAt && nowMs - exitedAt > 3e5) {
          safeUnlinkFile(item.logFile);
          changed = true;
          continue;
        }
        const rec = {
          rootPid: item.rootPid,
          hostPid: Number(item.hostPid) || 0,
          cwd: String(item.cwd || ""),
          runCwd: String(item.runCwd || item.cwd || ""),
          script: String(item.script || ""),
          packageManager: item.packageManager || "npm",
          command: String(item.command || ""),
          startedAt: Number(item.startedAt) || nowMs,
          logFile: String(item.logFile || ""),
          logReadOffset: 0,
          urls: Array.isArray(item.urls) ? [...item.urls] : [],
          logs: [],
          partialLine: "",
          exited: !alive,
          exitCode: alive ? null : item.exitCode ?? null,
          exitedAt
        };
        if (rec.logFile) activeLogFiles.add(normalizeForMatch(rec.logFile));
        syncManagedServiceLogFromFile(rec);
        managedServices.set(rec.rootPid, rec);
        if (alive && rec.hostPid > 1 && isPidAlive(rec.hostPid)) {
          ensureHostWatchdog(rec.hostPid);
        }
        if (!alive && !item.exited) changed = true;
      }
    }
  } catch {
  }
  try {
    if (existsSync17(PANEL_SERVICES_DIR)) {
      for (const name of readdirSync5(PANEL_SERVICES_DIR)) {
        if (!name.endsWith(".log")) continue;
        const full = join16(PANEL_SERVICES_DIR, name);
        if (activeLogFiles.has(normalizeForMatch(full))) continue;
        try {
          const st = statSync8(full);
          if (nowMs - st.mtimeMs > 24 * 60 * 60 * 1e3) {
            unlinkSync3(full);
          }
        } catch {
        }
      }
    }
  } catch {
  }
  if (changed) {
    persistManagedServicesRegistry();
  }
}
var ANSI_RE = /\x1B\[[0-?]*[ -/]*[@-~]|\x1B\][^\x07\x1B]*(?:\x07|\x1B\\)/g;
var SERVICE_URL_RE = /https?:\/\/(?:[a-zA-Z0-9.-]+|\[[^\]]+\]):\d{2,5}(?:\/[^\s"'`<>()[\]{}]*)?/gi;
var DEV_SCRIPT_NAME_RE = /^(?:dev|serve|start|preview|watch)(?:$|:|-)/i;
var SHELL_BIN_RE = /(?:^|[/\\])(?:-)?(?:zsh|bash|sh|fish|csh|tcsh|ksh|dash|pwsh|powershell|cmd)(?:\.exe)?(?:\s|$)/i;
var EXCLUDE_SELF_RE = new RegExp(
  [
    "/System/",
    "/usr/libexec/",
    "^[A-Za-z]:[/\\\\]Windows[/\\\\]System32[/\\\\]",
    "Antigravity(?:\\s+Helper|\\s+IDE|\\s+Code)?(?:\\.app|\\.exe)",
    "Visual Studio Code\\.app",
    "Microsoft VS Code[/\\\\]Code\\.exe",
    "Cursor(?:\\.app|\\.exe)",
    "Windsurf(?:\\.app|\\.exe)",
    "Trae(?:\\.app|\\.exe)",
    "WeWorkMac",
    "WXWork(?:\\.exe)?",
    "企业微信",
    "\\.lingma",
    "Lingma(?:\\.app|\\.exe)",
    "PopClip",
    "ControlCenter",
    "rapportd",
    "cc-switch",
    "agent-server",
    "language_server",
    "sidecar_sdk",
    "ghostty_terminal[/\\\\]main\\.mjs",
    "git_panel[/\\\\]main\\.mjs",
    "ai_gateway_bridge",
    "obsidian-prism",
    "agy-code-highlight",
    "agy-fast[/\\\\]",
    "agy-tune[/\\\\]",
    "better-view[/\\\\]mcp",
    "gemini-local-master-hub",
    "chrome-devtools-plugin",
    "cua-driver",
    "mcp-server",
    "mcp_server",
    "\\.gemini[/\\\\]config[/\\\\]plugins[/\\\\]",
    "Raycast\\.app",
    "OrbStack",
    "com\\.docker",
    "dockerd",
    "clash",
    "mihomo",
    "sing-box",
    "tailscaled",
    "postgres",
    "mysqld",
    "redis-server",
    "mongod"
  ].join("|"),
  "i"
);
var EXCLUDE_ANCESTOR_RE = new RegExp(
  [
    "WeWorkMac",
    "WXWork(?:\\.exe)?",
    "企业微信",
    "\\.lingma",
    "Lingma(?:\\.app|\\.exe)",
    "PopClip",
    "cc-switch",
    "sidecar_sdk",
    "ghostty_terminal[/\\\\]main\\.mjs",
    "git_panel[/\\\\]main\\.mjs",
    "ai_gateway_bridge",
    "obsidian-prism",
    "agy-fast[/\\\\]",
    "agy-tune[/\\\\]",
    "better-view[/\\\\]mcp",
    "gemini-local-master-hub",
    "chrome-devtools-plugin",
    "cua-driver",
    "mcp-server",
    "mcp_server",
    "\\.gemini[/\\\\]config[/\\\\]plugins[/\\\\]",
    "Raycast\\.app",
    "OrbStack",
    "com\\.docker"
  ].join("|"),
  "i"
);
var EXCLUDE_CMD_RE = EXCLUDE_SELF_RE;
var DEV_RUNTIME_RE = new RegExp(
  "(?:^|[/\\\\\\s])(?:" + [
    "node",
    "npm",
    "npx",
    "pnpm",
    "yarn",
    "bun",
    "deno",
    "tsx",
    "ts-node",
    "nodemon",
    "vite",
    "vue-cli-service",
    "webpack",
    "webpack-dev-server",
    "next",
    "nuxt",
    "umi",
    "rsbuild",
    "rspack",
    "esbuild",
    "parcel",
    "astro",
    "storybook",
    "http-server",
    "live-server",
    "react-scripts",
    "ng",
    "python",
    "python3",
    "uvicorn",
    "gunicorn",
    "flask",
    "django",
    "fastapi",
    "streamlit",
    "gradio",
    "java",
    "mvn",
    "gradle",
    "go",
    "air",
    "cargo",
    "php",
    "ruby",
    "rails",
    "dotnet",
    "mix",
    "tauri"
  ].join("|") + ")(?:\\.exe|\\.cmd)?(?:\\s|$)",
  "i"
);
var TRIVIAL_SHELL_CHILD_RE = /(?:^|[/\\])(?:starship|git|gitstatusd|zoxide|fzf|ps|lsof|sleep|cat|head|tail|grep|awk|sed|wc|tr|cut|sort|uniq|env|which|dirname|basename|tput|stty|locale|pbcopy|pbpaste|conhost|openconsole)(?:\.exe)?(?:\s|$)/i;
var trajectoryCache = { ts: 0, items: [] };
function execOut(cmd, args, timeout = 4e3) {
  return new Promise((resolveOut) => {
    execFile7(
      cmd,
      args,
      { timeout, maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (err, stdout) => {
        if (err && !stdout) return resolveOut("");
        resolveOut(String(stdout || ""));
      }
    );
  });
}
function normalizeForMatch(p) {
  const cleaned = uriToPath(String(p || "").trim());
  if (!cleaned) return "";
  try {
    const abs = resolve14(cleaned).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? abs.toLowerCase() : abs;
  } catch {
    return cleaned.replace(/\\/g, "/").replace(/\/+$/, "");
  }
}
function isSubOrSamePath(childPath, parentPath) {
  const c = normalizeForMatch(childPath);
  const p = normalizeForMatch(parentPath);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}
function isSafeServiceCwd(cwd) {
  if (!cwd) return true;
  const norm = normalizeForMatch(cwd);
  if (!norm || norm === "/" || /^[a-z]:$/i.test(norm)) return false;
  if (/^\/(?:System|Library|Applications|usr|bin|sbin|private\/var)/i.test(norm)) return false;
  if (/^[a-z]:\/(?:windows|program files(?:\s*\(x86\))?|programdata)(?:\/|$)/i.test(norm)) return false;
  if (/\/\.gemini\/config\/plugins(?:\/|$)/i.test(norm)) return false;
  if (/\/\.gemini\/antigravity\/(?!scratch(?:\/|$))/i.test(norm)) return false;
  return true;
}
function formatEtime(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const dayMatch = s.match(/^(\d+)-(\d+):(\d+):(\d+)$/);
  if (dayMatch) {
    return `${Number(dayMatch[1])}d ${Number(dayMatch[2])}h`;
  }
  const hmsMatch = s.match(/^(\d+):(\d+):(\d+)$/);
  if (hmsMatch) {
    const h = Number(hmsMatch[1]);
    const m = Number(hmsMatch[2]);
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }
  const msMatch = s.match(/^(\d+):(\d+)$/);
  if (msMatch) {
    const m = Number(msMatch[1]);
    const sec = Number(msMatch[2]);
    return m > 0 ? `${m}m ${sec}s` : `${sec}s`;
  }
  return s;
}
function formatSecondsUptime(secTotal) {
  const s = Math.max(0, Math.floor(secTotal));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}
function shortenCommand(rawCmd) {
  let cmd = String(rawCmd || "").trim().replace(/\s+/g, " ");
  if (!cmd) return "";
  cmd = cmd.replace(/^"?(?:[^"]*[/\\])?node(?:\.exe)?"?\s+["']?[^"']*[/\\]node_modules[/\\]\.bin[/\\]([^\s"']+)["']?/i, "$1");
  cmd = cmd.replace(/^"?(?:[^"]*[/\\])?(node|python3?|npm|pnpm|yarn|bun|deno|java|go|cargo|php|ruby)(?:\.exe|\.cmd)?"?(?=\s|$)/i, "$1");
  cmd = cmd.replace(/((?:^|\s))(?:\/[^\s/]+){3,}\/([^\s/]+)/g, (m, pre, base) => {
    if (base === "node_modules" || /^\./.test(base)) return m;
    return `${pre}${base}`;
  });
  return cmd.length > 110 ? `${cmd.slice(0, 108)}…` : cmd;
}
function parsePtyBridgeCwd(cmd) {
  const m = String(cmd || "").match(/pty_bridge\.py["']?\s+(.+?)\s+["']?\d+["']?\s+["']?\d+["']?\s*$/i);
  if (!m || !m[1]) return "";
  return m[1].trim().replace(/^["']|["']$/g, "");
}
function extractCwdFromCommand(cmd) {
  const nm = String(cmd || "").match(/["']?((?:\/|[A-Za-z]:[/\\])[^\n"']+?)[/\\]node_modules[/\\]/);
  if (nm && nm[1]) {
    const candidate = nm[1].trim().replace(/^["']|["']$/g, "");
    if (existsSync17(candidate)) return candidate;
  }
  return "";
}
function parseListenHostPort(rawName) {
  const cleaned = String(rawName || "").trim().replace(/\s+\(LISTEN\)$/i, "");
  const m = cleaned.match(/^(.*):(\d+)$/);
  if (!m) return null;
  const port = Number(m[2]);
  if (!Number.isFinite(port) || port <= 0 || port > 65535) return null;
  const rawHost = m[1].replace(/^\[|\]$/g, "");
  const host = !rawHost || rawHost === "*" || rawHost === "0.0.0.0" || rawHost === "::" || rawHost === "::1" ? "localhost" : rawHost;
  return {
    port,
    host,
    url: `http://${host}:${port}/`
  };
}
function dedupePorts(list) {
  const byKey = /* @__PURE__ */ new Map();
  const byPort = /* @__PURE__ */ new Map();
  for (const item of list) {
    const k = `${item.url.toLowerCase()}`;
    if (byKey.has(k)) continue;
    byKey.set(k, item);
    const arr = byPort.get(item.port);
    if (arr) arr.push(item);
    else byPort.set(item.port, [item]);
  }
  const merged = [];
  for (const entries of byPort.values()) {
    const custom = entries.filter((e) => !/^(?:localhost|127\.0\.0\.1)$/i.test(e.host));
    const chosen = custom.length ? custom : [entries[0]];
    merged.push(...chosen);
  }
  return merged.sort((a, b) => a.port - b.port);
}
function readGhosttySessionsRegistry() {
  try {
    if (!existsSync17(GHOSTTY_REGISTRY_FILE)) return [];
    const raw = JSON.parse(readFileSync16(GHOSTTY_REGISTRY_FILE, "utf-8"));
    if (!raw || !Array.isArray(raw.sessions)) return [];
    return raw.sessions.filter((s) => s && typeof s === "object");
  } catch {
    return [];
  }
}
function parseUrlToServicePort(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
    if (!Number.isFinite(port) || port <= 0) return null;
    const host = u.hostname.replace(/^\[|\]$/g, "");
    const normalized = u.origin + (u.pathname === "/" ? "/" : u.pathname);
    return { port, host, url: normalized };
  } catch {
    return null;
  }
}
function isGenericLocalHost(domain) {
  const clean = String(domain || "").replace(/^\[|\]$/g, "");
  return !clean || clean.includes(":") || /^(?:localhost(?:\.localdomain)?|127\.0\.0\.1|0\.0\.0\.0)$/i.test(clean) || /\.(?:localdomain|lvh\.me)$/i.test(clean) || /^lvh\.me$/i.test(clean);
}
function extractCertDomain(cert) {
  if (!cert) return "";
  const alt = String(cert.subjectaltname || "");
  const dnsMatches = alt.match(/DNS:([^,\s]+)/gi) || [];
  for (const m of dnsMatches) {
    const domain = m.replace(/^DNS:/i, "").trim();
    if (domain && !domain.includes("*") && !isGenericLocalHost(domain)) {
      return domain;
    }
  }
  const cn = String(cert.subject?.CN || "").trim();
  if (cn && !cn.includes("*") && cn.includes(".") && !isGenericLocalHost(cn)) {
    return cn;
  }
  return "";
}
function probePortTls(pid, port) {
  const key = `${pid}:${port}`;
  const now = Date.now();
  const cached = tlsProbeCache.get(key);
  if (cached && now - cached.ts < 6e4) {
    return Promise.resolve({ https: cached.https, certHost: cached.certHost });
  }
  return new Promise((resolveProbe) => {
    let settled = false;
    const finish = (https, certHost = "") => {
      if (settled) return;
      settled = true;
      tlsProbeCache.set(key, { ts: Date.now(), https, certHost: certHost || void 0 });
      if (tlsProbeCache.size > 128) {
        const firstKey = tlsProbeCache.keys().next().value;
        if (firstKey) tlsProbeCache.delete(firstKey);
      }
      resolveProbe({ https, certHost: certHost || void 0 });
    };
    const sock = tls.connect({
      host: "127.0.0.1",
      port,
      rejectUnauthorized: false,
      timeout: 120
    });
    sock.once("secureConnect", () => {
      let certHost = "";
      try {
        certHost = extractCertDomain(sock.getPeerCertificate());
      } catch {
      }
      sock.destroy();
      finish(true, certHost);
    });
    sock.once("timeout", () => {
      sock.destroy();
      finish(false);
    });
    sock.once("error", () => {
      sock.destroy();
      finish(false);
    });
  });
}
async function fetchRecentTrajectories() {
  const now = Date.now();
  if (trajectoryCache.ts && now - trajectoryCache.ts < 6e3) {
    return trajectoryCache.items;
  }
  try {
    const res = await callAntigravityLs("exa.language_server_pb.LanguageServerService/GetAllCascadeTrajectories", {});
    const summaries = res?.trajectorySummaries || {};
    const items = [];
    for (const [id, info] of Object.entries(summaries)) {
      const wsList = Array.isArray(info?.workspaces) ? info.workspaces.map((w) => uriToPath(w?.workspaceFolderAbsoluteUri || w?.uri || "")).filter(Boolean) : [];
      const lm = info?.lastModifiedTime ? Date.parse(String(info.lastModifiedTime)) : 0;
      items.push({
        id,
        title: String(info?.summary || info?.title || "").trim() || `会话 ${id.slice(0, 8)}`,
        workspaces: wsList,
        lastModifiedMs: Number.isFinite(lm) ? lm : 0
      });
    }
    items.sort((a, b) => b.lastModifiedMs - a.lastModifiedMs);
    trajectoryCache = { ts: now, items };
    return items;
  } catch {
    return trajectoryCache.items;
  }
}
function matchConversationForCwd(cwd, trajectories) {
  if (!cwd || !trajectories.length) return {};
  for (const t of trajectories) {
    if (t.workspaces.some((w) => samePath(w, cwd))) {
      return { conversationId: t.id, conversationTitle: t.title };
    }
  }
  let best = null;
  for (const t of trajectories) {
    for (const w of t.workspaces) {
      if (isSubOrSamePath(cwd, w)) {
        const len = normalizeForMatch(w).length;
        if (!best || len > best.len) {
          best = { entry: t, len };
        }
      }
    }
  }
  if (best) {
    return { conversationId: best.entry.id, conversationTitle: best.entry.title };
  }
  return {};
}
function isExcludedByChain(pid, procMap) {
  const self = procMap.get(pid);
  if (!self) return true;
  if (EXCLUDE_SELF_RE.test(self.command)) return true;
  if (isTrackedManagedPid(pid)) return false;
  let cur = self.ppid;
  let guard = 0;
  while (cur && cur > 1 && guard++ < 16) {
    const p = procMap.get(cur);
    if (!p) break;
    if (/pty_bridge\.py/i.test(p.command)) return false;
    if (isTrackedManagedPid(cur)) return false;
    if (EXCLUDE_ANCESTOR_RE.test(p.command)) return true;
    if (p.ppid === cur) break;
    cur = p.ppid;
  }
  return false;
}
function detectSourceByAncestors(pid, procMap) {
  let cur = pid;
  let guard = 0;
  while (cur && cur > 1 && guard++ < 16) {
    const p = procMap.get(cur);
    if (!p) break;
    if (/pty_bridge\.py/i.test(p.command)) {
      return { source: "ghostty", ptyBridgeCmd: p.command };
    }
    if (/language_server|Antigravity/i.test(p.command)) {
      return { source: "agent" };
    }
    if (p.ppid === cur) break;
    cur = p.ppid;
  }
  return { source: "external" };
}
function collectSubtreePids(rootPid, childrenMap, pgidFilter, procMap) {
  const visited = /* @__PURE__ */ new Set([rootPid]);
  const queue = [rootPid];
  let idx = 0;
  while (idx < queue.length) {
    const cur = queue[idx++];
    for (const c of childrenMap.get(cur) || []) {
      if (!visited.has(c)) {
        visited.add(c);
        queue.push(c);
      }
    }
  }
  if (pgidFilter && pgidFilter > 1 && procMap) {
    for (const [pid, p] of procMap) {
      if (p.pgid === pgidFilter && !visited.has(pid) && !SHELL_BIN_RE.test(p.command)) {
        visited.add(pid);
      }
    }
  }
  return Array.from(visited);
}
async function resolveUnixCwds(pids) {
  const map = /* @__PURE__ */ new Map();
  const unique = Array.from(new Set(pids.filter((n) => n > 1)));
  if (!unique.length) return map;
  if (process.platform === "linux") {
    for (const pid of unique) {
      try {
        map.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
      }
    }
    return map;
  }
  const out = await execOut("lsof", ["-a", "-d", "cwd", "-Fn", "-p", unique.join(",")], 3500);
  let curPid = 0;
  for (const line of out.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      curPid = Number(line.slice(1)) || 0;
    } else if (line.startsWith("n") && curPid > 0) {
      const dir = line.slice(1).trim();
      if (dir && dir.startsWith("/")) {
        map.set(curPid, dir);
      }
    }
  }
  return map;
}
function parseEnvFile(filePath, out) {
  try {
    if (!existsSync17(filePath)) return;
    const text = readFileSync16(filePath, "utf-8");
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
      let val = line.slice(eq + 1).trim();
      if (val.startsWith('"') && val.endsWith('"') || val.startsWith("'") && val.endsWith("'")) {
        val = val.slice(1, -1);
      } else {
        const hashIdx = val.indexOf(" #");
        if (hashIdx >= 0) val = val.slice(0, hashIdx).trim();
      }
      out[key] = val;
    }
  } catch {
  }
}
function extractBalancedBlock(text, openBraceIdx) {
  if (openBraceIdx < 0 || text[openBraceIdx] !== "{") return "";
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = openBraceIdx; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth++;
    else if (ch === "}") {
      depth--;
      if (depth === 0) return text.slice(openBraceIdx, i + 1);
    }
  }
  return "";
}
function resolveTemplateExpr(raw, envMap) {
  return String(raw || "").trim().replace(/\$\{\s*process\.env\.([A-Za-z_][A-Za-z0-9_]*)\s*\}/g, (_, k) => envMap[k] || process.env[k] || "").trim();
}
function parseServerBlockFields(block, envMap) {
  const res = {};
  const hostMatch = block.match(/\bhost\s*:\s*(?:`([^`]+)`|'([^']+)'|"([^"]+)")/);
  if (hostMatch) {
    const rawHost = hostMatch[1] ?? hostMatch[2] ?? hostMatch[3] ?? "";
    const resolved = resolveTemplateExpr(rawHost, envMap);
    if (resolved && !resolved.includes("$") && !isGenericLocalHost(resolved)) {
      res.host = resolved;
    }
  }
  const httpsMatch = block.match(/\bhttps\s*:\s*(true|false|\{)/);
  if (httpsMatch) {
    res.https = httpsMatch[1] !== "false";
  }
  const portMatch = block.match(/\bport\s*:\s*(\d{2,5})\b/);
  if (portMatch) {
    const p = Number(portMatch[1]);
    if (Number.isFinite(p) && p > 0 && p <= 65535) res.basePort = p;
  }
  return res;
}
function resolveRelativeJsFile(baseDir, spec) {
  const raw = resolve14(baseDir, spec);
  const candidates = [raw, `${raw}.js`, `${raw}.cjs`, `${raw}.mjs`, `${raw}.ts`, join16(raw, "index.js"), join16(raw, "index.ts")];
  for (const c of candidates) {
    try {
      if (existsSync17(c) && !c.endsWith("/") && !c.endsWith("\\")) return c;
    } catch {
    }
  }
  return "";
}
function inferDevServerConfig(cwd, treeCommands) {
  const joinedCmd = treeCommands.join(" ");
  const cliResult = {};
  const cliHost = joinedCmd.match(/(?:--host|-H)(?:=|\s+)([A-Za-z0-9.-]+)/);
  if (cliHost && cliHost[1] && !isGenericLocalHost(cliHost[1])) {
    cliResult.host = cliHost[1];
  }
  if (/(?:^|\s)--https(?:\s|$|=true)/i.test(joinedCmd)) {
    cliResult.https = true;
  }
  const cliPort = joinedCmd.match(/(?:--port|-p)(?:=|\s+)(\d{2,5})\b/);
  if (cliPort) {
    cliResult.basePort = Number(cliPort[1]);
  }
  if (cliResult.host) return cliResult;
  if (!cwd) return cliResult;
  let mode = "";
  const modeArg = joinedCmd.match(/--mode(?:=|\s+)([A-Za-z0-9._-]+)/);
  if (modeArg && modeArg[1]) {
    mode = modeArg[1];
  } else {
    const npmScript = joinedCmd.match(/\b(?:npm|pnpm|yarn)\s+(?:run\s+)?(?:dev|serve|start):([A-Za-z0-9._:-]+)/i);
    if (npmScript && npmScript[1]) mode = npmScript[1].replace(/:/g, ".");
  }
  const cacheKey = `${normalizeForMatch(cwd)}|${mode}`;
  const now = Date.now();
  const cached = devConfigCache.get(cacheKey);
  if (cached && now - cached.ts < 3e4) {
    return {
      host: cliResult.host || cached.host,
      https: cliResult.https ?? cached.https,
      basePort: cliResult.basePort ?? cached.basePort
    };
  }
  const envMap = {};
  parseEnvFile(join16(cwd, ".env"), envMap);
  parseEnvFile(join16(cwd, ".env.local"), envMap);
  if (mode) {
    parseEnvFile(join16(cwd, `.env.${mode}`), envMap);
    parseEnvFile(join16(cwd, `.env.${mode}.local`), envMap);
  }
  const envKeyCandidates = Array.from(new Set([
    envMap.VUE_APP_NODE_ENV,
    envMap.VITE_APP_ENV,
    envMap.APP_ENV,
    mode,
    mode === "prod" ? "production" : "",
    mode === "production" ? "prod" : ""
  ].filter(Boolean)));
  const configFiles = [
    "vue.config.js",
    "vue.config.cjs",
    "vite.config.ts",
    "vite.config.js",
    "vite.config.mjs",
    "webpack.config.js",
    "rsbuild.config.ts",
    "rsbuild.config.js",
    "nuxt.config.ts",
    "nuxt.config.js"
  ];
  const textsToScan = [];
  for (const fname of configFiles) {
    const full = join16(cwd, fname);
    if (!existsSync17(full)) continue;
    try {
      const content = readFileSync16(full, "utf-8");
      textsToScan.push(content);
      const reqMatch = content.match(/(?:const|let|var)\s+\{[^}]*\b(?:devServer|server)\b[^}]*\}\s*=\s*require\(\s*['"]([^'"]+)['"]\s*\)/) || content.match(/import\s+\{[^}]*\b(?:devServer|server)\b[^}]*\}\s+from\s+['"]([^'"]+)['"]/);
      if (reqMatch && reqMatch[1] && reqMatch[1].startsWith(".")) {
        const linked = resolveRelativeJsFile(cwd, reqMatch[1]);
        if (linked) {
          textsToScan.push(readFileSync16(linked, "utf-8"));
        }
      }
    } catch {
    }
  }
  let parsed = {};
  for (const text of textsToScan) {
    const blockRe = /\b(?:devServer|server)\s*(?:=|:)\s*\{/g;
    let m;
    while ((m = blockRe.exec(text)) !== null) {
      const bracePos = m.index + m[0].length - 1;
      const outerBlock = extractBalancedBlock(text, bracePos);
      if (!outerBlock) continue;
      let matchedSub = false;
      for (const envKey of envKeyCandidates) {
        const escaped = envKey.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const subRe = new RegExp(`(?:['"]${escaped}['"]|\\b${escaped}\\b)\\s*:\\s*\\{`);
        const sm = subRe.exec(outerBlock);
        if (sm) {
          const subBlock = extractBalancedBlock(outerBlock, sm.index + sm[0].length - 1);
          if (subBlock) {
            const subFields = parseServerBlockFields(subBlock, envMap);
            if (subFields.host || subFields.https !== void 0 || subFields.basePort) {
              parsed = { ...parsed, ...subFields };
              matchedSub = true;
              break;
            }
          }
        }
      }
      if (matchedSub && parsed.host) break;
      if (!matchedSub) {
        const flatFields = parseServerBlockFields(outerBlock, envMap);
        if (flatFields.host || flatFields.https !== void 0 || flatFields.basePort) {
          parsed = { ...flatFields, ...parsed };
        }
      }
      if (parsed.host) break;
    }
    if (parsed.host) break;
  }
  devConfigCache.set(cacheKey, { ts: now, ...parsed });
  if (devConfigCache.size > 64) {
    const first = devConfigCache.keys().next().value;
    if (first) devConfigCache.delete(first);
  }
  return {
    host: cliResult.host || parsed.host,
    https: cliResult.https ?? parsed.https,
    basePort: cliResult.basePort ?? parsed.basePort
  };
}
async function scanUnixServices() {
  const [psOut, lsofOut] = await Promise.all([
    execOut("ps", ["-axo", "pid=,ppid=,pgid=,rss=,etime=,tty=,command="], 3500),
    execOut("lsof", ["-iTCP", "-sTCP:LISTEN", "-P", "-n", "-F", "pn"], 3500)
  ]);
  const procMap = /* @__PURE__ */ new Map();
  const childrenMap = /* @__PURE__ */ new Map();
  for (const line of psOut.split(/\r?\n/)) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    const pgid = Number(m[3]);
    const rssKb = Number(m[4]) || 0;
    const etime = m[5] || "";
    const tty = m[6] || "";
    const command = (m[7] || "").trim();
    if (!pid || !command) continue;
    procMap.set(pid, { pid, ppid, pgid, rssKb, etime, tty, command });
    if (pid !== ppid) {
      const list = childrenMap.get(ppid);
      if (list) list.push(pid);
      else childrenMap.set(ppid, [pid]);
    }
  }
  const portsByPid = /* @__PURE__ */ new Map();
  let curPid = 0;
  for (const line of lsofOut.split(/\r?\n/)) {
    if (line.startsWith("p")) {
      curPid = Number(line.slice(1)) || 0;
    } else if (line.startsWith("n") && curPid > 0) {
      const parsed = parseListenHostPort(line.slice(1));
      if (parsed) {
        const list = portsByPid.get(curPid);
        if (list) list.push(parsed);
        else portsByPid.set(curPid, [parsed]);
      }
    }
  }
  const rawServices = [];
  const claimedPids = /* @__PURE__ */ new Set();
  for (const p of procMap.values()) {
    if (!/pty_bridge\.py/i.test(p.command)) continue;
    const bridgeCwd = parsePtyBridgeCwd(p.command);
    const shells = (childrenMap.get(p.pid) || []).map((cid) => procMap.get(cid)).filter((c) => Boolean(c));
    for (const sh of shells) {
      const shellPgid = sh.pgid;
      const directJobs = (childrenMap.get(sh.pid) || []).map((cid) => procMap.get(cid)).filter((c) => Boolean(c));
      for (const job of directJobs) {
        if (claimedPids.has(job.pid)) continue;
        if (job.pgid === shellPgid) continue;
        if (TRIVIAL_SHELL_CHILD_RE.test(job.command)) continue;
        if (EXCLUDE_CMD_RE.test(job.command)) continue;
        const treePids = collectSubtreePids(job.pid, childrenMap, job.pgid !== shellPgid ? job.pgid : void 0, procMap);
        const ports = [];
        let rssKb = 0;
        for (const tp of treePids) {
          claimedPids.add(tp);
          const pe = procMap.get(tp);
          if (pe) rssKb += pe.rssKb;
          const lp = portsByPid.get(tp);
          if (lp) ports.push(...lp);
        }
        const hasDevRuntime = treePids.some((tp) => {
          const pe = procMap.get(tp);
          return pe ? DEV_RUNTIME_RE.test(pe.command) : false;
        });
        if (!ports.length && !hasDevRuntime) continue;
        rawServices.push({
          rootPid: job.pid,
          pgid: job.pgid,
          pids: treePids,
          bridgePid: p.pid,
          treeCommands: treePids.map((tp) => procMap.get(tp)?.command || "").filter(Boolean),
          command: shortenCommand(job.command),
          fullCommand: job.command,
          hintCwd: bridgeCwd || extractCwdFromCommand(job.command),
          ports: dedupePorts(ports),
          source: "ghostty",
          uptime: formatEtime(job.etime),
          memoryMb: Math.round(rssKb / 1024)
        });
      }
    }
  }
  for (const [listenPid, listenPorts] of portsByPid.entries()) {
    if (claimedPids.has(listenPid)) continue;
    const proc = procMap.get(listenPid);
    if (!proc) continue;
    if (proc.pid === process.pid) continue;
    if (isExcludedByChain(listenPid, procMap)) continue;
    let root = proc;
    let hasDev = DEV_RUNTIME_RE.test(proc.command);
    let cur = proc;
    let guard = 0;
    while (cur.ppid > 1 && guard++ < 12) {
      if (isTrackedManagedPid(cur.pid)) break;
      const parent = procMap.get(cur.ppid);
      if (!parent) break;
      if (isTrackedManagedPid(parent.pid)) {
        hasDev = true;
        root = parent;
        break;
      }
      if (SHELL_BIN_RE.test(parent.command)) break;
      if (/pty_bridge\.py|language_server|Antigravity|Terminal|iTerm|Ghostty|Warp|Alacritty|tmux|screen|sshd|login/i.test(parent.command)) break;
      if (EXCLUDE_CMD_RE.test(parent.command)) break;
      if (DEV_RUNTIME_RE.test(parent.command)) {
        hasDev = true;
        root = parent;
        cur = parent;
        continue;
      }
      if (hasDev && /(?:^|[/\\])(?:sh|env|cross-env)(?:\s|$)/i.test(parent.command)) {
        root = parent;
        cur = parent;
        continue;
      }
      break;
    }
    if (!hasDev) continue;
    if (claimedPids.has(root.pid)) continue;
    const { source, ptyBridgeCmd } = detectSourceByAncestors(root.pid, procMap);
    const parentProc = procMap.get(root.ppid);
    const sameGroupAsShell = Boolean(parentProc && SHELL_BIN_RE.test(parentProc.command) && parentProc.pgid === root.pgid);
    const treePids = collectSubtreePids(root.pid, childrenMap, !sameGroupAsShell && root.pgid > 1 ? root.pgid : void 0, procMap);
    const allPorts = [...listenPorts];
    let rssKb = 0;
    for (const tp of treePids) {
      claimedPids.add(tp);
      const pe = procMap.get(tp);
      if (pe) rssKb += pe.rssKb;
      if (tp !== listenPid) {
        const lp = portsByPid.get(tp);
        if (lp) allPorts.push(...lp);
      }
    }
    const hintCwd = (ptyBridgeCmd ? parsePtyBridgeCwd(ptyBridgeCmd) : "") || extractCwdFromCommand(root.command) || extractCwdFromCommand(proc.command);
    rawServices.push({
      rootPid: root.pid,
      pgid: sameGroupAsShell ? 0 : root.pgid,
      pids: treePids,
      treeCommands: treePids.map((tp) => procMap.get(tp)?.command || "").filter(Boolean),
      command: shortenCommand(root.command),
      fullCommand: root.command,
      hintCwd,
      ports: dedupePorts(allPorts),
      source,
      uptime: formatEtime(root.etime),
      memoryMb: Math.round(rssKb / 1024)
    });
  }
  const cwdTargets = rawServices.map((s) => s.rootPid);
  const resolvedCwds = await resolveUnixCwds(cwdTargets);
  const results = [];
  for (const s of rawServices) {
    const liveCwd = resolvedCwds.get(s.rootPid) || "";
    const cwd = liveCwd && isSafeServiceCwd(liveCwd) ? liveCwd : s.hintCwd;
    if (cwd && !isSafeServiceCwd(cwd)) continue;
    const projectName = cwd ? basename9(cwd) || cwd : s.command.split(/\s+/)[0] || `PID ${s.rootPid}`;
    results.push({
      id: `${s.source}:${s.pgid || s.rootPid}:${s.rootPid}`,
      rootPid: s.rootPid,
      pgid: s.pgid,
      pids: s.pids,
      bridgePid: s.bridgePid,
      treeCommands: s.treeCommands,
      command: s.command,
      fullCommand: s.fullCommand,
      cwd,
      projectName,
      ports: s.ports,
      source: s.source,
      sourceLabel: SOURCE_LABELS[s.source],
      uptime: s.uptime,
      memoryMb: s.memoryMb
    });
  }
  return results;
}
async function scanWindowsServices() {
  const psScript = [
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false);",
    '$procs = Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine,WorkingSetSize,@{n="StartEpoch";e={if($_.CreationDate){[int64](([DateTimeOffset]$_.CreationDate).ToUnixTimeSeconds())}else{0}}};',
    "$conns = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue | Select-Object OwningProcess,LocalAddress,LocalPort);",
    'if($conns.Count -eq 0){ $conns = @(netstat -ano -p tcp 2>$null | ForEach-Object { if($_ -match "^\\s*TCP\\s+(\\S+):(\\d+)\\s+\\S+\\s+LISTENING\\s+(\\d+)"){ @{OwningProcess=[int]$matches[3];LocalAddress=$matches[1];LocalPort=[int]$matches[2]} } }) };',
    "@{procs=$procs;conns=$conns} | ConvertTo-Json -Depth 4 -Compress"
  ].join(" ");
  const out = await execOut("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", psScript], 5500);
  if (!out.trim()) return [];
  let parsed;
  try {
    parsed = JSON.parse(out.trim());
  } catch {
    return [];
  }
  const rawProcs = Array.isArray(parsed?.procs) ? parsed.procs : parsed?.procs ? [parsed.procs] : [];
  const rawConns = Array.isArray(parsed?.conns) ? parsed.conns : parsed?.conns ? [parsed.conns] : [];
  const procMap = /* @__PURE__ */ new Map();
  const childrenMap = /* @__PURE__ */ new Map();
  const nowSec = Math.floor(Date.now() / 1e3);
  for (const item of rawProcs) {
    const pid = Number(item?.ProcessId) || 0;
    const ppid = Number(item?.ParentProcessId) || 0;
    const cmd = String(item?.CommandLine || item?.Name || "").trim();
    if (!pid || !cmd) continue;
    const startEpoch = Number(item?.StartEpoch) || 0;
    const rssKb = Math.round((Number(item?.WorkingSetSize) || 0) / 1024);
    procMap.set(pid, {
      pid,
      ppid,
      pgid: pid,
      rssKb,
      etime: startEpoch > 0 ? formatSecondsUptime(nowSec - startEpoch) : "",
      tty: "",
      command: cmd,
      startEpoch
    });
    if (pid !== ppid) {
      const list = childrenMap.get(ppid);
      if (list) list.push(pid);
      else childrenMap.set(ppid, [pid]);
    }
  }
  const portsByPid = /* @__PURE__ */ new Map();
  for (const c of rawConns) {
    const pid = Number(c?.OwningProcess) || 0;
    const port = Number(c?.LocalPort) || 0;
    if (!pid || !port) continue;
    const rawHost = String(c?.LocalAddress || "").trim();
    const host = !rawHost || rawHost === "0.0.0.0" || rawHost === "::" || rawHost === "::1" ? "localhost" : rawHost;
    const entry = { port, host, url: `http://${host}:${port}/` };
    const list = portsByPid.get(pid);
    if (list) list.push(entry);
    else portsByPid.set(pid, [entry]);
  }
  const results = [];
  const claimedPids = /* @__PURE__ */ new Set();
  for (const p of procMap.values()) {
    if (!/pty_bridge\.py/i.test(p.command)) continue;
    const bridgeCwd = parsePtyBridgeCwd(p.command);
    const shells = (childrenMap.get(p.pid) || []).map((cid) => procMap.get(cid)).filter((c) => Boolean(c));
    for (const sh of shells) {
      for (const cid of childrenMap.get(sh.pid) || []) {
        const job = procMap.get(cid);
        if (!job || claimedPids.has(job.pid)) continue;
        if (TRIVIAL_SHELL_CHILD_RE.test(job.command) || EXCLUDE_CMD_RE.test(job.command)) continue;
        const treePids = collectSubtreePids(job.pid, childrenMap);
        const ports = [];
        let rssKb = 0;
        let hasDev = false;
        for (const tp of treePids) {
          claimedPids.add(tp);
          const pe = procMap.get(tp);
          if (pe) {
            rssKb += pe.rssKb;
            if (DEV_RUNTIME_RE.test(pe.command)) hasDev = true;
          }
          const lp = portsByPid.get(tp);
          if (lp) ports.push(...lp);
        }
        if (!ports.length && !hasDev) continue;
        const cwd = bridgeCwd || extractCwdFromCommand(job.command);
        results.push({
          id: `ghostty:${job.pid}`,
          rootPid: job.pid,
          pgid: job.pid,
          pids: treePids,
          bridgePid: p.pid,
          treeCommands: treePids.map((tp) => procMap.get(tp)?.command || "").filter(Boolean),
          command: shortenCommand(job.command),
          fullCommand: job.command,
          cwd,
          projectName: cwd ? basename9(cwd) || cwd : shortenCommand(job.command).split(/\s+/)[0] || `PID ${job.pid}`,
          ports: dedupePorts(ports),
          source: "ghostty",
          sourceLabel: SOURCE_LABELS.ghostty,
          uptime: job.etime,
          memoryMb: Math.round(rssKb / 1024)
        });
      }
    }
  }
  for (const [listenPid, listenPorts] of portsByPid.entries()) {
    if (claimedPids.has(listenPid) || listenPid === process.pid) continue;
    const proc = procMap.get(listenPid);
    if (!proc || isExcludedByChain(listenPid, procMap)) continue;
    let root = proc;
    let hasDev = DEV_RUNTIME_RE.test(proc.command);
    let cur = proc;
    let guard = 0;
    while (cur.ppid > 1 && guard++ < 12) {
      if (isTrackedManagedPid(cur.pid)) break;
      const parent = procMap.get(cur.ppid);
      if (!parent) break;
      if (isTrackedManagedPid(parent.pid)) {
        hasDev = true;
        root = parent;
        break;
      }
      if (SHELL_BIN_RE.test(parent.command) || /pty_bridge\.py|language_server|Antigravity/i.test(parent.command) || EXCLUDE_CMD_RE.test(parent.command)) break;
      if (DEV_RUNTIME_RE.test(parent.command)) {
        hasDev = true;
        root = parent;
        cur = parent;
        continue;
      }
      break;
    }
    if (!hasDev || claimedPids.has(root.pid)) continue;
    const { source, ptyBridgeCmd } = detectSourceByAncestors(root.pid, procMap);
    const treePids = collectSubtreePids(root.pid, childrenMap);
    const ports = [...listenPorts];
    let rssKb = 0;
    for (const tp of treePids) {
      claimedPids.add(tp);
      const pe = procMap.get(tp);
      if (pe) rssKb += pe.rssKb;
      if (tp !== listenPid) {
        const lp = portsByPid.get(tp);
        if (lp) ports.push(...lp);
      }
    }
    const cwd = (ptyBridgeCmd ? parsePtyBridgeCwd(ptyBridgeCmd) : "") || extractCwdFromCommand(root.command) || extractCwdFromCommand(proc.command);
    if (cwd && !isSafeServiceCwd(cwd)) continue;
    results.push({
      id: `${source}:${root.pid}`,
      rootPid: root.pid,
      pgid: root.pid,
      pids: treePids,
      treeCommands: treePids.map((tp) => procMap.get(tp)?.command || "").filter(Boolean),
      command: shortenCommand(root.command),
      fullCommand: root.command,
      cwd,
      projectName: cwd ? basename9(cwd) || cwd : shortenCommand(root.command).split(/\s+/)[0] || `PID ${root.pid}`,
      ports: dedupePorts(ports),
      source,
      sourceLabel: SOURCE_LABELS[source],
      uptime: root.etime,
      memoryMb: Math.round(rssKb / 1024)
    });
  }
  return results;
}
async function listRunningServices(activeWorkspace = "") {
  try {
    hydrateManagedServicesFromDisk();
    const nowMs = Date.now();
    let registryDirty = false;
    for (const [mpid, rec] of managedServices) {
      if (!rec.exited && !isPidAlive(rec.rootPid)) {
        rec.exited = true;
        rec.exitedAt = nowMs;
        registryDirty = true;
      }
      if (rec.exited && rec.exitedAt && nowMs - rec.exitedAt > 3e5) {
        safeUnlinkFile(rec.logFile);
        managedServices.delete(mpid);
        registryDirty = true;
        continue;
      }
      syncManagedServiceLogFromFile(rec);
    }
    if (registryDirty) {
      persistManagedServicesRegistry();
    }
    const [rawList, trajectories] = await Promise.all([
      process.platform === "win32" ? scanWindowsServices() : scanUnixServices(),
      fetchRecentTrajectories()
    ]);
    const ghosttySessions = readGhosttySessionsRegistry();
    const trajById = /* @__PURE__ */ new Map();
    for (const t of trajectories) trajById.set(t.id, t);
    const activeNorm = activeWorkspace ? normalizeForMatch(activeWorkspace) : "";
    const matchedManagedPids = /* @__PURE__ */ new Set();
    const services = await Promise.all(
      rawList.map(async (item) => {
        const { bridgePid, treeCommands = [item.fullCommand], ...baseItem } = item;
        const matchedManaged = managedServices.get(baseItem.rootPid) || Array.from(managedServices.values()).find(
          (m) => !m.exited && (m.rootPid === baseItem.rootPid || baseItem.pids.includes(m.rootPid))
        );
        if (matchedManaged) {
          matchedManagedPids.add(matchedManaged.rootPid);
        }
        const matchedGhostty = !matchedManaged && item.source === "ghostty" ? ghosttySessions.find((g) => bridgePid && g.bridgePid === bridgePid) || ghosttySessions.find((g) => g.cwd && item.cwd && samePath(g.cwd, item.cwd)) : void 0;
        let finalPorts = baseItem.ports;
        let usedCapturedUrls = false;
        const capturedUrls = matchedManaged?.urls?.length ? matchedManaged.urls : matchedGhostty?.urls || [];
        if (capturedUrls.length > 0 && baseItem.ports.length > 0) {
          const livePortSet = new Set(baseItem.ports.map((p) => p.port));
          const parsedUrls = capturedUrls.map(parseUrlToServicePort).filter((u) => Boolean(u && livePortSet.has(u.port)));
          if (parsedUrls.length > 0) {
            finalPorts = dedupePorts(parsedUrls);
            usedCapturedUrls = true;
          }
        }
        const effectiveCwd = matchedManaged?.cwd || baseItem.cwd;
        const effectiveProjectName = effectiveCwd ? basename9(effectiveCwd) || effectiveCwd : baseItem.projectName;
        if (!usedCapturedUrls && finalPorts.length > 0) {
          const inferred = inferDevServerConfig(effectiveCwd, treeCommands);
          if (inferred.basePort && finalPorts.length > 1) {
            const nearBase = finalPorts.filter((p) => p.port >= inferred.basePort && p.port <= inferred.basePort + 120);
            if (nearBase.length > 0) {
              finalPorts = nearBase;
            }
          }
          finalPorts = await Promise.all(
            finalPorts.map(async (p) => {
              const probe = await probePortTls(baseItem.rootPid, p.port);
              const useHttps = probe.https || Boolean(inferred.https && (!inferred.basePort || p.port >= inferred.basePort && p.port <= inferred.basePort + 120));
              const proto = useHttps ? "https" : "http";
              const host = inferred.host || probe.certHost || (p.host === "127.0.0.1" ? "localhost" : p.host) || "localhost";
              return {
                port: p.port,
                host,
                url: `${proto}://${host}:${p.port}/`
              };
            })
          );
          const httpsPorts = finalPorts.filter((p) => p.url.startsWith("https://"));
          if (httpsPorts.length > 0 && httpsPorts.length < finalPorts.length) {
            finalPorts = httpsPorts;
          }
        }
        let conv = matchConversationForCwd(effectiveCwd, trajectories);
        if (matchedGhostty?.conversationId) {
          const exactTraj = trajById.get(matchedGhostty.conversationId);
          conv = {
            conversationId: matchedGhostty.conversationId,
            conversationTitle: exactTraj?.title || conv.conversationTitle || `会话 ${matchedGhostty.conversationId.slice(0, 8)}`
          };
        }
        const isCurrentWorkspace = Boolean(activeNorm && effectiveCwd && isSubOrSamePath(effectiveCwd, activeNorm));
        return {
          ...baseItem,
          cwd: effectiveCwd,
          projectName: effectiveProjectName,
          command: matchedManaged ? matchedManaged.command : baseItem.command,
          source: matchedManaged ? "panel" : baseItem.source,
          sourceLabel: matchedManaged ? SOURCE_LABELS.panel : baseItem.sourceLabel,
          hasLogs: Boolean(matchedManaged),
          ports: finalPorts,
          ...conv,
          isCurrentWorkspace
        };
      })
    );
    for (const m of managedServices.values()) {
      if (m.exited || matchedManagedPids.has(m.rootPid)) continue;
      if (!isPidAlive(m.rootPid)) {
        m.exited = true;
        m.exitedAt = nowMs;
        continue;
      }
      const conv = matchConversationForCwd(m.cwd, trajectories);
      const isCurrentWorkspace = Boolean(activeNorm && m.cwd && isSubOrSamePath(m.cwd, activeNorm));
      const parsedUrls = m.urls.map(parseUrlToServicePort).filter((u) => Boolean(u));
      services.push({
        id: `panel:${m.rootPid}:${m.rootPid}`,
        rootPid: m.rootPid,
        pgid: m.rootPid,
        pids: [m.rootPid],
        command: m.command,
        fullCommand: m.command,
        cwd: m.cwd,
        projectName: basename9(m.cwd) || m.cwd,
        ports: dedupePorts(parsedUrls),
        source: "panel",
        sourceLabel: SOURCE_LABELS.panel,
        hasLogs: true,
        ...conv,
        isCurrentWorkspace,
        uptime: formatSecondsUptime((nowMs - m.startedAt) / 1e3),
        memoryMb: 0
      });
    }
    const sourceRank = { panel: 0, ghostty: 0, agent: 1, external: 2 };
    services.sort((a, b) => {
      const curDiff = Number(Boolean(b.isCurrentWorkspace)) - Number(Boolean(a.isCurrentWorkspace));
      if (curDiff !== 0) return curDiff;
      const srcDiff = sourceRank[a.source] - sourceRank[b.source];
      if (srcDiff !== 0) return srcDiff;
      if (b.memoryMb !== a.memoryMb) return b.memoryMb - a.memoryMb;
      return a.rootPid - b.rootPid;
    });
    const totalMemoryMb = services.reduce((sum, s) => sum + (s.memoryMb || 0), 0);
    return {
      ok: true,
      services,
      totalMemoryMb,
      scannedAt: Date.now()
    };
  } catch (err) {
    return {
      ok: false,
      services: [],
      totalMemoryMb: 0,
      scannedAt: Date.now(),
      error: err?.message || "扫描运行中的服务失败"
    };
  }
}
function isPidAlive(pid) {
  if (!pid || pid <= 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === "EPERM";
  }
}
function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}
async function terminateVerifiedService(svc) {
  if (process.platform === "win32") {
    await execOut("taskkill", ["/T", "/PID", String(svc.rootPid)], 2500);
    await sleep(350);
    const stillAlive = svc.pids.some((p) => isPidAlive(p));
    if (!stillAlive) return { ok: true, forced: false };
    await execOut("taskkill", ["/F", "/T", "/PID", String(svc.rootPid)], 3e3);
    for (const pid of svc.pids) {
      if (pid !== svc.rootPid && isPidAlive(pid)) {
        await execOut("taskkill", ["/F", "/T", "/PID", String(pid)], 2e3);
      }
    }
    return { ok: true, forced: true };
  }
  const sendSig = (sig) => {
    if (svc.pgid > 1) {
      try {
        process.kill(-svc.pgid, sig);
      } catch {
      }
    }
    for (const pid of svc.pids) {
      try {
        process.kill(pid, sig);
      } catch {
      }
    }
  };
  const anyAlive = () => svc.pids.some((p) => isPidAlive(p));
  sendSig("SIGINT");
  const d1 = Date.now() + 300;
  while (Date.now() < d1) {
    await sleep(45);
    if (!anyAlive()) return { ok: true, forced: false };
  }
  sendSig("SIGTERM");
  const d2 = Date.now() + 350;
  while (Date.now() < d2) {
    await sleep(45);
    if (!anyAlive()) return { ok: true, forced: true };
  }
  sendSig("SIGKILL");
  await sleep(80);
  return { ok: true, forced: true };
}
async function stopRunningService(rootPid, activeWorkspace = "") {
  if (!rootPid || !Number.isInteger(rootPid) || rootPid <= 1) {
    return { ok: false, error: "无效的服务进程 ID" };
  }
  const snapshot = await listRunningServices(activeWorkspace);
  const target = snapshot.services.find((s) => s.rootPid === rootPid || s.pids.includes(rootPid));
  if (!target) {
    return { ok: true, message: "该服务已停止", result: snapshot };
  }
  const { forced } = await terminateVerifiedService(target);
  const after = await listRunningServices(activeWorkspace);
  return {
    ok: true,
    forced,
    message: `已停止 ${target.projectName}（${target.command}）`,
    result: after
  };
}
async function stopAllRunningServices(activeWorkspace = "", filterRootPids) {
  const snapshot = await listRunningServices(activeWorkspace);
  const pidFilter = Array.isArray(filterRootPids) && filterRootPids.length > 0 ? new Set(filterRootPids.map(Number).filter((n) => Number.isInteger(n) && n > 1)) : null;
  const targets = pidFilter ? snapshot.services.filter((s) => pidFilter.has(s.rootPid)) : snapshot.services;
  if (!targets.length) {
    return { ok: true, stoppedCount: 0, message: "当前没有运行中的项目服务", result: snapshot };
  }
  await Promise.all(targets.map((svc) => terminateVerifiedService(svc)));
  const after = await listRunningServices(activeWorkspace);
  const stoppedCount = targets.length;
  return {
    ok: true,
    stoppedCount,
    message: pidFilter ? `已关闭当前项目 ${stoppedCount} 个运行中的服务` : `已关闭全部 ${stoppedCount} 个运行中的服务`,
    result: after
  };
}
function resolveUserNodeBins() {
  if (process.platform === "win32") return [];
  const home = homedir10();
  const bins = [];
  const nvmDir = process.env.NVM_DIR || join16(home, ".nvm");
  const versionsDir = join16(nvmDir, "versions", "node");
  try {
    if (existsSync17(versionsDir)) {
      const dirs = readdirSync5(versionsDir).filter((d) => /^v\d+\./.test(d)).sort((a, b) => b.localeCompare(a, void 0, { numeric: true }));
      const aliasFile = join16(nvmDir, "alias", "default");
      let wanted = "";
      if (existsSync17(aliasFile)) {
        wanted = readFileSync16(aliasFile, "utf-8").trim();
        if (wanted && !wanted.startsWith("v") && /^\d+/.test(wanted)) {
          wanted = `v${wanted}`;
        }
      }
      const matched = wanted ? dirs.find((d) => d === wanted || d.startsWith(`${wanted}.`)) : dirs[0];
      const chosen = matched || dirs[0];
      if (chosen) {
        const b = join16(versionsDir, chosen, "bin");
        if (existsSync17(b)) bins.push(b);
      }
    }
  } catch {
  }
  for (const extra of [
    join16(home, ".volta", "bin"),
    join16(home, ".fnm", "current", "bin"),
    join16(home, ".asdf", "shims"),
    "/opt/homebrew/bin",
    "/usr/local/bin"
  ]) {
    if (existsSync17(extra)) bins.push(extra);
  }
  return bins;
}
function buildLaunchEnv() {
  const base = process.platform === "win32" ? buildWinWorktreeTerminalEnv(process.env) : { ...process.env };
  const extraPath = buildExtraPath();
  const nodeBins = resolveUserNodeBins();
  const sep5 = process.platform === "win32" ? ";" : delimiter2;
  const parts = [...nodeBins, ...extraPath.split(sep5)].filter(Boolean);
  const seen = /* @__PURE__ */ new Set();
  const merged = [];
  for (const p of parts) {
    const k = process.platform === "win32" ? p.toLowerCase() : p;
    if (seen.has(k)) continue;
    seen.add(k);
    merged.push(p);
  }
  base.PATH = merged.join(sep5);
  return base;
}
var PKG_SCAN_SKIP_DIRS = /* @__PURE__ */ new Set([
  "node_modules",
  ".git",
  "dist",
  "build",
  "out",
  "target",
  ".next",
  ".nuxt",
  ".output",
  ".cache",
  ".venv",
  "venv",
  "__pycache__",
  "vendor",
  "coverage"
]);
function discoverPackageDirs(rootAbs, maxDepth = 2, maxCount = 12) {
  const found = [];
  if (existsSync17(join16(rootAbs, "package.json"))) found.push("");
  const walk = (dir, depth) => {
    if (depth > maxDepth || found.length >= maxCount) return;
    let entries;
    try {
      entries = readdirSync5(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      if (found.length >= maxCount) break;
      if (!name || name.startsWith(".") || PKG_SCAN_SKIP_DIRS.has(name)) continue;
      const full = join16(dir, name);
      try {
        if (!statSync8(full).isDirectory()) continue;
      } catch {
        continue;
      }
      if (existsSync17(join16(full, "package.json"))) {
        found.push(relative3(rootAbs, full).replace(/\\/g, "/"));
      } else if (depth < maxDepth) {
        walk(full, depth + 1);
      }
    }
  };
  walk(rootAbs, 1);
  return found;
}
function resolveRunDirectory(baseCwd, rawSubDir = "") {
  const cleanSub = String(rawSubDir || "").trim();
  if (!cleanSub) return { ok: true, runCwd: baseCwd, subDir: "" };
  const resolved = isAbsolute6(cleanSub) ? resolve14(cleanSub) : resolve14(baseCwd, cleanSub);
  if (!existsSync17(resolved)) {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: `启动目录不存在：${cleanSub}` };
  }
  try {
    if (!statSync8(resolved).isDirectory()) {
      return { ok: false, runCwd: resolved, subDir: cleanSub, error: `不是有效的目录：${cleanSub}` };
    }
  } catch {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: `无法访问目录：${cleanSub}` };
  }
  if (!isSafeServiceCwd(resolved)) {
    return { ok: false, runCwd: resolved, subDir: cleanSub, error: "不允许在系统或受保护目录启动服务" };
  }
  return { ok: true, runCwd: resolved, subDir: cleanSub };
}
function detectPackageManager(dir) {
  if (existsSync17(join16(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync17(join16(dir, "yarn.lock"))) return "yarn";
  if (existsSync17(join16(dir, "bun.lock")) || existsSync17(join16(dir, "bun.lockb"))) return "bun";
  return "npm";
}
function getProjectDevScripts(rawCwd, rawSubDir = "") {
  const cwd = resolve14(uriToPath(String(rawCwd || "").trim()));
  if (!cwd || !existsSync17(cwd) || !isSafeServiceCwd(cwd)) {
    return { ok: false, cwd, runCwd: "", packageDirs: [], packageManager: "npm", scripts: [], error: "目录不存在或不可访问" };
  }
  const packageDirs = discoverPackageDirs(cwd, 2, 12);
  let subDir = String(rawSubDir || "").trim();
  let runCwd = cwd;
  if (subDir) {
    const r = resolveRunDirectory(cwd, subDir);
    if (!r.ok) {
      return { ok: false, cwd, runCwd: r.runCwd, subDir, packageDirs, packageManager: "npm", scripts: [], error: r.error };
    }
    runCwd = r.runCwd;
  } else if (packageDirs.length > 0 && packageDirs[0] !== "") {
    subDir = packageDirs[0];
    runCwd = resolve14(cwd, subDir);
  }
  if (!existsSync17(join16(runCwd, "package.json"))) {
    return { ok: true, cwd, runCwd, subDir, packageDirs, packageManager: "npm", scripts: [] };
  }
  try {
    const pkg = JSON.parse(readFileSync16(join16(runCwd, "package.json"), "utf-8"));
    const rawScripts = pkg?.scripts && typeof pkg.scripts === "object" ? pkg.scripts : {};
    const devItems = [];
    const otherItems = [];
    for (const [name, val] of Object.entries(rawScripts)) {
      if (typeof val !== "string" || !val.trim()) continue;
      const isDev = DEV_SCRIPT_NAME_RE.test(name);
      const item = { name, command: val.trim(), isDev };
      if (isDev) devItems.push(item);
      else otherItems.push(item);
    }
    return {
      ok: true,
      cwd,
      runCwd,
      subDir,
      packageDirs,
      packageManager: detectPackageManager(runCwd),
      scripts: [...devItems, ...otherItems]
    };
  } catch (err) {
    return { ok: false, cwd, runCwd, subDir, packageDirs, packageManager: "npm", scripts: [], error: err?.message || "解析 package.json 失败" };
  }
}
function appendManagedLogChunk(rec, chunk) {
  const text = String(chunk || "").replace(ANSI_RE, "");
  if (!text) return;
  const matches = text.match(SERVICE_URL_RE);
  if (matches) {
    for (const raw of matches) {
      const cleaned = raw.replace(/[.,;:!?]+$/, "").replace(/\/\/(?:0\.0\.0\.0|\[::\]):/, "//localhost:");
      if (!cleaned || /lazy-compilation/i.test(cleaned)) continue;
      if (/\.(?:js|css|map|png|jpe?g|svg|woff2?|ico)(?:$|\?)/i.test(cleaned)) continue;
      let parsed;
      try {
        parsed = new URL(cleaned);
      } catch {
        continue;
      }
      if (!parsed.port) continue;
      const normalized = parsed.origin + (parsed.pathname === "/" ? "/" : parsed.pathname);
      const sameHost = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1";
      const idx = rec.urls.findIndex((u) => {
        try {
          const pu = new URL(u);
          return pu.port === parsed.port && (pu.hostname === parsed.hostname || sameHost && (pu.hostname === "localhost" || pu.hostname === "127.0.0.1"));
        } catch {
          return false;
        }
      });
      if (idx !== -1) rec.urls.splice(idx, 1);
      rec.urls.unshift(normalized);
    }
    rec.urls.sort((a, b) => {
      const aLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(a) ? 1 : 0;
      const bLocal = /^https?:\/\/(?:localhost|127\.0\.0\.1):/i.test(b) ? 1 : 0;
      return aLocal - bLocal;
    });
    if (rec.urls.length > 4) rec.urls.length = 4;
  }
  const combined = rec.partialLine + text.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const parts = combined.split("\n");
  rec.partialLine = parts.pop() || "";
  for (const line of parts) {
    const trimmedEnd = line.replace(/\s+$/, "");
    if (!trimmedEnd) continue;
    rec.logs.push(trimmedEnd);
  }
  if (rec.logs.length > 150) {
    rec.logs.splice(0, rec.logs.length - 150);
  }
}
async function startProjectService(rawCwd, scriptName, activeWorkspace = "", options = {}) {
  const baseCwd = resolve14(uriToPath(String(rawCwd || "").trim()));
  if (!baseCwd || !existsSync17(baseCwd) || !isSafeServiceCwd(baseCwd)) {
    return { ok: false, error: "工作树目录不存在或不可访问" };
  }
  const customCommand = String(options?.customCommand || "").trim();
  const rawSubDir = String(options?.subDir || "").trim();
  let runCwd = baseCwd;
  let pm = "npm";
  let displayCmd = "";
  let dedupeKey = "";
  let spawnCmd = "";
  let spawnArgs = [];
  if (customCommand) {
    const dirRes = resolveRunDirectory(baseCwd, rawSubDir);
    if (!dirRes.ok) return { ok: false, error: dirRes.error || "启动目录无效" };
    runCwd = dirRes.runCwd;
    pm = detectPackageManager(runCwd);
    displayCmd = customCommand;
    dedupeKey = `cmd:${customCommand}`;
    if (process.platform === "win32") {
      spawnCmd = "cmd.exe";
      spawnArgs = ["/d", "/s", "/c", `"${customCommand}"`];
    } else {
      spawnCmd = "/bin/sh";
      spawnArgs = ["-c", customCommand];
    }
  } else {
    const cleanScript = String(scriptName || "").trim();
    if (!cleanScript || !/^[A-Za-z0-9._:@/-]+$/.test(cleanScript)) {
      return { ok: false, error: "无效的启动脚本名称" };
    }
    const info = getProjectDevScripts(baseCwd, rawSubDir);
    if (!info.ok) return { ok: false, error: info.error || "读取项目脚本失败" };
    if (!info.scripts.find((s) => s.name === cleanScript)) {
      return { ok: false, error: `package.json 中未找到脚本 "${cleanScript}"` };
    }
    runCwd = info.runCwd;
    pm = info.packageManager;
    displayCmd = `${pm} run ${cleanScript}`;
    dedupeKey = cleanScript;
    if (process.platform === "win32") {
      spawnCmd = "cmd.exe";
      spawnArgs = ["/d", "/s", "/c", `"${pm} run ${cleanScript}"`];
    } else {
      spawnCmd = pm;
      spawnArgs = ["run", cleanScript];
    }
  }
  hydrateManagedServicesFromDisk();
  const existing = Array.from(managedServices.values()).find(
    (m) => !m.exited && samePath(m.runCwd, runCwd) && m.script === dedupeKey && isPidAlive(m.rootPid)
  );
  if (existing) {
    const result2 = await listRunningServices(activeWorkspace);
    return {
      ok: true,
      rootPid: existing.rootPid,
      command: existing.command,
      message: `${basename9(baseCwd)} 的「${existing.command}」已在运行中`,
      result: result2
    };
  }
  ensurePanelServicesDir();
  const logFile = join16(PANEL_SERVICES_DIR, `svc-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.log`);
  try {
    writeFileSync8(logFile, `$ ${displayCmd}  (${runCwd})
`, "utf-8");
  } catch (err) {
    return { ok: false, error: `创建服务日志文件失败：${err?.message || err}` };
  }
  const env = buildLaunchEnv();
  let child;
  let logFd = null;
  try {
    logFd = openSync2(logFile, "a");
    child = process.platform === "win32" ? spawn5(spawnCmd, spawnArgs, {
      cwd: runCwd,
      env,
      detached: true,
      stdio: ["ignore", logFd, logFd],
      windowsHide: true,
      windowsVerbatimArguments: true
    }) : spawn5(spawnCmd, spawnArgs, {
      cwd: runCwd,
      env,
      detached: true,
      stdio: ["ignore", logFd, logFd]
    });
  } catch (err) {
    safeUnlinkFile(logFile);
    return { ok: false, error: `启动失败：${err?.message || err}` };
  } finally {
    if (logFd !== null) {
      try {
        closeSync2(logFd);
      } catch {
      }
    }
  }
  if (!child.pid) {
    safeUnlinkFile(logFile);
    return { ok: false, error: `无法启动 ${displayCmd}（未获取到进程 PID）` };
  }
  const hostPid = await resolveAntigravityHostPid();
  const rec = {
    rootPid: child.pid,
    hostPid,
    cwd: baseCwd,
    runCwd,
    script: dedupeKey,
    packageManager: pm,
    command: displayCmd,
    startedAt: Date.now(),
    logFile,
    logReadOffset: 0,
    urls: [],
    logs: [],
    partialLine: "",
    exited: false,
    exitCode: null,
    proc: child
  };
  managedServices.set(child.pid, rec);
  persistManagedServicesRegistry();
  if (hostPid > 1) {
    ensureHostWatchdog(hostPid);
  }
  let spawnError = "";
  child.on("error", (err) => {
    spawnError = err?.message || String(err);
    rec.logs.push(`[error] ${spawnError}`);
    rec.exited = true;
    rec.exitCode = -1;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  });
  child.on("exit", (code) => {
    syncManagedServiceLogFromFile(rec);
    if (rec.partialLine.trim()) {
      rec.logs.push(rec.partialLine.trim());
      rec.partialLine = "";
    }
    rec.exited = true;
    rec.exitCode = code ?? 0;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  });
  try {
    child.unref();
  } catch {
  }
  await sleep(200);
  syncManagedServiceLogFromFile(rec);
  if (spawnError || rec.exited && rec.exitCode !== 0) {
    const tail = rec.logs.slice(-3).join(" | ");
    return { ok: false, error: spawnError || `进程启动后立即退出 (code ${rec.exitCode})：${tail}` };
  }
  const result = await listRunningServices(activeWorkspace);
  return {
    ok: true,
    rootPid: child.pid,
    command: displayCmd,
    message: `已启动 ${basename9(baseCwd)}（${displayCmd}）`,
    result
  };
}
function getManagedServiceLogs(rootPid) {
  hydrateManagedServicesFromDisk();
  const rec = managedServices.get(rootPid);
  if (!rec) {
    return {
      ok: false,
      rootPid,
      lines: [],
      exited: false,
      exitCode: null,
      urls: [],
      error: "仅工作台内直接启动的服务支持查看实时日志"
    };
  }
  syncManagedServiceLogFromFile(rec);
  if (!rec.exited && !isPidAlive(rec.rootPid)) {
    rec.exited = true;
    rec.exitedAt = Date.now();
    persistManagedServicesRegistry();
  }
  const lines = rec.partialLine.trim() ? [...rec.logs, rec.partialLine.trim()] : [...rec.logs];
  return {
    ok: true,
    rootPid,
    lines,
    exited: rec.exited,
    exitCode: rec.exitCode,
    urls: [...rec.urls]
  };
}

// src/server/routes/services.ts
function registerServiceRoutes(app2) {
  app2.api("/api/services", async (data) => {
    const workspace = String(data?.workspace || "").trim();
    return await listRunningServices(workspace);
  }, "GET");
  app2.api("/api/services/scripts", async (data) => {
    const cwd = String(data?.cwd || "").trim();
    const subDir = String(data?.subDir || "").trim();
    return getProjectDevScripts(cwd, subDir);
  }, "GET");
  app2.api("/api/services/start", async (data) => {
    const cwd = String(data?.cwd || "").trim();
    const script = String(data?.script || "").trim();
    const subDir = String(data?.subDir || "").trim();
    const customCommand = String(data?.customCommand || "").trim();
    const workspace = String(data?.workspace || "").trim();
    return await startProjectService(cwd, script, workspace, { subDir, customCommand });
  }, "POST");
  app2.api("/api/services/logs", async (data) => {
    const rootPid = Number(data?.rootPid || 0);
    return getManagedServiceLogs(rootPid);
  }, "GET");
  app2.api("/api/services/stop", async (data) => {
    const rootPid = Number(data?.rootPid || 0);
    const workspace = String(data?.workspace || "").trim();
    return await stopRunningService(rootPid, workspace);
  }, "POST");
  app2.api("/api/services/stop-all", async (data) => {
    const workspace = String(data?.workspace || "").trim();
    const rootPids = Array.isArray(data?.rootPids) ? data.rootPids.map(Number).filter((n) => n > 1) : void 0;
    return await stopAllRunningServices(workspace, rootPids);
  }, "POST");
}

// src/server/ai-gateway/routes.ts
import fs5 from "node:fs";
import os5 from "node:os";
import path5 from "node:path";
import { Response } from "sidecar_sdk";

// src/server/ai-gateway/bridge.ts
import http2 from "node:http";
import crypto2 from "node:crypto";

// src/server/ai-gateway/genai_bridge.ts
import crypto from "node:crypto";
function safeParseJsonObject(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      return { value: parsed };
    } catch {
      return { raw };
    }
  }
  return {};
}
function normalizeMimeType(raw) {
  const m = String(raw || "").trim().toLowerCase();
  if (m === "image/jpg") return "image/jpeg";
  return m;
}
function isTextMimeType(mime) {
  return mime.startsWith("text/") || mime === "application/json" || mime === "application/xml" || mime === "application/javascript" || mime === "application/x-javascript" || mime === "application/x-typescript" || mime === "application/x-python-code";
}
function normalizeGeminiSchema(schema, isRoot = true) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return isRoot ? { type: "object", properties: {} } : { type: "string" };
  }
  const out = {};
  for (const [k, v] of Object.entries(schema)) {
    if (k === "nullable" || k === "propertyOrdering" || k === "example") continue;
    if (k === "type") {
      const t = String(v || "").toLowerCase();
      if (t && t !== "type_unspecified") out.type = t;
    } else if (k === "properties" && v && typeof v === "object" && !Array.isArray(v)) {
      const props = {};
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = normalizeGeminiSchema(pv, false);
      }
      out.properties = props;
    } else if (k === "items") {
      out.items = Array.isArray(v) ? v.map((item) => normalizeGeminiSchema(item, false)) : normalizeGeminiSchema(v, false);
    } else if ((k === "anyOf" || k === "oneOf" || k === "allOf") && Array.isArray(v)) {
      out[k] = v.map((item) => normalizeGeminiSchema(item, false));
    } else if (k === "additionalProperties" && v && typeof v === "object") {
      out.additionalProperties = normalizeGeminiSchema(v, false);
    } else {
      out[k] = v;
    }
  }
  if (isRoot) {
    if (!out.type) out.type = "object";
    if (out.type === "object" && !out.properties) out.properties = {};
  }
  return out;
}
function extractInlinePart(part) {
  const inline = part?.inlineData || part?.inline_data;
  if (inline && typeof inline === "object" && inline.data) {
    const mime = normalizeMimeType(inline.mimeType || inline.mime_type || "application/octet-stream");
    const b64 = String(inline.data).replace(/\s+/g, "");
    if (mime.startsWith("image/")) {
      return { type: "image_url", image_url: { url: `data:${mime};base64,${b64}` } };
    }
    if (isTextMimeType(mime)) {
      try {
        const decoded = Buffer.from(b64, "base64").toString("utf8");
        return { type: "text", text: decoded };
      } catch {
      }
    }
    const label = inline.displayName || inline.display_name || mime;
    return { type: "text", text: `[Attached binary file: ${label} (${mime})]` };
  }
  const fileData = part?.fileData || part?.file_data;
  if (fileData && typeof fileData === "object") {
    const uri = String(fileData.fileUri || fileData.file_uri || "").trim();
    const mime = normalizeMimeType(fileData.mimeType || fileData.mime_type || "");
    if (/^https?:\/\//i.test(uri) && (!mime || mime.startsWith("image/"))) {
      return { type: "image_url", image_url: { url: uri } };
    }
    if (uri) {
      return { type: "text", text: `[Attached file URI: ${uri}${mime ? ` (${mime})` : ""}]` };
    }
  }
  return null;
}
function genaiToOpenaiRequest(modelId, genaiBody, isStream) {
  const messages = [];
  const sysInst = genaiBody?.systemInstruction || genaiBody?.system_instruction;
  if (sysInst) {
    const sysParts = Array.isArray(sysInst.parts) ? sysInst.parts : typeof sysInst === "string" ? [{ text: sysInst }] : [];
    const sysText = sysParts.map((p) => typeof p === "string" ? p : typeof p?.text === "string" ? p.text : "").filter(Boolean).join("\n\n");
    if (sysText.trim()) {
      messages.push({ role: "system", content: sysText });
    }
  }
  const pendingCallIds = /* @__PURE__ */ new Map();
  const pushCallId = (name, id) => {
    const key = String(name || "tool");
    if (!pendingCallIds.has(key)) pendingCallIds.set(key, []);
    pendingCallIds.get(key).push(id);
  };
  const shiftCallId = (name) => {
    const key = String(name || "tool");
    const q = pendingCallIds.get(key);
    if (q && q.length > 0) return q.shift();
    return `call_${crypto.randomBytes(8).toString("hex")}`;
  };
  const contents = Array.isArray(genaiBody?.contents) ? genaiBody.contents : [];
  for (const turn of contents) {
    if (!turn || typeof turn !== "object") continue;
    const role = turn.role === "model" || turn.role === "assistant" ? "assistant" : "user";
    const parts = Array.isArray(turn.parts) ? turn.parts : [];
    if (role === "assistant") {
      const textChunks = [];
      const toolCalls = [];
      for (const p of parts) {
        if (!p || typeof p !== "object") continue;
        if (p.thought === true && !p.functionCall && !p.function_call) continue;
        if (typeof p.text === "string" && p.text.length > 0) {
          textChunks.push(p.text);
        }
        const fc = p.functionCall || p.function_call;
        if (fc && typeof fc === "object" && fc.name) {
          const id = String(fc.id || `call_${crypto.randomBytes(8).toString("hex")}`);
          pushCallId(fc.name, id);
          toolCalls.push({
            id,
            type: "function",
            function: {
              name: String(fc.name),
              arguments: JSON.stringify(fc.args ?? {})
            }
          });
        }
      }
      const joinedText = textChunks.join("");
      if (joinedText || toolCalls.length > 0) {
        const msg = {
          role: "assistant",
          content: joinedText || (toolCalls.length > 0 ? null : "")
        };
        if (toolCalls.length > 0) msg.tool_calls = toolCalls;
        messages.push(msg);
      }
      continue;
    }
    const toolMsgs = [];
    const userParts = [];
    for (const p of parts) {
      if (!p || typeof p !== "object") continue;
      const fr = p.functionResponse || p.function_response;
      if (fr && typeof fr === "object") {
        const fnName = String(fr.name || "tool");
        const callId = fr.id ? String(fr.id) : shiftCallId(fnName);
        const respText = typeof fr.response === "string" ? fr.response : JSON.stringify(fr.response ?? {});
        const extraParts = [];
        if (Array.isArray(fr.parts)) {
          for (const fp of fr.parts) {
            const converted = extractInlinePart(fp);
            if (converted) extraParts.push(converted);
            else if (typeof fp?.text === "string" && fp.text) {
              extraParts.push({ type: "text", text: fp.text });
            }
          }
        }
        const hasImages = extraParts.some((ep) => ep.type === "image_url");
        let toolContent;
        if (hasImages) {
          toolContent = [];
          if (respText) toolContent.push({ type: "text", text: respText });
          toolContent.push(...extraParts);
        } else if (extraParts.length > 0) {
          const extraText = extraParts.map((ep) => ep.text || "").filter(Boolean).join("\n");
          toolContent = [respText, extraText].filter(Boolean).join("\n");
        } else {
          toolContent = respText;
        }
        toolMsgs.push({
          role: "tool",
          tool_call_id: callId,
          name: fnName,
          content: toolContent
        });
        continue;
      }
      if (typeof p.text === "string" && p.text.length > 0) {
        userParts.push({ type: "text", text: p.text });
        continue;
      }
      const media = extractInlinePart(p);
      if (media) userParts.push(media);
    }
    for (const tm of toolMsgs) messages.push(tm);
    if (userParts.length > 0) {
      const content = userParts.length === 1 && userParts[0].type === "text" ? userParts[0].text : userParts;
      messages.push({ role: "user", content });
    }
  }
  const genCfg = genaiBody?.generationConfig || genaiBody?.generation_config || {};
  const out = {
    model: modelId,
    messages,
    stream: Boolean(isStream)
  };
  const maxOut = Number(genCfg.maxOutputTokens ?? genCfg.max_output_tokens);
  if (Number.isFinite(maxOut) && maxOut > 0) out.max_tokens = Math.trunc(maxOut);
  if (typeof genCfg.temperature === "number" && Number.isFinite(genCfg.temperature)) {
    out.temperature = genCfg.temperature;
  }
  const topP = genCfg.topP ?? genCfg.top_p;
  if (typeof topP === "number" && Number.isFinite(topP)) {
    out.top_p = topP;
  }
  const stops = genCfg.stopSequences || genCfg.stop_sequences;
  if (Array.isArray(stops) && stops.length > 0) {
    const cleanStops = stops.filter((s) => typeof s === "string" && s.length > 0);
    if (cleanStops.length > 0) out.stop = cleanStops;
  }
  const thinkCfg = genCfg.thinkingConfig || genCfg.thinking_config;
  if (thinkCfg && typeof thinkCfg === "object") {
    const budget = Number(thinkCfg.thinkingBudget ?? thinkCfg.thinking_budget);
    const level = String(thinkCfg.thinkingLevel ?? thinkCfg.thinking_level ?? "").trim().toLowerCase();
    if (Number.isFinite(budget) && budget > 0) {
      out.thinking = { type: "enabled", budget_tokens: Math.trunc(budget) };
    } else if (level && ["minimal", "low", "medium", "high"].includes(level)) {
      out.reasoning_effort = level;
    }
  }
  const rawTools = Array.isArray(genaiBody?.tools) ? genaiBody.tools : [];
  const openaiTools = [];
  for (const t of rawTools) {
    if (!t || typeof t !== "object") continue;
    const decls = t.functionDeclarations || t.function_declarations;
    if (!Array.isArray(decls)) continue;
    for (const d of decls) {
      if (!d || typeof d !== "object" || !d.name) continue;
      const rawSchema = d.parametersJsonSchema || d.parameters_json_schema || d.parameters;
      openaiTools.push({
        type: "function",
        function: {
          name: String(d.name),
          description: typeof d.description === "string" ? d.description : "",
          parameters: normalizeGeminiSchema(rawSchema, true)
        }
      });
    }
  }
  if (openaiTools.length > 0) {
    out.tools = openaiTools;
    const toolCfg = genaiBody?.toolConfig || genaiBody?.tool_config;
    const fcc = toolCfg?.functionCallingConfig || toolCfg?.function_calling_config;
    if (fcc && typeof fcc === "object") {
      const mode = String(fcc.mode || "").toUpperCase();
      const allowed = Array.isArray(fcc.allowedFunctionNames || fcc.allowed_function_names) ? fcc.allowedFunctionNames || fcc.allowed_function_names : [];
      if (mode === "NONE") out.tool_choice = "none";
      else if (mode === "ANY") {
        out.tool_choice = allowed.length === 1 ? { type: "function", function: { name: String(allowed[0]) } } : "required";
      } else if (mode === "AUTO") {
        out.tool_choice = "auto";
      }
    }
  }
  return out;
}
function flattenToolImagesForOpenai(messages) {
  const out = [];
  let pendingImages = [];
  const flushImages = () => {
    if (pendingImages.length === 0) return;
    out.push({
      role: "user",
      content: [
        { type: "text", text: "[Tool output image(s) attached below]" },
        ...pendingImages
      ]
    });
    pendingImages = [];
  };
  for (const msg of messages) {
    if (msg.role === "tool" && Array.isArray(msg.content)) {
      const textParts = [];
      for (const p of msg.content) {
        if (p?.type === "image_url") pendingImages.push(p);
        else if (typeof p?.text === "string" && p.text) textParts.push(p.text);
      }
      out.push({
        ...msg,
        content: textParts.join("\n") || "(see attached image below)"
      });
      continue;
    }
    if (msg.role !== "tool") flushImages();
    out.push(msg);
  }
  flushImages();
  return out;
}
function convertErrorToGenai(status, rawText) {
  let message = rawText || `Upstream error (${status})`;
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.error?.message) message = String(parsed.error.message);
    else if (typeof parsed?.message === "string") message = parsed.message;
  } catch {
  }
  const statusMap = {
    400: "INVALID_ARGUMENT",
    401: "UNAUTHENTICATED",
    403: "PERMISSION_DENIED",
    404: "NOT_FOUND",
    422: "RESOURCE_EXHAUSTED",
    429: "RESOURCE_EXHAUSTED",
    500: "INTERNAL",
    503: "UNAVAILABLE"
  };
  return {
    error: {
      code: Number(status) || 500,
      message,
      status: statusMap[status] || "UNKNOWN"
    }
  };
}
function mapFinishReasonToGenai(reason) {
  if (reason === "max_tokens" || reason === "length") return "MAX_TOKENS";
  if (reason === "content_filter") return "SAFETY";
  return "STOP";
}
function mapAnthropicUsageToGenai(u) {
  if (!u || typeof u !== "object") return void 0;
  const baseIn = Number(u.input_tokens || 0);
  const cacheCreate = Number(u.cache_creation_input_tokens || 0);
  const cacheRead = Number(u.cache_read_input_tokens || 0);
  const promptTokenCount = baseIn + cacheCreate + cacheRead;
  const candidatesTokenCount = Number(u.output_tokens || 0);
  const out = {
    promptTokenCount,
    candidatesTokenCount,
    totalTokenCount: promptTokenCount + candidatesTokenCount
  };
  if (cacheRead > 0) out.cachedContentTokenCount = cacheRead;
  return out;
}
function mapOpenaiUsageToGenai(u) {
  if (!u || typeof u !== "object") return void 0;
  const promptTokenCount = Number(u.prompt_tokens || 0);
  const candidatesTokenCount = Number(u.completion_tokens || 0);
  const totalTokenCount = Number(u.total_tokens || promptTokenCount + candidatesTokenCount);
  const out = { promptTokenCount, candidatesTokenCount, totalTokenCount };
  const cached = Number(u.prompt_tokens_details?.cached_tokens || 0);
  if (cached > 0) out.cachedContentTokenCount = cached;
  return out;
}
function makeGenaiChunk({ parts = [], finishReason, usageMetadata, modelVersion }) {
  const candidate = {
    index: 0,
    content: { role: "model", parts }
  };
  if (finishReason) candidate.finishReason = finishReason;
  const obj = { candidates: [candidate] };
  if (usageMetadata) obj.usageMetadata = usageMetadata;
  if (modelVersion) obj.modelVersion = modelVersion;
  return obj;
}
function writeGenaiStreamHeaders(res, useSse) {
  if (useSse) {
    res.writeHead(200, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache, no-transform",
      "connection": "keep-alive",
      "x-accel-buffering": "no"
    });
  } else {
    res.writeHead(200, {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-cache, no-transform"
    });
  }
}
function anthropicToGenaiResponse(anth, fallbackModel) {
  const blocks = Array.isArray(anth?.content) ? anth.content : [];
  const parts = [];
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "thinking" && b.thinking) {
      parts.push({ text: String(b.thinking), thought: true });
    } else if (b.type === "text" && b.text) {
      parts.push({ text: String(b.text) });
    } else if (b.type === "tool_use") {
      parts.push({
        functionCall: {
          id: String(b.id || `call_${crypto.randomBytes(8).toString("hex")}`),
          name: String(b.name || "tool"),
          args: safeParseJsonObject(b.input)
        }
      });
    }
  }
  return makeGenaiChunk({
    parts,
    finishReason: mapFinishReasonToGenai(anth?.stop_reason),
    usageMetadata: mapAnthropicUsageToGenai(anth?.usage),
    modelVersion: anth?.model || fallbackModel
  });
}
async function pipeAnthropicStreamToGenai(upstreamResp, res, fallbackModel, useSse) {
  writeGenaiStreamHeaders(res, useSse);
  const bufferedChunks = [];
  let modelVersion = fallbackModel;
  let finalStopReason = null;
  let finished = false;
  const usageState = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const blockMap = /* @__PURE__ */ new Map();
  const emitChunk = (chunk) => {
    if (res.writableEnded) return;
    if (useSse) res.write(`data: ${JSON.stringify(chunk)}

`);
    else bufferedChunks.push(chunk);
  };
  const handleEvent = (eventName, dataStr) => {
    if (!dataStr || dataStr === "[DONE]") return;
    let ev;
    try {
      ev = JSON.parse(dataStr);
    } catch {
      return;
    }
    const type = ev.type || eventName;
    if (type === "message_start") {
      const msg = ev.message || {};
      if (msg.model) modelVersion = String(msg.model);
      if (msg.usage) {
        if (typeof msg.usage.input_tokens === "number") usageState.input_tokens = msg.usage.input_tokens;
        if (typeof msg.usage.output_tokens === "number") usageState.output_tokens = msg.usage.output_tokens;
        if (typeof msg.usage.cache_creation_input_tokens === "number") usageState.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens;
        if (typeof msg.usage.cache_read_input_tokens === "number") usageState.cache_read_input_tokens = msg.usage.cache_read_input_tokens;
      }
      return;
    }
    if (type === "content_block_start") {
      const idx = ev.index ?? 0;
      const cb = ev.content_block || {};
      if (cb.type === "tool_use") {
        blockMap.set(idx, {
          type: "tool_use",
          id: String(cb.id || `call_${crypto.randomBytes(8).toString("hex")}`),
          name: String(cb.name || "tool"),
          initialInput: cb.input,
          jsonBuf: ""
        });
      } else if (cb.type === "text") {
        blockMap.set(idx, { type: "text" });
        if (typeof cb.text === "string" && cb.text) {
          emitChunk(makeGenaiChunk({ parts: [{ text: cb.text }], modelVersion }));
        }
      } else if (cb.type === "thinking") {
        blockMap.set(idx, { type: "thinking" });
        if (typeof cb.thinking === "string" && cb.thinking) {
          emitChunk(makeGenaiChunk({ parts: [{ text: cb.thinking, thought: true }], modelVersion }));
        }
      }
      return;
    }
    if (type === "content_block_delta") {
      const idx = ev.index ?? 0;
      const delta = ev.delta || {};
      if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
        emitChunk(makeGenaiChunk({ parts: [{ text: delta.text }], modelVersion }));
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
        emitChunk(makeGenaiChunk({ parts: [{ text: delta.thinking, thought: true }], modelVersion }));
      } else if (delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        const info = blockMap.get(idx);
        if (info && info.type === "tool_use") info.jsonBuf += delta.partial_json;
      }
      return;
    }
    if (type === "content_block_stop") {
      const idx = ev.index ?? 0;
      const info = blockMap.get(idx);
      if (info && info.type === "tool_use") {
        const args = info.jsonBuf ? safeParseJsonObject(info.jsonBuf) : safeParseJsonObject(info.initialInput);
        emitChunk(makeGenaiChunk({
          parts: [{ functionCall: { id: info.id, name: info.name, args } }],
          modelVersion
        }));
        blockMap.delete(idx);
      }
      return;
    }
    if (type === "message_delta") {
      if (ev.usage) {
        if (typeof ev.usage.input_tokens === "number" && ev.usage.input_tokens > 0) usageState.input_tokens = ev.usage.input_tokens;
        if (typeof ev.usage.output_tokens === "number") usageState.output_tokens = ev.usage.output_tokens;
        if (typeof ev.usage.cache_creation_input_tokens === "number") usageState.cache_creation_input_tokens = ev.usage.cache_creation_input_tokens;
        if (typeof ev.usage.cache_read_input_tokens === "number") usageState.cache_read_input_tokens = ev.usage.cache_read_input_tokens;
      }
      if (ev.delta?.stop_reason) finalStopReason = ev.delta.stop_reason;
      return;
    }
    if (type === "message_stop") {
      if (!finished) {
        finished = true;
        emitChunk(makeGenaiChunk({
          parts: [],
          finishReason: mapFinishReasonToGenai(finalStopReason),
          usageMetadata: mapAnthropicUsageToGenai(usageState),
          modelVersion
        }));
      }
    }
  };
  const reader = upstreamResp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "";
  let dataLines = [];
  const flushEvent = () => {
    if (dataLines.length > 0) {
      handleEvent(currentEvent, dataLines.join("\n"));
      dataLines = [];
    }
    currentEvent = "";
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line === "") flushEvent();
        else if (line.startsWith("event:")) currentEvent = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
    }
    if (buffer.trim().startsWith("data:")) dataLines.push(buffer.trim().slice(5).trimStart());
    flushEvent();
    if (!finished) {
      finished = true;
      emitChunk(makeGenaiChunk({
        parts: [],
        finishReason: mapFinishReasonToGenai(finalStopReason),
        usageMetadata: mapAnthropicUsageToGenai(usageState),
        modelVersion
      }));
    }
  } finally {
    if (!res.writableEnded) {
      if (!useSse) res.write(JSON.stringify(bufferedChunks));
      res.end();
    }
  }
}
function openaiToGenaiResponse(openaiObj, fallbackModel) {
  const choice = openaiObj?.choices?.[0] || {};
  const msg = choice.message || {};
  const parts = [];
  const reasoning = msg.reasoning_content || msg.reasoning;
  if (typeof reasoning === "string" && reasoning) {
    parts.push({ text: reasoning, thought: true });
  }
  if (typeof msg.content === "string" && msg.content) {
    parts.push({ text: msg.content });
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (!tc || typeof tc !== "object") continue;
      const fn = tc.function || {};
      parts.push({
        functionCall: {
          id: String(tc.id || `call_${crypto.randomBytes(8).toString("hex")}`),
          name: String(fn.name || tc.name || "tool"),
          args: safeParseJsonObject(fn.arguments ?? tc.arguments)
        }
      });
    }
  }
  return makeGenaiChunk({
    parts,
    finishReason: mapFinishReasonToGenai(choice.finish_reason),
    usageMetadata: mapOpenaiUsageToGenai(openaiObj?.usage),
    modelVersion: openaiObj?.model || fallbackModel
  });
}
async function pipeOpenaiStreamToGenai(upstreamResp, res, fallbackModel, useSse) {
  writeGenaiStreamHeaders(res, useSse);
  const bufferedChunks = [];
  let modelVersion = fallbackModel;
  let finalFinishReason = null;
  let usageMetadata = void 0;
  let finished = false;
  const toolAccum = /* @__PURE__ */ new Map();
  const emitChunk = (chunk) => {
    if (res.writableEnded) return;
    if (useSse) res.write(`data: ${JSON.stringify(chunk)}

`);
    else bufferedChunks.push(chunk);
  };
  const flushToolCalls = () => {
    if (toolAccum.size === 0) return;
    const sorted = [...toolAccum.entries()].sort((a, b) => a[0] - b[0]);
    const parts = sorted.map(([, tc]) => ({
      functionCall: {
        id: tc.id || `call_${crypto.randomBytes(8).toString("hex")}`,
        name: tc.name || "tool",
        args: safeParseJsonObject(tc.argsBuf)
      }
    }));
    toolAccum.clear();
    emitChunk(makeGenaiChunk({ parts, modelVersion }));
  };
  const handleData = (dataStr) => {
    if (!dataStr || dataStr === "[DONE]") return;
    let ev;
    try {
      ev = JSON.parse(dataStr);
    } catch {
      return;
    }
    if (ev.model) modelVersion = String(ev.model);
    if (ev.usage) usageMetadata = mapOpenaiUsageToGenai(ev.usage);
    const choice = ev.choices?.[0];
    if (!choice) return;
    const delta = choice.delta || {};
    const reasoning = delta.reasoning_content || delta.reasoning;
    if (typeof reasoning === "string" && reasoning) {
      emitChunk(makeGenaiChunk({ parts: [{ text: reasoning, thought: true }], modelVersion }));
    }
    if (typeof delta.content === "string" && delta.content) {
      emitChunk(makeGenaiChunk({ parts: [{ text: delta.content }], modelVersion }));
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === "number" ? tc.index : 0;
        let entry = toolAccum.get(idx);
        if (!entry) {
          entry = { id: "", name: "", argsBuf: "" };
          toolAccum.set(idx, entry);
        }
        if (tc.id) entry.id = String(tc.id);
        if (tc.function?.name) entry.name += String(tc.function.name);
        if (typeof tc.function?.arguments === "string") entry.argsBuf += tc.function.arguments;
      }
    }
    if (choice.finish_reason) {
      finalFinishReason = choice.finish_reason;
    }
  };
  const reader = upstreamResp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line.startsWith("data:")) handleData(line.slice(5).trimStart());
      }
    }
    if (buffer.trim().startsWith("data:")) handleData(buffer.trim().slice(5).trimStart());
    flushToolCalls();
    if (!finished) {
      finished = true;
      emitChunk(makeGenaiChunk({
        parts: [],
        finishReason: mapFinishReasonToGenai(finalFinishReason),
        usageMetadata,
        modelVersion
      }));
    }
  } finally {
    if (!res.writableEnded) {
      if (!useSse) res.write(JSON.stringify(bufferedChunks));
      res.end();
    }
  }
}

// src/server/ai-gateway/bridge.ts
var MODELS_TTL_MS = 5 * 60 * 1e3;
var MAX_BODY_BYTES = 64 * 1024 * 1024;
function normalizeUpstreamBase(raw) {
  const s = String(raw || "").trim().replace(/\/+$/, "");
  if (!s) return "";
  return s.replace(/\/v1$/i, "");
}
function extractApiKey(req, fallbackKey = "") {
  const auth = req.headers["authorization"];
  if (typeof auth === "string" && auth.trim()) {
    const m = auth.trim().match(/^Bearer\s+(.+)$/i);
    const key = (m ? m[1] : auth).trim();
    if (key && key !== "sk-bridge") return key;
  }
  const xKey = req.headers["x-api-key"] || req.headers["x-goog-api-key"];
  if (typeof xKey === "string" && xKey.trim() && xKey.trim() !== "sk-bridge") {
    return xKey.trim();
  }
  try {
    const qKey = new URL(req.url || "/", "http://localhost").searchParams.get("key");
    if (qKey && qKey.trim() && qKey.trim() !== "sk-bridge") return qKey.trim();
  } catch {
  }
  return String(fallbackKey || "").trim();
}
function hashKey(key) {
  return crypto2.createHash("sha256").update(key || "").digest("hex").slice(0, 16);
}
async function readBody(req) {
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    total += chunk.length;
    if (total > MAX_BODY_BYTES) {
      const err = new Error("Request body too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body)
  });
  res.end(body);
}
function safeParseJsonObject2(raw) {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
      return { value: parsed };
    } catch {
      return { raw };
    }
  }
  return {};
}
function normalizeSchema(schema) {
  if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
    return { type: "object", properties: {} };
  }
  const out = { ...schema };
  if (!out.type) out.type = "object";
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}
function convertImageUrl(imageUrlObj) {
  const url = typeof imageUrlObj === "string" ? imageUrlObj : imageUrlObj?.url;
  if (typeof url !== "string" || !url.trim()) return null;
  const dataMatch = url.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataMatch) {
    let mediaType = dataMatch[1].trim().toLowerCase();
    if (mediaType === "image/jpg") mediaType = "image/jpeg";
    return {
      type: "image",
      source: {
        type: "base64",
        media_type: mediaType,
        data: dataMatch[2].replace(/\s+/g, "")
      }
    };
  }
  if (/^https?:\/\//i.test(url)) {
    return { type: "image", source: { type: "url", url } };
  }
  return null;
}
function extractTextFromContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content.map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object" && (part.type === "text" || part.type === "input_text")) {
        return String(part.text ?? "");
      }
      return "";
    }).filter(Boolean).join("\n");
  }
  return "";
}
function convertContentPartsToBlocks(content) {
  if (typeof content === "string") {
    return content ? [{ type: "text", text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const blocks = [];
  for (const part of content) {
    if (typeof part === "string") {
      if (part) blocks.push({ type: "text", text: part });
      continue;
    }
    if (!part || typeof part !== "object") continue;
    if (part.type === "text" || part.type === "input_text") {
      const t = String(part.text ?? "");
      if (t) blocks.push({ type: "text", text: t });
    } else if (part.type === "image_url") {
      const img = convertImageUrl(part.image_url);
      if (img) blocks.push(img);
    } else if (part.type === "image" && part.source) {
      blocks.push(part);
    }
  }
  return blocks;
}
function convertToolResultContent(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const blocks = convertContentPartsToBlocks(content);
    if (blocks.length > 0) return blocks;
    return JSON.stringify(content);
  }
  if (content === null || content === void 0) return "";
  return typeof content === "object" ? JSON.stringify(content) : String(content);
}
function openaiToAnthropicRequest(body, modelConfig = null) {
  const systemParts = [];
  const rawTurns = [];
  const messages = Array.isArray(body.messages) ? body.messages : [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const role = msg.role;
    if (role === "system" || role === "developer") {
      const txt = extractTextFromContent(msg.content);
      if (txt.trim()) systemParts.push(txt);
      continue;
    }
    if (role === "user") {
      const blocks = convertContentPartsToBlocks(msg.content);
      if (blocks.length > 0) rawTurns.push({ role: "user", content: blocks });
      continue;
    }
    if (role === "assistant") {
      const blocks = [...convertContentPartsToBlocks(msg.content)];
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (!tc || typeof tc !== "object") continue;
          const fn = tc.function || {};
          blocks.push({
            type: "tool_use",
            id: String(tc.id || `toolu_${crypto2.randomBytes(10).toString("hex")}`),
            name: String(fn.name || tc.name || "tool"),
            input: safeParseJsonObject2(fn.arguments ?? tc.arguments)
          });
        }
      } else if (msg.function_call && typeof msg.function_call === "object") {
        blocks.push({
          type: "tool_use",
          id: `toolu_${crypto2.randomBytes(10).toString("hex")}`,
          name: String(msg.function_call.name || "function"),
          input: safeParseJsonObject2(msg.function_call.arguments)
        });
      }
      if (blocks.length > 0) rawTurns.push({ role: "assistant", content: blocks });
      continue;
    }
    if (role === "tool" || role === "function") {
      const toolUseId = String(msg.tool_call_id || msg.id || `toolu_${crypto2.randomBytes(8).toString("hex")}`);
      rawTurns.push({
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: toolUseId,
            content: convertToolResultContent(msg.content)
          }
        ]
      });
    }
  }
  const merged = [];
  for (const turn of rawTurns) {
    const prev = merged[merged.length - 1];
    if (prev && prev.role === turn.role) {
      prev.content.push(...turn.content);
    } else {
      merged.push({ role: turn.role, content: [...turn.content] });
    }
  }
  if (merged.length === 0 || merged[0].role !== "user") {
    merged.unshift({ role: "user", content: [{ type: "text", text: "." }] });
  }
  let maxTokens = Number(body.max_completion_tokens ?? body.max_tokens ?? 16384);
  if (!Number.isFinite(maxTokens) || maxTokens < 1) maxTokens = 16384;
  maxTokens = Math.trunc(maxTokens);
  const out = {
    model: body.model,
    max_tokens: maxTokens,
    messages: merged,
    stream: Boolean(body.stream)
  };
  if (systemParts.length > 0) {
    out.system = systemParts.join("\n\n");
  }
  const effortBudgets = { minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: 32768 };
  const configuredEffort = typeof modelConfig?.defaultEffort === "string" ? modelConfig.defaultEffort.trim().toLowerCase() : "";
  let thinkingEnabled = false;
  if (configuredEffort === "off" || configuredEffort === "none") {
    out.thinking = { type: "disabled" };
  } else if (configuredEffort && effortBudgets[configuredEffort] && maxTokens > 1024) {
    let budget = effortBudgets[configuredEffort];
    if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6));
    if (budget < maxTokens && budget >= 1024) {
      out.thinking = { type: "enabled", budget_tokens: budget };
      thinkingEnabled = true;
    }
  } else if (body.thinking && typeof body.thinking === "object" && body.thinking.type === "disabled") {
    out.thinking = { type: "disabled" };
  } else if (body.thinking && typeof body.thinking === "object" && body.thinking.type === "enabled") {
    let budget = Number(body.thinking.budget_tokens || 8192);
    if (!Number.isFinite(budget) || budget < 1024) budget = 2048;
    if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6));
    if (budget < maxTokens && budget >= 1024) {
      out.thinking = { type: "enabled", budget_tokens: Math.trunc(budget) };
      thinkingEnabled = true;
    }
  } else {
    const clientEffort = (typeof body.reasoning_effort === "string" && body.reasoning_effort.trim() || typeof body.reasoning?.effort === "string" && body.reasoning.effort.trim() || "").toLowerCase();
    if (clientEffort === "none" || clientEffort === "off") {
      out.thinking = { type: "disabled" };
    } else if (clientEffort && effortBudgets[clientEffort] && maxTokens > 1024) {
      let budget = effortBudgets[clientEffort];
      if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6));
      if (budget < maxTokens && budget >= 1024) {
        out.thinking = { type: "enabled", budget_tokens: budget };
        thinkingEnabled = true;
      }
    }
  }
  if (!thinkingEnabled) {
    if (typeof body.temperature === "number" && Number.isFinite(body.temperature)) {
      out.temperature = Math.max(0, Math.min(1, body.temperature));
    }
    if (typeof body.top_p === "number" && Number.isFinite(body.top_p)) {
      out.top_p = body.top_p;
    }
  }
  if (typeof body.stop === "string" && body.stop) {
    out.stop_sequences = [body.stop];
  } else if (Array.isArray(body.stop)) {
    const stops = body.stop.filter((s) => typeof s === "string" && s.length > 0);
    if (stops.length > 0) out.stop_sequences = stops;
  }
  const toolChoiceNone = body.tool_choice === "none";
  if (!toolChoiceNone && Array.isArray(body.tools) && body.tools.length > 0) {
    const tools = [];
    for (const t of body.tools) {
      if (!t || typeof t !== "object") continue;
      if (t.type === "function" && t.function) {
        tools.push({
          name: String(t.function.name || "tool"),
          description: typeof t.function.description === "string" ? t.function.description : "",
          input_schema: normalizeSchema(t.function.parameters)
        });
      } else if (t.name && t.input_schema) {
        tools.push(t);
      }
    }
    if (tools.length > 0) {
      out.tools = tools;
      if (body.tool_choice === "auto") out.tool_choice = { type: "auto" };
      else if (body.tool_choice === "required") out.tool_choice = { type: "any" };
      else if (body.tool_choice && typeof body.tool_choice === "object") {
        const fnName = body.tool_choice.function?.name || body.tool_choice.name;
        if (fnName) out.tool_choice = { type: "tool", name: String(fnName) };
      }
    }
  }
  return out;
}
function mapStopReason(stopReason, hasToolCalls) {
  if (stopReason === "tool_use" || hasToolCalls) return "tool_calls";
  if (stopReason === "max_tokens") return "length";
  if (stopReason === "end_turn" || stopReason === "stop_sequence") return "stop";
  return "stop";
}
function mapUsage(u) {
  if (!u || typeof u !== "object") return void 0;
  const baseIn = Number(u.input_tokens || 0);
  const cacheCreate = Number(u.cache_creation_input_tokens || 0);
  const cacheRead = Number(u.cache_read_input_tokens || 0);
  const promptTokens = baseIn + cacheCreate + cacheRead;
  const completionTokens = Number(u.output_tokens || 0);
  const out = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens
  };
  if (cacheRead > 0) out.prompt_tokens_details = { cached_tokens: cacheRead };
  return out;
}
function anthropicToOpenaiResponse(anth, fallbackModel) {
  const blocks = Array.isArray(anth?.content) ? anth.content : [];
  let text = "";
  let reasoning = "";
  const toolCalls = [];
  for (const b of blocks) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text") text += String(b.text ?? "");
    else if (b.type === "thinking") reasoning += String(b.thinking ?? "");
    else if (b.type === "tool_use") {
      toolCalls.push({
        id: String(b.id || `call_${crypto2.randomBytes(8).toString("hex")}`),
        type: "function",
        function: {
          name: String(b.name || "tool"),
          arguments: JSON.stringify(b.input ?? {})
        }
      });
    }
  }
  const message = {
    role: "assistant",
    content: text || (toolCalls.length > 0 ? null : "")
  };
  if (reasoning) message.reasoning_content = reasoning;
  if (toolCalls.length > 0) message.tool_calls = toolCalls;
  const id = typeof anth?.id === "string" && anth.id ? anth.id.replace(/^msg_/, "chatcmpl-") : `chatcmpl-${crypto2.randomBytes(12).toString("hex")}`;
  const resp = {
    id,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1e3),
    model: anth?.model || fallbackModel,
    choices: [{ index: 0, message, finish_reason: mapStopReason(anth?.stop_reason, toolCalls.length > 0) }]
  };
  const usage = mapUsage(anth?.usage);
  if (usage) resp.usage = usage;
  return resp;
}
function convertAnthropicErrorToOpenai(status, rawText) {
  let message = rawText || `Upstream error (${status})`;
  let type = "upstream_error";
  let code = String(status);
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.error) {
      message = parsed.error.message || message;
      type = parsed.error.type || type;
      code = parsed.error.code || code;
    }
  } catch {
  }
  return { error: { message, type, code } };
}
async function pipeAnthropicStreamToOpenai(upstreamResp, res, fallbackModel, includeUsage) {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    "connection": "keep-alive",
    "x-accel-buffering": "no"
  });
  let completionId = `chatcmpl-${crypto2.randomBytes(12).toString("hex")}`;
  let modelName = fallbackModel;
  const created = Math.floor(Date.now() / 1e3);
  let sentRole = false;
  let nextToolCallIndex = 0;
  let hadToolCalls = false;
  let finished = false;
  let finalStopReason = null;
  const usageState = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  const blockMap = /* @__PURE__ */ new Map();
  const writeChunk = (payload) => {
    if (res.writableEnded) return;
    res.write(`data: ${JSON.stringify(payload)}

`);
  };
  const emitDelta = (delta, finishReason = null) => {
    writeChunk({
      id: completionId,
      object: "chat.completion.chunk",
      created,
      model: modelName,
      choices: [{ index: 0, delta, finish_reason: finishReason }]
    });
  };
  const ensureRole = () => {
    if (!sentRole) {
      sentRole = true;
      emitDelta({ role: "assistant" }, null);
    }
  };
  const handleEvent = (eventName, dataStr) => {
    if (!dataStr || dataStr === "[DONE]") return;
    let ev;
    try {
      ev = JSON.parse(dataStr);
    } catch {
      return;
    }
    const type = ev.type || eventName;
    if (type === "message_start") {
      const msg = ev.message || {};
      if (msg.id) completionId = String(msg.id).replace(/^msg_/, "chatcmpl-");
      if (msg.model) modelName = String(msg.model);
      if (msg.usage) {
        if (typeof msg.usage.input_tokens === "number") usageState.input_tokens = msg.usage.input_tokens;
        if (typeof msg.usage.output_tokens === "number") usageState.output_tokens = msg.usage.output_tokens;
        if (typeof msg.usage.cache_creation_input_tokens === "number") usageState.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens;
        if (typeof msg.usage.cache_read_input_tokens === "number") usageState.cache_read_input_tokens = msg.usage.cache_read_input_tokens;
      }
      ensureRole();
      return;
    }
    if (type === "content_block_start") {
      ensureRole();
      const idx = ev.index ?? 0;
      const cb = ev.content_block || {};
      if (cb.type === "tool_use") {
        const tcIdx = nextToolCallIndex++;
        hadToolCalls = true;
        blockMap.set(idx, { type: "tool_use", tcIdx, initialInput: cb.input, hasJsonDelta: false });
        emitDelta({
          tool_calls: [{
            index: tcIdx,
            id: String(cb.id || `call_${crypto2.randomBytes(8).toString("hex")}`),
            type: "function",
            function: { name: String(cb.name || "tool"), arguments: "" }
          }]
        });
      } else if (cb.type === "text") {
        blockMap.set(idx, { type: "text" });
        if (typeof cb.text === "string" && cb.text) emitDelta({ content: cb.text });
      } else if (cb.type === "thinking") {
        blockMap.set(idx, { type: "thinking" });
        if (typeof cb.thinking === "string" && cb.thinking) emitDelta({ reasoning_content: cb.thinking });
      }
      return;
    }
    if (type === "content_block_delta") {
      ensureRole();
      const idx = ev.index ?? 0;
      const delta = ev.delta || {};
      if (delta.type === "text_delta" && typeof delta.text === "string" && delta.text) {
        emitDelta({ content: delta.text });
      } else if (delta.type === "thinking_delta" && typeof delta.thinking === "string" && delta.thinking) {
        emitDelta({ reasoning_content: delta.thinking });
      } else if (delta.type === "input_json_delta") {
        const info = blockMap.get(idx);
        const tcIdx = info ? info.tcIdx : Math.max(0, nextToolCallIndex - 1);
        const part = typeof delta.partial_json === "string" ? delta.partial_json : "";
        if (part) {
          if (info) info.hasJsonDelta = true;
          emitDelta({ tool_calls: [{ index: tcIdx, function: { arguments: part } }] });
        }
      }
      return;
    }
    if (type === "content_block_stop") {
      const idx = ev.index ?? 0;
      const info = blockMap.get(idx);
      if (info && info.type === "tool_use" && !info.hasJsonDelta) {
        emitDelta({ tool_calls: [{ index: info.tcIdx, function: { arguments: JSON.stringify(info.initialInput ?? {}) } }] });
      }
      return;
    }
    if (type === "message_delta") {
      if (ev.usage) {
        if (typeof ev.usage.input_tokens === "number" && ev.usage.input_tokens > 0) usageState.input_tokens = ev.usage.input_tokens;
        if (typeof ev.usage.output_tokens === "number") usageState.output_tokens = ev.usage.output_tokens;
        if (typeof ev.usage.cache_creation_input_tokens === "number") usageState.cache_creation_input_tokens = ev.usage.cache_creation_input_tokens;
        if (typeof ev.usage.cache_read_input_tokens === "number") usageState.cache_read_input_tokens = ev.usage.cache_read_input_tokens;
      }
      if (ev.delta?.stop_reason) finalStopReason = ev.delta.stop_reason;
      return;
    }
    if (type === "message_stop") {
      if (!finished) {
        finished = true;
        emitDelta({}, mapStopReason(finalStopReason, hadToolCalls));
        if (includeUsage) {
          writeChunk({ id: completionId, object: "chat.completion.chunk", created, model: modelName, choices: [], usage: mapUsage(usageState) });
        }
      }
      return;
    }
    if (type === "error") {
      writeChunk({ error: { message: ev.error?.message || JSON.stringify(ev.error || ev), type: ev.error?.type || "stream_error" } });
    }
  };
  const reader = upstreamResp.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let currentEvent = "";
  let dataLines = [];
  const flushEvent = () => {
    if (dataLines.length > 0) {
      handleEvent(currentEvent, dataLines.join("\n"));
      dataLines = [];
    }
    currentEvent = "";
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let nl;
      while ((nl = buffer.indexOf("\n")) !== -1) {
        let line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 1);
        if (line.endsWith("\r")) line = line.slice(0, -1);
        if (line === "") flushEvent();
        else if (line.startsWith("event:")) currentEvent = line.slice(6).trim();
        else if (line.startsWith("data:")) dataLines.push(line.slice(5).trimStart());
      }
    }
    if (buffer.trim().startsWith("data:")) dataLines.push(buffer.trim().slice(5).trimStart());
    flushEvent();
    if (!finished) {
      finished = true;
      emitDelta({}, mapStopReason(finalStopReason, hadToolCalls));
      if (includeUsage) {
        writeChunk({ id: completionId, object: "chat.completion.chunk", created, model: modelName, choices: [], usage: mapUsage(usageState) });
      }
    }
  } finally {
    if (!res.writableEnded) {
      res.write("data: [DONE]\n\n");
      res.end();
    }
  }
}
function createBridgeManager({ getConfig, onLog = () => {
}, mode = "sidecar", controlToken = "", onControl = null }) {
  let server = null;
  let running = false;
  let boundHost = "127.0.0.1";
  let boundPort = 18910;
  let startedAt = null;
  let lastError = "";
  const stats = { total: 0, anthropicBridged: 0, openaiPassthrough: 0, errors: 0 };
  const modelCache = /* @__PURE__ */ new Map();
  const forcedAnthropicModels = /* @__PURE__ */ new Set();
  function getUpstream() {
    return normalizeUpstreamBase(getConfig().upstreamBase);
  }
  function cacheKey(upstream, apiKey) {
    return `${upstream}|${hashKey(apiKey)}`;
  }
  function updateCache(upstream, apiKey, payload) {
    const rawList = Array.isArray(payload?.data) ? payload.data : [];
    const endpointsByModel = /* @__PURE__ */ new Map();
    const list = [];
    for (const item of rawList) {
      if (!item || typeof item.id !== "string") continue;
      const types = Array.isArray(item.supported_endpoint_types) ? item.supported_endpoint_types.map((s) => String(s).toLowerCase()) : [];
      const set = new Set(types);
      endpointsByModel.set(item.id, set);
      const routeMode = forcedAnthropicModels.has(item.id) || set.has("anthropic") && !set.has("openai") ? "anthropic-bridge" : "openai-passthrough";
      list.push({
        id: item.id,
        ownedBy: item.owned_by || "",
        endpoints: types,
        routeMode
      });
    }
    modelCache.set(cacheKey(upstream, apiKey), { fetchedAt: Date.now(), list, endpointsByModel });
    return list;
  }
  async function fetchModels(overrideKey, force = false) {
    const cfg = getConfig();
    const upstream = getUpstream();
    if (!upstream) throw new Error("尚未配置上游网关地址");
    const apiKey = String(overrideKey ?? cfg.apiKey ?? "").trim();
    const ck = cacheKey(upstream, apiKey);
    const cached = modelCache.get(ck);
    if (!force && cached && Date.now() - cached.fetchedAt < MODELS_TTL_MS) {
      return cached.list;
    }
    const resp = await fetch(`${upstream}/v1/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(12e3)
    });
    if (!resp.ok) {
      const txt = await resp.text();
      throw new Error(`拉取模型列表失败 (${resp.status}): ${txt.slice(0, 200)}`);
    }
    const data = await resp.json();
    return updateCache(upstream, apiKey, data);
  }
  async function getModelEndpoints(upstream, apiKey, modelId) {
    const ck = cacheKey(upstream, apiKey);
    let entry = modelCache.get(ck);
    if (!entry || Date.now() - entry.fetchedAt > MODELS_TTL_MS) {
      try {
        await fetchModels(apiKey, true);
        entry = modelCache.get(ck);
      } catch (e) {
        onLog("刷新模型能力缓存失败:", e.message);
      }
    }
    return entry?.endpointsByModel?.get(modelId) || null;
  }
  function shouldUseAnthropic(modelId, endpoints) {
    if (forcedAnthropicModels.has(modelId)) return true;
    if (!endpoints || endpoints.size === 0) return false;
    if (endpoints.has("openai")) return false;
    if (endpoints.has("anthropic")) return true;
    return false;
  }
  async function handleAnthropicBridge(upstream, reqBody, apiKey, res, signal) {
    stats.anthropicBridged += 1;
    const modelCfg = getConfig()?.modelConfigs?.[reqBody.model] || null;
    const anthReq = openaiToAnthropicRequest(reqBody, modelCfg);
    const includeUsage = reqBody.stream_options?.include_usage !== false;
    const upstreamResp = await fetch(`${upstream}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        ...apiKey ? { "x-api-key": apiKey, authorization: `Bearer ${apiKey}` } : {}
      },
      body: JSON.stringify(anthReq),
      signal
    });
    if (!upstreamResp.ok) {
      stats.errors += 1;
      const errText = await upstreamResp.text();
      sendJson(res, upstreamResp.status, convertAnthropicErrorToOpenai(upstreamResp.status, errText));
      return;
    }
    const ct = (upstreamResp.headers.get("content-type") || "").toLowerCase();
    if (anthReq.stream && ct.includes("text/event-stream")) {
      await pipeAnthropicStreamToOpenai(upstreamResp, res, reqBody.model, includeUsage);
      return;
    }
    const raw = await upstreamResp.json();
    const openaiObj = anthropicToOpenaiResponse(raw, reqBody.model);
    if (anthReq.stream) {
      res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });
      const choice = openaiObj.choices[0];
      const msg = choice.message;
      const base = { id: openaiObj.id, object: "chat.completion.chunk", created: openaiObj.created, model: openaiObj.model };
      const delta = { role: "assistant" };
      if (msg.reasoning_content) delta.reasoning_content = msg.reasoning_content;
      if (msg.content) delta.content = msg.content;
      if (msg.tool_calls) delta.tool_calls = msg.tool_calls.map((tc, index) => ({ index, ...tc }));
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}

`);
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] })}

`);
      if (includeUsage && openaiObj.usage) res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: openaiObj.usage })}

`);
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }
    sendJson(res, 200, openaiObj);
  }
  async function handlePassthrough(upstream, req, rawBody, res, signal, cacheApiKey = "") {
    const headers = {};
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase();
      if (["host", "connection", "content-length", "accept-encoding", "transfer-encoding"].includes(lk)) continue;
      if (v !== void 0) headers[k] = v;
    }
    const upstreamResp = await fetch(`${upstream}${req.url}`, {
      method: req.method,
      headers,
      body: ["GET", "HEAD"].includes(req.method) ? void 0 : rawBody,
      signal
    });
    const outHeaders = {};
    upstreamResp.headers.forEach((v, k) => {
      const lk = k.toLowerCase();
      if (["content-encoding", "transfer-encoding", "connection", "content-length"].includes(lk)) return;
      outHeaders[k] = v;
    });
    if (cacheApiKey && upstreamResp.ok) {
      const text = await upstreamResp.text();
      try {
        updateCache(upstream, cacheApiKey, JSON.parse(text));
      } catch {
      }
      outHeaders["content-length"] = Buffer.byteLength(text);
      res.writeHead(upstreamResp.status, outHeaders);
      res.end(text);
      return;
    }
    res.writeHead(upstreamResp.status, outHeaders);
    if (!upstreamResp.body) {
      res.end();
      return;
    }
    const reader = upstreamResp.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done || res.writableEnded) break;
        res.write(value);
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
  async function handleChatCompletions(upstream, req, rawBody, res, signal) {
    stats.total += 1;
    let reqBody;
    try {
      reqBody = JSON.parse(rawBody.toString("utf8"));
    } catch {
      stats.errors += 1;
      sendJson(res, 400, { error: { message: "Invalid JSON request body", type: "invalid_request_error" } });
      return;
    }
    const apiKey = extractApiKey(req, getConfig().apiKey);
    const modelId = String(reqBody.model || "");
    const endpoints = modelId ? await getModelEndpoints(upstream, apiKey, modelId) : null;
    if (shouldUseAnthropic(modelId, endpoints)) {
      await handleAnthropicBridge(upstream, reqBody, apiKey, res, signal);
      return;
    }
    stats.openaiPassthrough += 1;
    let forwardBody = rawBody;
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null;
    const configuredEffort = typeof modelCfg?.defaultEffort === "string" ? modelCfg.defaultEffort.trim().toLowerCase() : "";
    if (configuredEffort) {
      const patched = { ...reqBody };
      if (configuredEffort === "off" || configuredEffort === "none") {
        patched.reasoning_effort = "none";
        delete patched.reasoning;
        delete patched.thinking;
      } else if (["minimal", "low", "medium", "high", "xhigh", "max"].includes(configuredEffort)) {
        patched.reasoning_effort = configuredEffort;
      }
      forwardBody = Buffer.from(JSON.stringify(patched), "utf8");
    }
    const upstreamResp = await fetch(`${upstream}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...apiKey ? { authorization: `Bearer ${apiKey}` } : {}
      },
      body: forwardBody,
      signal
    });
    if ((upstreamResp.status === 503 || upstreamResp.status === 404) && modelId) {
      const errText = await upstreamResp.text();
      if (/No available channel|model_not_found|not supported/i.test(errText)) {
        onLog(`模型 ${modelId} 不支持 OpenAI 端点，自动切换为 Anthropic 转换`);
        forcedAnthropicModels.add(modelId);
        stats.openaiPassthrough = Math.max(0, stats.openaiPassthrough - 1);
        await handleAnthropicBridge(upstream, reqBody, apiKey, res, signal);
        return;
      }
      stats.errors += 1;
      res.writeHead(upstreamResp.status, { "content-type": upstreamResp.headers.get("content-type") || "application/json" });
      res.end(errText);
      return;
    }
    if (!upstreamResp.ok) stats.errors += 1;
    const outHeaders = {};
    upstreamResp.headers.forEach((v, k) => {
      const lk = k.toLowerCase();
      if (["content-encoding", "transfer-encoding", "connection", "content-length"].includes(lk)) return;
      outHeaders[k] = v;
    });
    res.writeHead(upstreamResp.status, outHeaders);
    if (!upstreamResp.body) {
      res.end();
      return;
    }
    const reader = upstreamResp.body.getReader();
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done || res.writableEnded) break;
        res.write(value);
      }
    } finally {
      if (!res.writableEnded) res.end();
    }
  }
  async function handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal) {
    stats.anthropicBridged += 1;
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null;
    const anthReq = openaiToAnthropicRequest(openaiBody, modelCfg);
    const upstreamResp = await fetch(`${upstream}/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "anthropic-version": "2023-06-01",
        ...apiKey ? { "x-api-key": apiKey, authorization: `Bearer ${apiKey}` } : {}
      },
      body: JSON.stringify(anthReq),
      signal
    });
    if (!upstreamResp.ok) {
      stats.errors += 1;
      const errText = await upstreamResp.text();
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText));
      return;
    }
    const ct = (upstreamResp.headers.get("content-type") || "").toLowerCase();
    if (isStream && ct.includes("text/event-stream")) {
      await pipeAnthropicStreamToGenai(upstreamResp, res, modelId, useSse);
      return;
    }
    const raw = await upstreamResp.json();
    const genaiObj = anthropicToGenaiResponse(raw, modelId);
    if (isStream) {
      if (useSse) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });
        res.write(`data: ${JSON.stringify(genaiObj)}

`);
        res.end();
      } else {
        sendJson(res, 200, [genaiObj]);
      }
      return;
    }
    sendJson(res, 200, genaiObj);
  }
  async function handleGenaiGenerateContent(upstream, req, rawBody, modelId, isStream, useSse, res, signal) {
    stats.total += 1;
    let genaiBody;
    try {
      genaiBody = JSON.parse(rawBody.toString("utf8"));
    } catch {
      stats.errors += 1;
      sendJson(res, 400, convertErrorToGenai(400, "Invalid JSON request body"));
      return;
    }
    const apiKey = extractApiKey(req, getConfig().apiKey);
    const openaiBody = genaiToOpenaiRequest(modelId, genaiBody, isStream);
    const endpoints = modelId ? await getModelEndpoints(upstream, apiKey, modelId) : null;
    if (shouldUseAnthropic(modelId, endpoints)) {
      await handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal);
      return;
    }
    stats.openaiPassthrough += 1;
    const patched = {
      ...openaiBody,
      messages: flattenToolImagesForOpenai(openaiBody.messages || [])
    };
    if (isStream) {
      patched.stream_options = { include_usage: true };
    }
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null;
    const configuredEffort = typeof modelCfg?.defaultEffort === "string" ? modelCfg.defaultEffort.trim().toLowerCase() : "";
    if (configuredEffort) {
      if (configuredEffort === "off" || configuredEffort === "none") {
        patched.reasoning_effort = "none";
        delete patched.reasoning;
        delete patched.thinking;
      } else if (["minimal", "low", "medium", "high", "xhigh", "max"].includes(configuredEffort)) {
        patched.reasoning_effort = configuredEffort;
      }
    }
    delete patched.thinking;
    const upstreamResp = await fetch(`${upstream}/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...apiKey ? { authorization: `Bearer ${apiKey}` } : {}
      },
      body: JSON.stringify(patched),
      signal
    });
    if ((upstreamResp.status === 503 || upstreamResp.status === 404) && modelId) {
      const errText = await upstreamResp.text();
      if (/No available channel|model_not_found|not supported/i.test(errText)) {
        onLog(`模型 ${modelId} 不支持 OpenAI 端点，自动切换为 Anthropic 转换 (GenAI)`);
        forcedAnthropicModels.add(modelId);
        stats.openaiPassthrough = Math.max(0, stats.openaiPassthrough - 1);
        await handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal);
        return;
      }
      stats.errors += 1;
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText));
      return;
    }
    if (!upstreamResp.ok) {
      stats.errors += 1;
      const errText = await upstreamResp.text();
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText));
      return;
    }
    const ct = (upstreamResp.headers.get("content-type") || "").toLowerCase();
    if (isStream && ct.includes("text/event-stream")) {
      await pipeOpenaiStreamToGenai(upstreamResp, res, modelId, useSse);
      return;
    }
    const raw = await upstreamResp.json();
    const genaiObj = openaiToGenaiResponse(raw, modelId);
    if (isStream) {
      if (useSse) {
        res.writeHead(200, { "content-type": "text/event-stream; charset=utf-8", "cache-control": "no-cache, no-transform" });
        res.write(`data: ${JSON.stringify(genaiObj)}

`);
        res.end();
      } else {
        sendJson(res, 200, [genaiObj]);
      }
      return;
    }
    sendJson(res, 200, genaiObj);
  }
  async function handleRequest(req, res) {
    const controller = new AbortController();
    res.on("close", () => {
      if (!res.writableEnded) controller.abort();
    });
    try {
      const urlPath = (req.url || "/").split("?")[0];
      const upstream = getUpstream();
      if (req.method === "GET" && urlPath === "/health") {
        sendJson(res, 200, getStatus());
        return;
      }
      if (req.method === "POST" && controlToken && (urlPath === "/__control/reload" || urlPath === "/__control/stop")) {
        const tok = String(req.headers["x-agb-control-token"] || "");
        if (!tok || tok !== controlToken) {
          sendJson(res, 403, { ok: false, error: "forbidden" });
          return;
        }
        const action = urlPath.endsWith("/stop") ? "stop" : "reload";
        const result = onControl ? await onControl(action) : { ok: true };
        sendJson(res, 200, result || { ok: true });
        return;
      }
      if (!upstream) {
        sendJson(res, 503, { error: { message: "上游网关地址尚未配置，请在「AI 协议转换」插件面板中填写。", type: "bridge_not_configured" } });
        return;
      }
      if (req.method === "GET" && (urlPath === "/v1/models" || urlPath === "/models")) {
        req.url = "/v1/models";
        const apiKey = extractApiKey(req, getConfig().apiKey);
        if (!req.headers["authorization"] && apiKey) req.headers["authorization"] = `Bearer ${apiKey}`;
        await handlePassthrough(upstream, req, void 0, res, controller.signal, apiKey);
        return;
      }
      const genaiMatch = urlPath.match(/^\/(?:v1\/)?v1(?:beta|alpha)?\/models\/([^/:]+):(streamGenerateContent|generateContent)$/);
      if (req.method === "POST" && genaiMatch) {
        const rawBody2 = await readBody(req);
        const modelId = decodeURIComponent(genaiMatch[1]);
        const isStream = genaiMatch[2] === "streamGenerateContent";
        const qs = new URL(req.url || "/", "http://localhost").searchParams;
        const useSse = isStream && qs.get("alt") === "sse";
        await handleGenaiGenerateContent(upstream, req, rawBody2, modelId, isStream, useSse, res, controller.signal);
        return;
      }
      if (req.method === "POST" && (urlPath === "/v1/chat/completions" || urlPath === "/chat/completions")) {
        const rawBody2 = await readBody(req);
        await handleChatCompletions(upstream, req, rawBody2, res, controller.signal);
        return;
      }
      if (req.method === "POST" && (urlPath === "/v1/responses" || urlPath === "/responses")) {
        let rawBody2 = await readBody(req);
        try {
          const parsed = JSON.parse(rawBody2.toString("utf8"));
          const modelCfg = parsed?.model ? getConfig()?.modelConfigs?.[String(parsed.model)] : null;
          const configuredEffort = typeof modelCfg?.defaultEffort === "string" ? modelCfg.defaultEffort.trim().toLowerCase() : "";
          if (configuredEffort) {
            const prevReasoning = parsed.reasoning && typeof parsed.reasoning === "object" ? parsed.reasoning : {};
            if (configuredEffort === "off" || configuredEffort === "none") {
              parsed.reasoning = { ...prevReasoning, effort: "none" };
            } else if (["minimal", "low", "medium", "high", "xhigh", "max"].includes(configuredEffort)) {
              parsed.reasoning = { ...prevReasoning, effort: configuredEffort };
            }
            rawBody2 = Buffer.from(JSON.stringify(parsed), "utf8");
          }
        } catch {
        }
        await handlePassthrough(upstream, req, rawBody2, res, controller.signal);
        return;
      }
      const rawBody = ["GET", "HEAD"].includes(req.method) ? void 0 : await readBody(req);
      await handlePassthrough(upstream, req, rawBody, res, controller.signal);
    } catch (err) {
      if (controller.signal.aborted || err?.name === "AbortError") return;
      stats.errors += 1;
      onLog("请求处理异常:", req.method, req.url, err?.message || err);
      if (!res.headersSent) {
        sendJson(res, err?.statusCode || 502, { error: { message: `Bridge error: ${err?.message || String(err)}`, type: "bridge_error" } });
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  }
  async function start() {
    if (running && server) return getStatus();
    const cfg = getConfig();
    const host = cfg.host || "127.0.0.1";
    const port = Number(cfg.port) || 18910;
    lastError = "";
    await new Promise((resolve15, reject) => {
      const srv = http2.createServer(handleRequest);
      srv.once("error", (err) => {
        lastError = err.code === "EADDRINUSE" ? `端口 ${port} 已被占用，请在配置中更换端口或停止占用进程` : err.message || String(err);
        running = false;
        server = null;
        reject(new Error(lastError));
      });
      srv.listen(port, host, () => {
        server = srv;
        running = true;
        boundHost = host;
        boundPort = port;
        startedAt = Date.now();
        lastError = "";
        onLog(`协议转换服务已启动: http://${host}:${port} -> ${getUpstream() || "(未配置)"}`);
        resolve15();
      });
    });
    return getStatus();
  }
  async function stop() {
    if (!server) {
      running = false;
      return;
    }
    const srv = server;
    server = null;
    running = false;
    await new Promise((resolve15) => srv.close(() => resolve15()));
    onLog("协议转换服务已停止");
  }
  async function restart() {
    await stop();
    modelCache.clear();
    forcedAnthropicModels.clear();
    return await start();
  }
  async function testModel(modelId, overrideKey, externalTarget = null) {
    const targetHost = externalTarget?.host || boundHost;
    const targetPort = externalTarget?.port || boundPort;
    if (!running && !externalTarget) throw new Error("本地桥接服务未运行，请先启动服务");
    const cfg = getConfig();
    const apiKey = String(overrideKey ?? cfg.apiKey ?? "").trim();
    const upstream = getUpstream();
    const endpoints = await getModelEndpoints(upstream, apiKey, modelId);
    const routeMode = shouldUseAnthropic(modelId, endpoints) ? "anthropic-bridge" : "openai-passthrough";
    const t0 = Date.now();
    try {
      const resp = await fetch(`http://${targetHost}:${targetPort}/v1/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...apiKey ? { authorization: `Bearer ${apiKey}` } : {}
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: "user", content: "Reply OK" }],
          max_tokens: 32,
          stream: false
        }),
        signal: AbortSignal.timeout(25e3)
      });
      const latencyMs = Date.now() - t0;
      const text = await resp.text();
      if (!resp.ok) {
        let msg = text.slice(0, 260);
        try {
          const parsed = JSON.parse(text);
          if (parsed?.error?.message) msg = String(parsed.error.message).slice(0, 260);
        } catch {
        }
        let errorKind = "other";
        if (resp.status === 422 || /budget|quota|limit|429/i.test(msg)) errorKind = "quota";
        else if (resp.status === 401 || resp.status === 403) errorKind = "auth";
        else if (resp.status === 503 || /no available channel/i.test(msg)) errorKind = "channel";
        return { ok: false, modelId, status: resp.status, latencyMs, routeMode, error: msg, errorKind };
      }
      const data = JSON.parse(text);
      const msgObj = data?.choices?.[0]?.message || {};
      const preview = String(msgObj.content || msgObj.reasoning_content || "OK").trim().slice(0, 80);
      return { ok: true, modelId, status: resp.status, latencyMs, routeMode, preview };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const isTimeout = err?.name === "TimeoutError" || err?.name === "AbortError";
      return {
        ok: false,
        modelId,
        status: 0,
        latencyMs,
        routeMode,
        error: isTimeout ? "请求超时 (25s)" : err?.message || String(err),
        errorKind: isTimeout ? "timeout" : "other"
      };
    }
  }
  function getStatus() {
    let cachedModels = 0;
    for (const v of modelCache.values()) cachedModels = Math.max(cachedModels, v.list.length);
    return {
      service: "ai-gateway-bridge",
      mode,
      pid: process.pid,
      running,
      host: boundHost,
      port: boundPort,
      listenUrl: `http://${boundHost}:${boundPort}/v1`,
      upstream: getUpstream(),
      startedAt,
      lastError,
      cachedModels,
      forcedAnthropic: [...forcedAnthropicModels],
      stats: { ...stats }
    };
  }
  return { start, stop, restart, getStatus, fetchModels, testModel, clearCache: () => {
    modelCache.clear();
    forcedAnthropicModels.clear();
  } };
}

// src/server/ai-gateway/ccswitch.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto3 from "node:crypto";
import { execFile as execFile8, spawn as spawn6 } from "node:child_process";
import { promisify } from "node:util";
var execFileAsync = promisify(execFile8);
function getCcSwitchDbPath() {
  return path.join(os.homedir(), ".cc-switch", "cc-switch.db");
}
function getBackupDir() {
  return path.join(os.homedir(), ".cc-switch", "backups");
}
async function tryLoadNodeSqlite() {
  try {
    const mod = await import("node:sqlite");
    if (mod?.DatabaseSync) return mod.DatabaseSync;
  } catch {
  }
  return null;
}
async function runPythonSqlite(script, payload) {
  const candidates = process.platform === "win32" ? ["python", "python3", "py"] : ["python3", "python"];
  const payloadJson = JSON.stringify(payload);
  let lastErr = null;
  for (const bin of candidates) {
    try {
      const args = bin === "py" ? ["-3", "-c", script] : ["-c", script];
      const stdout = await new Promise((resolve15, reject) => {
        const child = spawn6(bin, args, {
          env: {
            ...process.env,
            PYTHONUTF8: "1",
            PYTHONIOENCODING: "utf-8"
          },
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"]
        });
        let out = "";
        let err = "";
        const timer = setTimeout(() => {
          try {
            child.kill();
          } catch {
          }
          reject(new Error("python sqlite 执行超时"));
        }, 15e3);
        child.stdout.setEncoding("utf8");
        child.stderr.setEncoding("utf8");
        child.stdout.on("data", (chunk) => {
          out += chunk;
        });
        child.stderr.on("data", (chunk) => {
          err += chunk;
        });
        child.on("error", (e) => {
          clearTimeout(timer);
          reject(e);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          if (code === 0) resolve15(out);
          else reject(new Error(err.trim() || `exit code ${code}`));
        });
        child.stdin.on("error", () => {
        });
        child.stdin.end(payloadJson, "utf8");
      });
      return JSON.parse(stdout.trim());
    } catch (e) {
      lastErr = e;
    }
  }
  throw new Error(`无法读写 CC Switch 数据库（当前运行环境无 node:sqlite 且未找到 python3）: ${lastErr?.message || ""}`);
}
function backupDb(dbPath) {
  const dir = getBackupDir();
  fs.mkdirSync(dir, { recursive: true });
  const now = /* @__PURE__ */ new Date();
  const pad = (n) => String(n).padStart(2, "0");
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
  const bakPath = path.join(dir, `cc-switch.db.before-agb-${stamp}.bak`);
  fs.copyFileSync(dbPath, bakPath);
  try {
    const files = fs.readdirSync(dir).filter((f) => f.startsWith("cc-switch.db.before-agb-") && f.endsWith(".bak")).sort();
    while (files.length > 10) {
      const oldest = files.shift();
      if (oldest) fs.unlinkSync(path.join(dir, oldest));
    }
  } catch {
  }
  return bakPath;
}
function maskKey(k) {
  if (!k || k.length <= 10) return k ? "****" : "";
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}
function extractUpstreamAndKey(appType, cfg) {
  if (!cfg || typeof cfg !== "object") return null;
  if (appType === "agy") {
    const url = cfg.env?.GOOGLE_GEMINI_BASE_URL || "";
    const key = cfg.env?.GEMINI_API_KEY || "";
    return { url, key };
  }
  if (appType === "claude" || appType === "claude-desktop") {
    const url = cfg.env?.ANTHROPIC_BASE_URL || "";
    const key = cfg.env?.ANTHROPIC_AUTH_TOKEN || cfg.env?.ANTHROPIC_API_KEY || "";
    return { url, key };
  }
  if (appType === "codex") {
    const key = cfg.auth?.OPENAI_API_KEY || "";
    const rawToml = String(cfg.config || "");
    const m = rawToml.match(/base_url\s*=\s*"([^"]+)"/);
    const url = m ? m[1] : "";
    return { url, key };
  }
  return null;
}
var ALLOWED_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
function normalizeEffortVariants(list) {
  if (!Array.isArray(list)) return null;
  const set = new Set(list.map((s) => String(s || "").trim().toLowerCase()).filter((s) => ALLOWED_EFFORTS.includes(s)));
  return ALLOWED_EFFORTS.filter((e) => set.has(e));
}
function defaultModelOption(modelId, codexCatalogMap = /* @__PURE__ */ new Map()) {
  const id = String(modelId || "");
  const low = id.toLowerCase();
  const fromCodex = codexCatalogMap.get(id);
  const isDeepseekV4 = /deepseek[-_]?v?4/i.test(low);
  let maxTokens = fromCodex?.contextWindow || 2e5;
  if (!fromCodex?.contextWindow) {
    if (/qwen(3\.7|3\.8|4)|glm-5|gemini[-_]?(2\.5|3|4)|claude.*1m/i.test(low) || isDeepseekV4) {
      maxTokens = 1e6;
    } else if (/gpt-6|gpt-5/i.test(low)) {
      maxTokens = 272e3;
    } else if (/kimi/i.test(low)) {
      maxTokens = 262144;
    } else if (/deepseek/i.test(low)) {
      maxTokens = 128e3;
    }
  }
  maxTokens = Math.max(16384, Math.trunc(maxTokens));
  let maxOutputTokens = 65536;
  if (/gpt-6|gpt-5/i.test(low) && maxTokens >= 5e5) maxOutputTokens = 128e3;
  else if (/deepseek/i.test(low) && !isDeepseekV4) maxOutputTokens = 32768;
  maxOutputTokens = Math.max(4096, Math.min(maxOutputTokens, Math.floor(maxTokens / 2)));
  const isMultimodalDeepseek = /deepseek[-_]?v?4(?:\.\d+)?[-_]?flash|deepseek[-_]?flash|deepseek.*vision/i.test(low);
  const isMultimodalGlm = /(?:^|[-_/])glm[-_]?5(?:\.\d+)?[-_]?flash|(?:^|[-_/])glm[\d.]*v\b/i.test(low);
  const supportsImages = fromCodex?.inputModalities ? fromCodex.inputModalities.includes("image") : !(/deepseek/i.test(low) && !isMultimodalDeepseek || /(?:^|[-_/])glm/i.test(low) && !isMultimodalGlm);
  const opt = { maxTokens, maxOutputTokens, supportsImages };
  if (Array.isArray(fromCodex?.reasoningLevels) && fromCodex.reasoningLevels.length > 0) {
    const levels = normalizeEffortVariants(fromCodex.reasoningLevels);
    if (levels && levels.length > 0) {
      opt.effortVariants = levels;
      opt.defaultEffort = levels.includes("medium") ? "medium" : levels[Math.floor(levels.length / 2)];
    }
  } else if (/gpt-6|gpt-5|qwen|glm|kimi|deepseek|claude|gemini|reason|think|r1|o1|o3|o4/i.test(low)) {
    opt.effortVariants = [...ALLOWED_EFFORTS];
    opt.defaultEffort = "medium";
  }
  return opt;
}
async function queryAllProviders(dbPath) {
  const DatabaseSync = await tryLoadNodeSqlite();
  if (DatabaseSync) {
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      return db.prepare("SELECT id, app_type, name, is_current, settings_config FROM providers").all();
    } finally {
      db.close();
    }
  }
  const py = `
import sys, json, sqlite3
p = json.loads(sys.stdin.read())
conn = sqlite3.connect(p['dbPath'])
cur = conn.cursor()
cur.execute("SELECT id, app_type, name, is_current, settings_config FROM providers")
rows = [{"id": r[0], "app_type": r[1], "name": r[2], "is_current": r[3], "settings_config": r[4]} for r in cur.fetchall()]
print(json.dumps(rows))
`;
  return await runPythonSqlite(py, { dbPath });
}
function normalizeBridgeBase(raw) {
  return String(raw || "").trim().replace(/\/+$/, "").replace(/\/v1$/i, "");
}
function getGeminiConfigPath() {
  return path.join(os.homedir(), ".gemini", "config", "config.json");
}
function syncActiveGeminiConfig({ listenUrl, apiKey, modelIds, defaultModel, modelOptions }) {
  const cfgPath = getGeminiConfigPath();
  if (!fs.existsSync(cfgPath)) return false;
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, "utf8"));
    const gw = raw?.gateway;
    if (!gw || !gw.enabled) return false;
    const targetBase = normalizeBridgeBase(listenUrl);
    const curBase = normalizeBridgeBase(gw.url);
    if (!targetBase || curBase !== targetBase) return false;
    raw.gateway = {
      ...gw,
      url: targetBase,
      apiKey: apiKey || gw.apiKey || "",
      wireProtocol: "genai"
    };
    raw.models = {
      defaultModelId: defaultModel,
      list: modelIds.map((id) => {
        const opt = modelOptions?.[id] || {};
        const entry = {
          modelId: id,
          maxTokens: Number(opt.maxTokens) || 2e5,
          maxOutputTokens: Number(opt.maxOutputTokens) || 65536
        };
        if (opt.supportsImages === true) entry.supportsImages = true;
        return entry;
      })
    };
    fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), "utf8");
    return true;
  } catch {
    return false;
  }
}
async function inspectCcSwitch(listenUrl, upstreamBase) {
  const dbPath = getCcSwitchDbPath();
  if (!fs.existsSync(dbPath)) {
    return { installed: false, dbPath, agyProviders: [], importCandidates: [], activeAgy: null };
  }
  const rows = await queryAllProviders(dbPath);
  const agyProviders = [];
  const importCandidates = [];
  let activeAgy = null;
  const normUpstream = normalizeUpstreamBase(upstreamBase);
  for (const r of rows) {
    let cfg = null;
    try {
      cfg = JSON.parse(r.settings_config || "{}");
    } catch {
    }
    if (!cfg) continue;
    if (r.app_type === "agy") {
      const url = cfg.env?.GOOGLE_GEMINI_BASE_URL || "";
      const gw = cfg.gateway || {};
      const info = {
        id: r.id,
        name: r.name,
        isCurrent: Boolean(r.is_current),
        baseUrl: url,
        wireProtocol: gw.wireProtocol || "",
        defaultModel: gw.defaultModel || cfg.env?.GEMINI_MODEL || "",
        modelCount: Array.isArray(gw.models) ? gw.models.length : 0,
        isBridged: Boolean(url && listenUrl && normalizeBridgeBase(url) === normalizeBridgeBase(listenUrl)),
        hasKey: Boolean(cfg.env?.GEMINI_API_KEY),
        keyMask: maskKey(cfg.env?.GEMINI_API_KEY || ""),
        modelOptions: gw.modelOptions && typeof gw.modelOptions === "object" ? gw.modelOptions : {}
      };
      agyProviders.push(info);
      if (info.isCurrent) activeAgy = info;
    }
    const extracted = extractUpstreamAndKey(r.app_type, cfg);
    if (extracted && extracted.url && extracted.key) {
      const cleanUrl = normalizeUpstreamBase(extracted.url);
      if (cleanUrl && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(cleanUrl)) {
        importCandidates.push({
          id: r.id,
          appType: r.app_type,
          name: r.name,
          upstreamBase: cleanUrl,
          keyMask: maskKey(extracted.key),
          matchesCurrentUpstream: Boolean(normUpstream && cleanUrl === normUpstream)
        });
      }
    }
  }
  return { installed: true, dbPath, agyProviders, importCandidates, activeAgy };
}
async function readCredentialsFromCcSwitch(providerId, appType) {
  const dbPath = getCcSwitchDbPath();
  if (!fs.existsSync(dbPath)) throw new Error("本机未检测到 CC Switch 数据库");
  const rows = await queryAllProviders(dbPath);
  for (const r of rows) {
    if (r.id === providerId && (!appType || r.app_type === appType)) {
      const cfg = JSON.parse(r.settings_config || "{}");
      const extracted = extractUpstreamAndKey(r.app_type, cfg);
      if (!extracted?.url || !extracted?.key) throw new Error("所选渠道未包含完整的地址或 API Key");
      return {
        name: r.name,
        appType: r.app_type,
        upstreamBase: normalizeUpstreamBase(extracted.url),
        apiKey: extracted.key
      };
    }
  }
  throw new Error("未在 CC Switch 中找到对应渠道");
}
async function syncToCcSwitchAgy({ targetProviderId, providerName, listenUrl, apiKey, models, defaultModel, modelConfigs = {} }) {
  const dbPath = getCcSwitchDbPath();
  if (!fs.existsSync(dbPath)) throw new Error("本机未检测到 CC Switch（~/.cc-switch/cc-switch.db 不存在）");
  if (!apiKey) throw new Error("请先填写或导入 API Key 后再同步到 CC Switch");
  if (!Array.isArray(models) || models.length === 0) throw new Error("模型列表为空，请先测试连接并拉取模型");
  const rawModelIds = [...new Set(models.map((m) => typeof m === "string" ? m : m.id).filter(Boolean))];
  const cleanDefault = String(defaultModel || "").split("@")[0];
  const chosenDefault = rawModelIds.includes(cleanDefault) ? cleanDefault : rawModelIds[0];
  const modelIds = [chosenDefault, ...rawModelIds.filter((id) => id !== chosenDefault)];
  const rows = await queryAllProviders(dbPath);
  const codexCatalogMap = /* @__PURE__ */ new Map();
  for (const r of rows) {
    if (r.app_type === "codex") {
      try {
        const c = JSON.parse(r.settings_config || "{}");
        for (const item of c?.modelCatalog?.models || []) {
          if (item?.model) codexCatalogMap.set(item.model, item);
        }
      } catch {
      }
    }
  }
  const existingRow = targetProviderId ? rows.find((r) => r.app_type === "agy" && r.id === targetProviderId) : null;
  const existingCfg = existingRow ? (() => {
    try {
      return JSON.parse(existingRow.settings_config || "{}");
    } catch {
      return {};
    }
  })() : {};
  const prevModelOpts = existingCfg?.gateway?.modelOptions || {};
  const modelOptions = {};
  for (const id of modelIds) {
    const base = defaultModelOption(id, codexCatalogMap);
    const prev = prevModelOpts[id];
    let merged = prev && typeof prev === "object" && prev.maxTokens >= 2 * prev.maxOutputTokens ? { ...base, ...prev } : { ...base };
    if (prev && /deepseek[-_]?v?4/i.test(id) && prev.maxTokens === 128e3 && base.maxTokens > 128e3) {
      merged.maxTokens = base.maxTokens;
      if (prev.maxOutputTokens === 32768) merged.maxOutputTokens = base.maxOutputTokens;
    }
    if (prev && /gpt-6|gpt-5/i.test(id) && prev.maxOutputTokens === 128e3 && merged.maxTokens <= 3e5) {
      merged.maxOutputTokens = base.maxOutputTokens;
    }
    const userCfg = modelConfigs && typeof modelConfigs === "object" ? modelConfigs[id] : null;
    if (userCfg && typeof userCfg === "object") {
      if (Number.isFinite(Number(userCfg.maxTokens)) && Number(userCfg.maxTokens) >= 16384) {
        merged.maxTokens = Math.trunc(Number(userCfg.maxTokens));
      }
      if (Number.isFinite(Number(userCfg.maxOutputTokens)) && Number(userCfg.maxOutputTokens) >= 1024) {
        merged.maxOutputTokens = Math.trunc(Number(userCfg.maxOutputTokens));
      }
      if (typeof userCfg.supportsImages === "boolean") {
        merged.supportsImages = userCfg.supportsImages;
      }
      if (Array.isArray(userCfg.effortVariants)) {
        const cleaned = normalizeEffortVariants(userCfg.effortVariants);
        if (cleaned && cleaned.length > 0) merged.effortVariants = cleaned;
        else {
          delete merged.effortVariants;
          delete merged.defaultEffort;
        }
      }
      if (typeof userCfg.defaultEffort === "string") {
        const eff = userCfg.defaultEffort.trim().toLowerCase();
        if (eff && ALLOWED_EFFORTS.includes(eff)) merged.defaultEffort = eff;
      }
    }
    if (Array.isArray(merged.effortVariants) && merged.effortVariants.length > 0) {
      if (!merged.defaultEffort || !merged.effortVariants.includes(merged.defaultEffort)) {
        merged.defaultEffort = merged.effortVariants.includes("medium") ? "medium" : merged.effortVariants[Math.floor(merged.effortVariants.length / 2)];
      }
    } else {
      delete merged.defaultEffort;
    }
    merged.maxTokens = Math.max(16384, Math.trunc(Number(merged.maxTokens) || 2e5));
    merged.maxOutputTokens = Math.max(1024, Math.min(Math.trunc(Number(merged.maxOutputTokens) || 65536), Math.floor(merged.maxTokens / 2)));
    modelOptions[id] = merged;
  }
  const bridgeBaseUrl = normalizeBridgeBase(listenUrl);
  const nextCfg = {
    ...existingCfg,
    env: {
      ...existingCfg.env || {},
      GOOGLE_GEMINI_BASE_URL: bridgeBaseUrl,
      GEMINI_API_KEY: apiKey,
      GEMINI_MODEL: chosenDefault
    },
    config: {
      ...existingCfg.config || {},
      model: { name: chosenDefault }
    },
    gateway: {
      ...existingCfg.gateway || {},
      wireProtocol: "genai",
      models: modelIds,
      defaultModel: chosenDefault,
      modelOptions
    }
  };
  const backupPath = backupDb(dbPath);
  const finalName = String(providerName || existingRow?.name || "AI 协议转换").trim();
  const finalId = existingRow ? existingRow.id : `agb-${crypto3.randomBytes(6).toString("hex")}`;
  const serialized = JSON.stringify(nextCfg);
  const DatabaseSync = await tryLoadNodeSqlite();
  if (DatabaseSync) {
    const db = new DatabaseSync(dbPath);
    try {
      if (existingRow) {
        db.prepare("UPDATE providers SET name=?, settings_config=? WHERE id=? AND app_type=?").run(finalName, serialized, finalId, "agy");
      } else {
        const maxSortRow = db.prepare("SELECT COALESCE(MAX(sort_index), 0) AS m FROM providers WHERE app_type='agy'").get();
        const sortIndex = Number(maxSortRow?.m || 0) + 1;
        db.prepare(`
          INSERT INTO providers (id, app_type, name, settings_config, website_url, category, created_at, sort_index, notes, icon, icon_color, meta, is_current, in_failover_queue)
          VALUES (?, 'agy', ?, ?, '', 'custom', ?, ?, '由 AI 协议转换插件自动同步', '', '', '{}', 0, 0)
        `).run(finalId, finalName, serialized, Date.now(), sortIndex);
      }
      const integrity = db.prepare("PRAGMA integrity_check").get();
      if (integrity?.integrity_check !== "ok") throw new Error("SQLite 完整性校验失败");
    } finally {
      db.close();
    }
  } else {
    const py = `
import sys, json, sqlite3, time
p = json.loads(sys.stdin.read())
conn = sqlite3.connect(p['dbPath'])
cur = conn.cursor()
if p['isUpdate']:
    cur.execute("UPDATE providers SET name=?, settings_config=? WHERE id=? AND app_type='agy'", (p['name'], p['cfg'], p['id']))
else:
    cur.execute("SELECT COALESCE(MAX(sort_index), 0) FROM providers WHERE app_type='agy'")
    sort_idx = (cur.fetchone()[0] or 0) + 1
    cur.execute("""
      INSERT INTO providers (id, app_type, name, settings_config, website_url, category, created_at, sort_index, notes, icon, icon_color, meta, is_current, in_failover_queue)
      VALUES (?, 'agy', ?, ?, '', 'custom', ?, ?, '由 AI 协议转换插件自动同步', '', '', '{}', 0, 0)
    """, (p['id'], p['name'], p['cfg'], int(time.time()*1000), sort_idx))
conn.commit()
cur.execute("PRAGMA integrity_check")
assert cur.fetchone()[0] == 'ok'
print(json.dumps({"ok": True}))
`;
    await runPythonSqlite(py, { dbPath, isUpdate: Boolean(existingRow), id: finalId, name: finalName, cfg: serialized });
  }
  const geminiConfigSynced = syncActiveGeminiConfig({
    listenUrl: bridgeBaseUrl,
    apiKey,
    modelIds,
    defaultModel: chosenDefault,
    modelOptions
  });
  return {
    ok: true,
    id: finalId,
    name: finalName,
    updated: Boolean(existingRow),
    defaultModel: chosenDefault,
    modelCount: modelIds.length,
    listenUrl: bridgeBaseUrl,
    wireProtocol: "genai",
    geminiConfigSynced,
    backupPath
  };
}

// src/server/ai-gateway/context_unlock.ts
import fs3 from "node:fs";
import os3 from "node:os";
import path3 from "node:path";
import crypto4 from "node:crypto";
import { execFileSync as execFileSync3 } from "node:child_process";

// src/server/ai-gateway/macos-binary-utils.ts
import fs2 from "node:fs";
import os2 from "node:os";
import path2 from "node:path";
import { execFile as execFile9, execFileSync as execFileSync2, spawnSync as spawnSync2 } from "node:child_process";
var MH_MAGIC_64 = 4277009103;
var FAT_MAGIC = 3405691582;
var FAT_CIGAM = 3199925962;
var LC_SEGMENT_64 = 25;
var LC_UUID = 27;
var CPU_TYPE_ARM64 = 16777228;
var CPU_TYPE_X86_64 = 16777223;
function isMachO64Buffer(buf) {
  return Buffer.isBuffer(buf) && buf.length >= 64 && buf.readUInt32LE(0) === MH_MAGIC_64;
}
function parseMachO64(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 64) return null;
  const magic = buf.readUInt32LE(0);
  if (magic === FAT_MAGIC || magic === FAT_CIGAM) return null;
  if (magic !== MH_MAGIC_64) return null;
  const cputype = buf.readUInt32LE(4);
  const arch = cputype === CPU_TYPE_ARM64 ? "arm64" : cputype === CPU_TYPE_X86_64 ? "x86-64" : null;
  const ncmds = buf.readUInt32LE(16);
  const sizeofcmds = buf.readUInt32LE(20);
  if (ncmds > 4096 || 32 + sizeofcmds > buf.length) return null;
  const cmdsEnd = 32 + sizeofcmds;
  const segments = [];
  const sections = [];
  let uuid = null;
  let hasLinkedit = false;
  let textSize = 0;
  let off = 32;
  for (let c = 0; c < ncmds; c++) {
    if (off + 8 > cmdsEnd) return null;
    const cmd = buf.readUInt32LE(off);
    const cmdsize = buf.readUInt32LE(off + 4);
    if (cmdsize < 8 || cmdsize % 4 !== 0 || off + cmdsize > cmdsEnd) return null;
    if (cmd === LC_UUID) {
      if (cmdsize < 24) return null;
      uuid = buf.subarray(off + 8, off + 24).toString("hex");
    } else if (cmd === LC_SEGMENT_64) {
      if (cmdsize < 72) return null;
      const segname = buf.subarray(off + 8, off + 24).toString("ascii").replace(/\0.*$/, "");
      const vmaddr = buf.readBigUInt64LE(off + 24);
      const vmsize = buf.readBigUInt64LE(off + 32);
      const rawFileoff = buf.readBigUInt64LE(off + 40);
      const rawFilesize = buf.readBigUInt64LE(off + 48);
      const nsects = buf.readUInt32LE(off + 64);
      if (rawFileoff > BigInt(buf.length) || rawFilesize > BigInt(buf.length) || rawFileoff + rawFilesize > BigInt(buf.length)) {
        return null;
      }
      const fileoff = Number(rawFileoff);
      const filesize = Number(rawFilesize);
      if (nsects > 4096 || 72 + nsects * 80 > cmdsize) {
        return null;
      }
      if (segname === "__LINKEDIT") hasLinkedit = true;
      if (segname === "__TEXT") textSize = filesize;
      segments.push({ segname, vmaddr, vmsize, fileoff, filesize });
      let sectOff = off + 72;
      for (let s = 0; s < nsects; s++) {
        if (sectOff + 80 > off + cmdsize) return null;
        const sectname = buf.subarray(sectOff, sectOff + 16).toString("ascii").replace(/\0.*$/, "");
        const sectSeg = buf.subarray(sectOff + 16, sectOff + 32).toString("ascii").replace(/\0.*$/, "");
        const addr = buf.readBigUInt64LE(sectOff + 32);
        const rawSize = buf.readBigUInt64LE(sectOff + 40);
        const offset = buf.readUInt32LE(sectOff + 48);
        const flags = buf.readUInt32LE(sectOff + 64);
        const sectType = flags & 255;
        const isZerofill = sectType === 1 || sectType === 12;
        if (!isZerofill && offset > 0 && rawSize > 0n) {
          if (BigInt(offset) + rawSize > BigInt(buf.length)) {
            return null;
          }
        }
        const size = Number(rawSize);
        sections.push({ segname: sectSeg, sectname, addr, size, offset });
        sectOff += 80;
      }
    }
    off += cmdsize;
  }
  const fileOffsetToVA = (foff) => {
    for (const s of sections) {
      if (s.size > 0 && s.offset > 0 && foff >= s.offset && foff < s.offset + s.size) {
        return s.addr + BigInt(foff - s.offset);
      }
    }
    for (const seg of segments) {
      if (seg.filesize > 0 && foff >= seg.fileoff && foff < seg.fileoff + seg.filesize) {
        return seg.vmaddr + BigInt(foff - seg.fileoff);
      }
    }
    return 0n;
  };
  const vaToFileOffset = (va) => {
    for (const s of sections) {
      if (s.size > 0 && s.offset > 0 && va >= s.addr && va < s.addr + BigInt(s.size)) {
        const foff = s.offset + Number(va - s.addr);
        return foff >= 0 && foff <= buf.length ? foff : -1;
      }
    }
    for (const seg of segments) {
      if (seg.filesize > 0 && va >= seg.vmaddr && va < seg.vmaddr + BigInt(seg.filesize)) {
        const foff = seg.fileoff + Number(va - seg.vmaddr);
        return foff >= 0 && foff <= buf.length ? foff : -1;
      }
    }
    return -1;
  };
  const buildKey = uuid ? `macho:${uuid}:${textSize}` : `macho:${arch || "unknown"}:${textSize}`;
  return {
    format: "Mach-O",
    arch,
    cputype,
    uuid,
    buildKey,
    hasLinkedit,
    segments,
    sections,
    fileOffsetToVA,
    vaToFileOffset
  };
}
function extractPlistXml(rawOut) {
  const out = String(rawOut || "");
  const idx = out.indexOf("<?xml");
  if (idx !== -1) return out.slice(idx);
  const plistIdx = out.indexOf("<plist");
  if (plistIdx !== -1) return out.slice(plistIdx);
  return null;
}
function extractMachOEntitlementsXmlSync(sourcePath, options = {}) {
  if (!sourcePath || !fs2.existsSync(sourcePath)) return null;
  const runSync = typeof options._execFileSync === "function" ? options._execFileSync : execFileSync2;
  const codesignBin = options.codesignBin || "codesign";
  try {
    const out = runSync(codesignBin, ["-d", "--entitlements", "-", "--xml", sourcePath], {
      encoding: "utf8",
      timeout: 5e3,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return extractPlistXml(out);
  } catch (e) {
    const fallbackOut = (e && e.stdout ? String(e.stdout) : "") + (e && e.stderr ? String(e.stderr) : "");
    return extractPlistXml(fallbackOut);
  }
}
function resignMachOFileSync(filePath, entitlementsSourcePath = null, options = {}) {
  const runSync = typeof options._execFileSync === "function" ? options._execFileSync : execFileSync2;
  const codesignBin = options.codesignBin || "codesign";
  const xml = extractMachOEntitlementsXmlSync(entitlementsSourcePath || filePath, options);
  let entPath = null;
  try {
    const args = ["--force", "--sign", "-", "--options", "runtime"];
    if (xml) {
      entPath = path2.join(os2.tmpdir(), `ag-ent-${process.pid}-${Date.now()}.plist`);
      fs2.writeFileSync(entPath, xml, "utf8");
      args.push("--entitlements", entPath);
    }
    args.push(filePath);
    runSync(codesignBin, args, { encoding: "utf8", timeout: 3e4, stdio: ["ignore", "pipe", "pipe"] });
    runSync(codesignBin, ["--verify", "--deep", "--strict", "--verbose=1", filePath], {
      encoding: "utf8",
      timeout: 15e3,
      stdio: ["ignore", "pipe", "pipe"]
    });
    return { ok: true, entitlementsPreserved: Boolean(xml), signatureMode: "ad-hoc" };
  } finally {
    if (entPath) {
      try {
        fs2.unlinkSync(entPath);
      } catch {
      }
    }
  }
}
function shouldResignMachO(buf, options = {}) {
  if (options.skipCodesign === true) return false;
  const info = parseMachO64(buf);
  if (!info) return false;
  if (options.forceCodesign === true) return true;
  if (process.platform !== "darwin") return false;
  return Boolean(info.hasLinkedit);
}
function atomicWriteMachOBinarySync(targetPath, buf, options = {}) {
  const info = parseMachO64(buf);
  if (!info) {
    throw new Error("目标 Mach-O 二进制格式损坏或结构异常，拒绝写入");
  }
  const dir = path2.dirname(targetPath);
  const tmpPath = path2.join(dir, `${path2.basename(targetPath)}.tmp_${process.pid}_${Date.now()}`);
  let signResult = { entitlementsPreserved: false, signatureMode: "unchanged" };
  try {
    fs2.writeFileSync(tmpPath, buf);
    try {
      fs2.chmodSync(tmpPath, 493);
    } catch {
    }
    if (shouldResignMachO(buf, options)) {
      signResult = resignMachOFileSync(tmpPath, options.entitlementsSourcePath || targetPath, options);
    }
    fs2.renameSync(tmpPath, targetPath);
    return signResult;
  } catch (err) {
    try {
      if (fs2.existsSync(tmpPath)) fs2.unlinkSync(tmpPath);
    } catch {
    }
    throw err;
  }
}

// src/server/ai-gateway/context_unlock.ts
var DEFAULT_TARGET = "/Applications/Antigravity.app/Contents/Resources/bin/language_server";
var STATE_DIR = path3.join(os3.homedir(), ".ai-gateway-bridge", "context-unlock");
var BACKUP_DIR = path3.join(STATE_DIR, "backups");
var STATE_FILE = path3.join(STATE_DIR, "state.json");
var LOG_FILE = path3.join(STATE_DIR, "patch.log");
var NOP_ARM64 = Buffer.from("1f2003d5", "hex");
var CLAMP_256K_ARM64 = Buffer.from("04009dd26400a0f27f00046b04009dd26400a0f26330849a", "hex");
var PATCH_256K_ARM64 = Buffer.concat([NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64]);
var FUNC_CHECKPOINT = "utils.GetCheckpointConfig";
var FUNC_SELECT_EXP_KEY = "config.selectCheckpointExperimentKey";
var FUNC_APPLY_EXP_OVERRIDE = "config.applyCheckpointExperimentOverride";
var FUNC_APPLY_FP_OVERRIDE = "config.applyFeatureProviderCheckpointOverrideConfig";
var statusCache = /* @__PURE__ */ new Map();
var versionCache = null;
function log(msg) {
  const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] ${msg}`;
  try {
    fs3.mkdirSync(STATE_DIR, { recursive: true });
    fs3.appendFileSync(LOG_FILE, line + "\n", "utf8");
  } catch {
  }
}
function sha256File(filePath) {
  const hash = crypto4.createHash("sha256");
  const fd = fs3.openSync(filePath, "r");
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024);
    let pos = 0;
    while (true) {
      const n = fs3.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally {
    fs3.closeSync(fd);
  }
  return hash.digest("hex");
}
function readState() {
  try {
    return JSON.parse(fs3.readFileSync(STATE_FILE, "utf8"));
  } catch {
    return {};
  }
}
function writeState(state) {
  fs3.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp-${process.pid}`;
  fs3.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n", "utf8");
  fs3.renameSync(tmp, STATE_FILE);
}
function getAntigravityVersion() {
  if (versionCache) return versionCache;
  try {
    versionCache = execFileSync3("/usr/bin/defaults", [
      "read",
      "/Applications/Antigravity.app/Contents/Info.plist",
      "CFBundleShortVersionString"
    ], { encoding: "utf8", timeout: 5e3 }).trim() || null;
  } catch {
    versionCache = null;
  }
  return versionCache;
}
function findPclntab(buf) {
  const magic = Buffer.from([241, 255, 255, 255, 0, 0]);
  let pos = 0;
  while (pos < buf.length - 64) {
    const idx = buf.indexOf(magic, pos);
    if (idx < 0) break;
    pos = idx + 1;
    const minLC = buf[idx + 6];
    const ptrSize = buf[idx + 7];
    if ((minLC === 1 || minLC === 2 || minLC === 4) && ptrSize === 8) {
      const nfunc = Number(buf.readBigUInt64LE(idx + 8));
      if (nfunc > 1e3 && nfunc < 5e6) {
        const fnOff = Number(buf.readBigUInt64LE(idx + 32));
        if (idx + fnOff + 16 <= buf.length) {
          const head = buf.subarray(idx + fnOff, idx + fnOff + 16);
          let valid = true;
          for (const b of head) {
            if (!(b >= 32 && b < 127 || b === 0)) {
              valid = false;
              break;
            }
          }
          if (valid) return { base: idx, nfunc };
        }
      }
    }
  }
  throw new Error("未检测到 Go .gopclntab 符号表");
}
function buildFunctions(buf, targetShortNames) {
  const { base, nfunc } = findPclntab(buf);
  const fnstart = base + Number(buf.readBigUInt64LE(base + 32));
  const pcln = base + Number(buf.readBigUInt64LE(base + 64));
  const targetSet = new Set(targetShortNames);
  const funcs = {};
  for (let i = 0; i < nfunc; i++) {
    const off = pcln + i * 8;
    if (off + 16 > buf.length) break;
    const entryoff = buf.readUInt32LE(off);
    const funcoff = buf.readUInt32LE(off + 4);
    const nextEntry = buf.readUInt32LE(off + 8);
    const rec = pcln + funcoff;
    if (rec + 8 > buf.length) continue;
    const nameoff = buf.readInt32LE(rec + 4);
    const s = fnstart + nameoff;
    if (s <= 0 || s >= buf.length) continue;
    const end = buf.indexOf(0, s);
    if (end < 0 || end - s > 500) continue;
    const fullName = buf.subarray(s, end).toString("ascii");
    const shortName = fullName.split("/").pop();
    if (targetSet.has(shortName) && !funcs[shortName]) {
      funcs[shortName] = { entryoff, size: Math.max(0, nextEntry - entryoff), fullName };
      if (Object.keys(funcs).length >= targetSet.size) break;
    }
  }
  return funcs;
}
function decodeArm64BlTarget(instr, pcVA) {
  if ((instr & 4227858432) >>> 0 !== 2483027968) return null;
  let imm26 = instr & 67108863;
  if (imm26 & 33554432) imm26 -= 67108864;
  return pcVA + BigInt(imm26 * 4);
}
function findGate3A(buf, text, symCheckpoint) {
  const fnOff = text.offset + symCheckpoint.entryoff;
  const body = buf.subarray(fnOff, Math.min(buf.length, fnOff + (symCheckpoint.size || 1536)));
  const hits = [];
  for (let i = 0; i <= body.length - 24; i += 4) {
    const slice = body.subarray(i, i + 24);
    if (slice.equals(CLAMP_256K_ARM64)) hits.push({ state: "orig", offset: fnOff + i });
    else if (slice.equals(PATCH_256K_ARM64)) hits.push({ state: "patched", offset: fnOff + i });
  }
  if (hits.length !== 1) {
    return { ok: false, reason: hits.length === 0 ? "未定位到 256K clamp 指令序列" : "定位到多个 clamp 候选，拒绝猜测" };
  }
  return { ok: true, ...hits[0] };
}
function isArm64CondBranch(instr) {
  const op = (instr & 2113929216) >>> 0;
  return op === 905969664 || op === 872415232;
}
function findGate3BSite(buf, text, symFn, symSelect) {
  const fnOff = text.offset + symFn.entryoff;
  const size = symFn.size || 512;
  const fnVA = text.addr + BigInt(symFn.entryoff);
  const selVA = text.addr + BigInt(symSelect.entryoff);
  const body = buf.subarray(fnOff, Math.min(buf.length, fnOff + size));
  const hits = [];
  for (let rel = 0; rel <= body.length - 8; rel += 4) {
    const instr = body.readUInt32LE(rel);
    const target = decodeArm64BlTarget(instr, fnVA + BigInt(rel));
    if (target !== selVA) continue;
    const winEnd = Math.min(body.length - 4, rel + 128);
    for (let j = rel + 4; j <= winEnd; j += 4) {
      const w = body.readUInt32LE(j);
      if (isArm64CondBranch(w)) {
        hits.push({ state: "orig", offset: fnOff + j, instr: w, fnName: symFn.fullName });
        break;
      }
      if (w === 3573751839) {
        hits.push({ state: "patched", offset: fnOff + j, instr: w, fnName: symFn.fullName });
        break;
      }
    }
  }
  if (hits.length !== 1) {
    return { ok: false, reason: hits.length === 0 ? "未定位到 Gate 3B 跳转站点" : "定位到多个 Gate 3B 候选，拒绝猜测" };
  }
  return { ok: true, ...hits[0] };
}
function listRunningProcesses(targetPath) {
  try {
    const out = execFileSync3("/bin/ps", ["-axo", "pid=,command="], { encoding: "utf8", timeout: 5e3 });
    const res = [];
    for (const line of out.split("\n")) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m) continue;
      const cmd = m[2].trim();
      if (cmd === targetPath || cmd.startsWith(targetPath + " ")) res.push({ pid: Number(m[1]), command: cmd });
    }
    return res;
  } catch {
    return [];
  }
}
function getProcessStartMs(pid) {
  try {
    const out = execFileSync3("/bin/ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", timeout: 5e3 }).trim();
    if (!out) return null;
    const t = Date.parse(out.replace(/\s+/g, " "));
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}
function inspectBinary(buf) {
  if (!isMachO64Buffer(buf)) return { ok: false, reason: "目标不是 Mach-O 64 位二进制" };
  const info = parseMachO64(buf);
  if (!info) return { ok: false, reason: "Mach-O 结构解析失败" };
  if (info.arch !== "arm64") return { ok: false, reason: `仅支持 arm64，当前为 ${info.arch}` };
  const text = info.sections.find((s) => s.segname === "__TEXT" && s.sectname === "__text");
  if (!text) return { ok: false, reason: "未找到 __TEXT,__text 节" };
  const funcs = buildFunctions(buf, [FUNC_CHECKPOINT, FUNC_SELECT_EXP_KEY, FUNC_APPLY_EXP_OVERRIDE, FUNC_APPLY_FP_OVERRIDE]);
  if (!funcs[FUNC_CHECKPOINT]) return { ok: false, reason: `缺少符号 ${FUNC_CHECKPOINT}` };
  if (!funcs[FUNC_SELECT_EXP_KEY]) return { ok: false, reason: `缺少符号 ${FUNC_SELECT_EXP_KEY}` };
  const gate3a = findGate3A(buf, text, funcs[FUNC_CHECKPOINT]);
  if (!gate3a.ok) return { ok: false, reason: gate3a.reason };
  const candidateFns = [FUNC_APPLY_EXP_OVERRIDE, FUNC_APPLY_FP_OVERRIDE].map((n) => funcs[n]).filter(Boolean);
  if (candidateFns.length === 0) return { ok: false, reason: "缺少 checkpoint override 函数符号" };
  const matches = [];
  for (const fn of candidateFns) {
    const r = findGate3BSite(buf, text, fn, funcs[FUNC_SELECT_EXP_KEY]);
    if (r.ok) matches.push(r);
    else if (r.reason && !/^未定位到/.test(r.reason)) return { ok: false, reason: r.reason };
  }
  if (matches.length !== 1) {
    return { ok: false, reason: matches.length === 0 ? "未定位到 Gate 3B 跳转站点（可能 Antigravity 版本结构已变化）" : "同时匹配到多个 Gate 3B 站点，拒绝写入" };
  }
  return { ok: true, gate3a, gate3b: matches[0] };
}
function resolveAgyCliPath() {
  if (process.platform !== "darwin") return null;
  const home = os3.homedir();
  const candidates = [
    path3.join(home, ".gemini", "bin", "agy"),
    "/usr/local/bin/agy",
    "/opt/homebrew/bin/agy"
  ];
  for (const p of candidates) {
    try {
      if (fs3.existsSync(p)) return p;
    } catch {
    }
  }
  return null;
}
function getUnlockTargets(opts = {}) {
  if (opts.targetPath) return [{ key: "target", name: "目标二进制", targetPath: opts.targetPath }];
  const list = [{ key: "desktop", name: "Antigravity 语言服务", targetPath: DEFAULT_TARGET }];
  const cli = resolveAgyCliPath();
  if (cli) list.push({ key: "agy-cli", name: "agy CLI", targetPath: cli });
  return list;
}
function inspectSingleTarget(targetPath) {
  const platformSupported = process.platform === "darwin" && process.arch === "arm64";
  if (!platformSupported) {
    return {
      supported: false,
      unlocked: false,
      partial: false,
      needsRestart: false,
      runningUnlocked: false,
      targetPath,
      reason: "仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁"
    };
  }
  if (!fs3.existsSync(targetPath)) {
    return {
      supported: false,
      unlocked: false,
      partial: false,
      needsRestart: false,
      runningUnlocked: false,
      targetPath,
      reason: `未找到目标文件: ${targetPath}`
    };
  }
  let stat;
  try {
    stat = fs3.statSync(targetPath);
  } catch (e) {
    return { supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false, targetPath, reason: e.message };
  }
  const cached = statusCache.get(targetPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { ...cached.result, ...computeRuntimeFlags(cached.result, targetPath, stat.mtimeMs) };
  }
  let buf;
  try {
    buf = fs3.readFileSync(targetPath);
  } catch (e) {
    return { supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false, targetPath, reason: e.message };
  }
  const inspected = inspectBinary(buf);
  const version = getAntigravityVersion();
  if (!inspected.ok) {
    const result2 = {
      supported: false,
      unlocked: false,
      partial: false,
      needsRestart: false,
      runningUnlocked: false,
      targetPath,
      version,
      reason: inspected.reason
    };
    statusCache.set(targetPath, { mtimeMs: stat.mtimeMs, size: stat.size, result: result2 });
    return result2;
  }
  const unlocked = inspected.gate3a.state === "patched" && inspected.gate3b.state === "patched";
  const partial = inspected.gate3a.state !== inspected.gate3b.state;
  const result = {
    supported: true,
    unlocked,
    partial,
    needsRestart: false,
    runningUnlocked: false,
    targetPath,
    version,
    sha256: sha256File(targetPath),
    reason: partial ? "检测到半补丁状态，请先恢复原版二进制再重新解锁" : null,
    gate3a: { state: inspected.gate3a.state, offset: inspected.gate3a.offset },
    gate3b: { state: inspected.gate3b.state, offset: inspected.gate3b.offset, fnName: inspected.gate3b.fnName }
  };
  statusCache.set(targetPath, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return { ...result, ...computeRuntimeFlags(result, targetPath, stat.mtimeMs) };
}
function getContextUnlockStatus(opts = {}) {
  const platformSupported = process.platform === "darwin" && process.arch === "arm64";
  const defs = getUnlockTargets(opts);
  const targets = defs.map((t) => {
    const info = inspectSingleTarget(t.targetPath);
    return {
      key: t.key,
      name: t.name,
      targetPath: t.targetPath,
      supported: info.supported,
      unlocked: Boolean(info.unlocked),
      partial: Boolean(info.partial),
      needsRestart: Boolean(info.needsRestart),
      runningUnlocked: Boolean(info.runningUnlocked),
      version: info.version || null,
      sha256: info.sha256 || null,
      reason: info.reason || null,
      gate3a: info.gate3a || null,
      gate3b: info.gate3b || null
    };
  });
  const primary = targets[0] || { targetPath: DEFAULT_TARGET, version: null, sha256: null };
  const allSupported = platformSupported && targets.length > 0 && targets.every((t) => t.supported);
  let supported = allSupported;
  let reason = null;
  if (!platformSupported) {
    supported = false;
    reason = "仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁";
  } else if (!allSupported) {
    reason = targets.find((t) => !t.supported && t.reason)?.reason || "无法识别目标二进制";
    const primaryOk = primary && primary.supported;
    supported = Boolean(primaryOk);
  }
  const unlocked = targets.length > 0 && targets.every((t) => t.unlocked);
  const partial = targets.some((t) => t.partial);
  const needsRestart = targets.some((t) => t.needsRestart);
  const runningUnlocked = targets.some((t) => t.runningUnlocked);
  if (partial) reason = "检测到半补丁状态，请先恢复原版二进制后再重新解锁";
  return {
    supported,
    unlocked,
    partial,
    needsRestart,
    runningUnlocked,
    targetPath: primary.targetPath,
    version: primary.version || getAntigravityVersion(),
    sha256: primary.sha256 || null,
    reason,
    targets
  };
}
function computeRuntimeFlags(result, targetPath, fileMtimeMs) {
  if (!result.supported || !result.unlocked) return { needsRestart: false, runningUnlocked: false };
  const procs = listRunningProcesses(targetPath);
  if (procs.length === 0) return { needsRestart: false, runningUnlocked: false };
  let needsRestart = false;
  let runningUnlocked = false;
  for (const p of procs) {
    const st = getProcessStartMs(p.pid);
    if (st === null || st < fileMtimeMs - 1e3) needsRestart = true;
    else runningUnlocked = true;
  }
  return { needsRestart, runningUnlocked };
}
function applySingleTarget(targetPath, targetName) {
  const buf = fs3.readFileSync(targetPath);
  const inspected = inspectBinary(buf);
  if (!inspected.ok) {
    return { ok: false, targetPath, error: inspected.reason || "无法识别目标二进制" };
  }
  const gate3a = inspected.gate3a;
  const gate3b = inspected.gate3b;
  if (gate3a.state === "patched" && gate3b.state === "patched") {
    return { ok: true, alreadyUnlocked: true, targetPath, name: targetName };
  }
  if (gate3a.state !== "orig" || gate3b.state !== "orig") {
    return { ok: false, targetPath, error: "检测到半补丁状态，请先还原原版二进制再重新解锁" };
  }
  const currentSha = sha256File(targetPath);
  const base = path3.basename(targetPath);
  fs3.mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = path3.join(BACKUP_DIR, `${base}_${currentSha.slice(0, 12)}.orig`);
  if (!fs3.existsSync(backupPath)) {
    fs3.copyFileSync(targetPath, backupPath);
    const backupSha = sha256File(backupPath);
    if (backupSha !== currentSha) {
      try {
        fs3.unlinkSync(backupPath);
      } catch {
      }
      return { ok: false, targetPath, error: "原版备份哈希校验不一致，已中止" };
    }
  }
  const version = getAntigravityVersion();
  fs3.writeFileSync(path3.join(BACKUP_DIR, `${base}_${currentSha.slice(0, 12)}.json`), JSON.stringify({
    targetPath,
    version,
    origSha256: currentSha,
    backupPath,
    createdAt: (/* @__PURE__ */ new Date()).toISOString(),
    mode: "dynamic"
  }, null, 2) + "\n", "utf8");
  for (let i = 0; i < 6; i++) NOP_ARM64.copy(buf, gate3a.offset + i * 4);
  NOP_ARM64.copy(buf, gate3b.offset);
  let writeRes;
  try {
    writeRes = atomicWriteMachOBinarySync(targetPath, buf, {
      entitlementsSourcePath: targetPath,
      codesignBin: "/usr/bin/codesign"
    });
  } catch (e) {
    return { ok: false, targetPath, error: `写入或重签名失败: ${e && e.message ? e.message : e}` };
  }
  const verifyBuf = fs3.readFileSync(targetPath);
  const verify3a = verifyBuf.subarray(gate3a.offset, gate3a.offset + 24).equals(PATCH_256K_ARM64);
  const verify3b = verifyBuf.readUInt32LE(gate3b.offset) === 3573751839;
  if (!verify3a || !verify3b) {
    return { ok: false, targetPath, error: "补丁写入后校验不通过" };
  }
  const afterSha = sha256File(targetPath);
  const newState = {
    targetPath,
    version,
    origSha256: currentSha,
    patchedSha256: afterSha,
    backupPath,
    patchedAt: (/* @__PURE__ */ new Date()).toISOString(),
    mode: "dynamic",
    status: "patched",
    signatureMode: writeRes.signatureMode,
    entitlementsPreserved: writeRes.entitlementsPreserved,
    gate3a: { offset: gate3a.offset, state: "patched" },
    gate3b: { offset: gate3b.offset, state: "patched", fnName: gate3b.fnName }
  };
  const prevState = readState();
  const nextState = { targets: { ...prevState.targets || {} } };
  nextState.targets[targetPath] = newState;
  writeState(nextState);
  statusCache.delete(targetPath);
  log(`解锁补丁已写入(${base}): version=${version || "?"} origSha=${currentSha.slice(0, 12)} newSha=${afterSha.slice(0, 12)} sig=${writeRes.signatureMode || "?"} ent=${writeRes.entitlementsPreserved ? "yes" : "no"}`);
  return { ok: true, alreadyUnlocked: false, targetPath, name: targetName };
}
async function applyContextUnlock(opts = {}) {
  const platformSupported = process.platform === "darwin" && process.arch === "arm64";
  if (!platformSupported) {
    return { ok: false, error: "仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁" };
  }
  const defs = getUnlockTargets(opts);
  const results = [];
  const errors = [];
  let anyPatched = false;
  for (const t of defs) {
    if (t.key === "desktop" && !fs3.existsSync(t.targetPath)) {
      results.push({ ok: false, targetPath: t.targetPath, name: t.name, error: `未找到目标文件: ${t.targetPath}` });
      errors.push(`${t.name}: 未找到目标文件`);
      continue;
    }
    if (t.key === "agy-cli" && !fs3.existsSync(t.targetPath)) {
      results.push({ ok: true, skipped: true, targetPath: t.targetPath, name: t.name });
      continue;
    }
    try {
      const r = applySingleTarget(t.targetPath, t.name);
      results.push(r);
      if (!r.ok) errors.push(`${t.name}: ${r.error || "未知错误"}`);
      else if (!r.alreadyUnlocked) anyPatched = true;
    } catch (e) {
      const r = { ok: false, targetPath: t.targetPath, name: t.name, error: e && e.message ? e.message : String(e) };
      results.push(r);
      errors.push(`${t.name}: ${r.error}`);
    }
  }
  const allOk = errors.length === 0;
  const statusOpts = opts.targetPath ? { targetPath: opts.targetPath } : {};
  return {
    ok: allOk,
    alreadyUnlocked: allOk && !anyPatched,
    error: allOk ? void 0 : errors.join("；"),
    results,
    status: getContextUnlockStatus(statusOpts)
  };
}

// src/server/ai-gateway/daemon_manager.ts
import fs4 from "node:fs";
import os4 from "node:os";
import path4 from "node:path";
import { execFile as execFile10, spawn as spawn7 } from "node:child_process";
import { promisify as promisify2 } from "node:util";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var execFileAsync2 = promisify2(execFile10);
var __dirname2 = path4.dirname(fileURLToPath2(import.meta.url));
var DAEMON_SCRIPT = path4.join(__dirname2, "agw-daemon.mjs");
var CONFIG_DIR = path4.join(os4.homedir(), ".ai-gateway-bridge");
var PID_FILE = path4.join(CONFIG_DIR, "daemon.pid");
var LOG_FILE2 = path4.join(CONFIG_DIR, "daemon.log");
var MAC_LABEL = "com.agb.ai-gateway-bridge";
function getMacPlistPath() {
  return path4.join(os4.homedir(), "Library", "LaunchAgents", `${MAC_LABEL}.plist`);
}
function getWinStartupVbsPath() {
  const appData = process.env.APPDATA || path4.join(os4.homedir(), "AppData", "Roaming");
  return path4.join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup", "ai-gateway-bridge.vbs");
}
function getLinuxUnitPath() {
  return path4.join(os4.homedir(), ".config", "systemd", "user", "ai-gateway-bridge.service");
}
async function resolveNodeRuntime() {
  if (process.platform === "win32") {
    try {
      const { stdout } = await execFileAsync2("where", ["node"], { windowsHide: true, timeout: 4e3 });
      const first = stdout.split(/\r?\n/).map((s) => s.trim()).find((s) => s && fs4.existsSync(s));
      if (first) return { bin: first, env: {} };
    } catch {
    }
    return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
  }
  const candidates = [
    "/opt/homebrew/bin/node",
    "/usr/local/bin/node",
    "/usr/bin/node"
  ];
  for (const c of candidates) {
    if (fs4.existsSync(c)) return { bin: c, env: {} };
  }
  try {
    const { stdout } = await execFileAsync2("/bin/sh", ["-lc", "command -v node"], { timeout: 4e3 });
    const found = stdout.trim();
    if (found && fs4.existsSync(found)) return { bin: found, env: {} };
  } catch {
  }
  return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: "1" } };
}
function xmlEscape(s) {
  return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}
function vbsEscape(s) {
  return String(s).replace(/"/g, '""');
}
function readPidMeta() {
  try {
    if (!fs4.existsSync(PID_FILE)) return null;
    return JSON.parse(fs4.readFileSync(PID_FILE, "utf8"));
  } catch {
    return null;
  }
}
function isInstalled() {
  if (process.platform === "darwin") return fs4.existsSync(getMacPlistPath());
  if (process.platform === "win32") return fs4.existsSync(getWinStartupVbsPath());
  return fs4.existsSync(getLinuxUnitPath());
}
function getPlatformHint() {
  if (process.platform === "darwin") return "macOS LaunchAgent（开机自启，关闭 Antigravity 后继续运行）";
  if (process.platform === "win32") return "Windows 用户启动项（静默后台运行、无黑框，关闭 Antigravity 后继续运行）";
  return "Linux 用户后台服务（关闭 Antigravity 后继续运行）";
}
async function probeRunningBridge(host = "127.0.0.1", port = 18910) {
  try {
    const resp = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(1200) });
    if (!resp.ok) return null;
    const data = await resp.json();
    if (data && data.service === "ai-gateway-bridge") return data;
  } catch {
  }
  return null;
}
async function waitForDaemonHealth(host, port, timeoutMs = 6e3) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const health = await probeRunningBridge(host, port);
    if (health && health.mode === "daemon" && health.running) return health;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}
async function sendDaemonControl(action, host = "127.0.0.1", port = 18910) {
  const meta = readPidMeta();
  if (!meta?.controlToken) return false;
  const targetPort = meta.port || port;
  const targetHost = meta.host || host;
  try {
    const resp = await fetch(`http://${targetHost}:${targetPort}/__control/${action}`, {
      method: "POST",
      headers: { "x-agb-control-token": meta.controlToken },
      signal: AbortSignal.timeout(3e3)
    });
    return resp.ok;
  } catch {
    return false;
  }
}
async function installAndStartDaemon({ host = "127.0.0.1", port = 18910 }) {
  fs4.mkdirSync(CONFIG_DIR, { recursive: true });
  const runtime = await resolveNodeRuntime();
  if (process.platform === "darwin") {
    const plistPath = getMacPlistPath();
    fs4.mkdirSync(path4.dirname(plistPath), { recursive: true });
    const uid = typeof process.getuid === "function" ? process.getuid() : 501;
    try {
      await execFileAsync2("launchctl", ["bootout", `gui/${uid}/${MAC_LABEL}`], { timeout: 5e3 });
    } catch {
    }
    const envEntries = Object.entries(runtime.env).map(([k, v]) => `    <key>${xmlEscape(k)}</key>
    <string>${xmlEscape(v)}</string>`).join("\n");
    const envBlock = envEntries ? `  <key>EnvironmentVariables</key>
  <dict>
${envEntries}
  </dict>
` : "";
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${MAC_LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${xmlEscape(runtime.bin)}</string>
    <string>${xmlEscape(DAEMON_SCRIPT)}</string>
  </array>
${envBlock}  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>StandardOutPath</key>
  <string>${xmlEscape(LOG_FILE2)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(LOG_FILE2)}</string>
</dict>
</plist>
`;
    fs4.writeFileSync(plistPath, plist, "utf8");
    await execFileAsync2("launchctl", ["bootstrap", `gui/${uid}`, plistPath], { timeout: 8e3 });
  } else if (process.platform === "win32") {
    const vbsPath = getWinStartupVbsPath();
    fs4.mkdirSync(path4.dirname(vbsPath), { recursive: true });
    const setEnvLines = Object.entries(runtime.env).map(([k, v]) => `sh.Environment("Process")("${vbsEscape(k)}") = "${vbsEscape(v)}"`).join("\r\n");
    const cmd = `"""${vbsEscape(runtime.bin)}"" ""${vbsEscape(DAEMON_SCRIPT)}"""`;
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      setEnvLines,
      `sh.Run ${cmd}, 0, False`,
      ""
    ].filter(Boolean).join("\r\n");
    fs4.writeFileSync(vbsPath, Buffer.concat([Buffer.from([255, 254]), Buffer.from(vbs, "utf16le")]));
    const child = spawn7(runtime.bin, [DAEMON_SCRIPT], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      env: { ...process.env, ...runtime.env }
    });
    child.unref();
  } else {
    const unitPath = getLinuxUnitPath();
    fs4.mkdirSync(path4.dirname(unitPath), { recursive: true });
    const envLines = Object.entries(runtime.env).map(([k, v]) => `Environment=${k}=${v}`).join("\n");
    const unit = `[Unit]
Description=AI Gateway Bridge (OpenAI <-> Anthropic)
After=network.target

[Service]
Type=simple
ExecStart="${runtime.bin}" "${DAEMON_SCRIPT}"
${envLines}
Restart=always
RestartSec=2

[Install]
WantedBy=default.target
`;
    fs4.writeFileSync(unitPath, unit, "utf8");
    let systemdOk = false;
    try {
      await execFileAsync2("systemctl", ["--user", "daemon-reload"], { timeout: 5e3 });
      await execFileAsync2("systemctl", ["--user", "enable", "--now", "ai-gateway-bridge.service"], { timeout: 5e3 });
      systemdOk = true;
    } catch {
    }
    if (!systemdOk) {
      const child = spawn7(runtime.bin, [DAEMON_SCRIPT], {
        detached: true,
        stdio: "ignore",
        env: { ...process.env, ...runtime.env }
      });
      child.unref();
    }
  }
  const health = await waitForDaemonHealth(host, port, 6500);
  if (!health) {
    throw new Error("独立后台进程未能在预期时间内就绪，请点击「日志」查看详情");
  }
  return health;
}
async function stopAndUninstallDaemon({ host = "127.0.0.1", port = 18910 }) {
  const meta = readPidMeta();
  if (process.platform === "darwin") {
    const uid = typeof process.getuid === "function" ? process.getuid() : 501;
    try {
      await execFileAsync2("launchctl", ["bootout", `gui/${uid}/${MAC_LABEL}`], { timeout: 6e3 });
    } catch {
    }
    const plistPath = getMacPlistPath();
    try {
      if (fs4.existsSync(plistPath)) fs4.unlinkSync(plistPath);
    } catch {
    }
  } else if (process.platform === "win32") {
    const vbsPath = getWinStartupVbsPath();
    try {
      if (fs4.existsSync(vbsPath)) fs4.unlinkSync(vbsPath);
    } catch {
    }
  } else {
    try {
      await execFileAsync2("systemctl", ["--user", "disable", "--now", "ai-gateway-bridge.service"], { timeout: 5e3 });
    } catch {
    }
    const unitPath = getLinuxUnitPath();
    try {
      if (fs4.existsSync(unitPath)) fs4.unlinkSync(unitPath);
    } catch {
    }
  }
  await sendDaemonControl("stop", host, port);
  if (meta?.pid) {
    try {
      process.kill(meta.pid, "SIGTERM");
    } catch {
    }
  }
  const end = Date.now() + 3500;
  while (Date.now() < end) {
    const h = await probeRunningBridge(host, port);
    if (!h) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  try {
    if (fs4.existsSync(PID_FILE)) fs4.unlinkSync(PID_FILE);
  } catch {
  }
}
async function restartDaemon({ host = "127.0.0.1", port = 18910 }) {
  if (process.platform === "darwin") {
    return await installAndStartDaemon({ host, port });
  }
  const meta = readPidMeta();
  const stopPort = meta?.port || port;
  await sendDaemonControl("stop", host, stopPort);
  if (meta?.pid) {
    try {
      process.kill(meta.pid, "SIGTERM");
    } catch {
    }
  }
  const end = Date.now() + 3500;
  while (Date.now() < end) {
    const h = await probeRunningBridge(host, stopPort);
    if (!h) break;
    await new Promise((r) => setTimeout(r, 150));
  }
  return await installAndStartDaemon({ host, port });
}
function readDaemonLogs(maxLines = 120) {
  try {
    if (!fs4.existsSync(LOG_FILE2)) return [];
    const lines = fs4.readFileSync(LOG_FILE2, "utf8").split(/\r?\n/).filter(Boolean);
    return lines.slice(-maxLines);
  } catch {
    return [];
  }
}

// src/server/ai-gateway/routes.ts
var CONFIG_DIR2 = path5.join(os5.homedir(), ".ai-gateway-bridge");
var CONFIG_FILE = path5.join(CONFIG_DIR2, "config.json");
var DEFAULT_CONFIG = {
  upstreamBase: "",
  apiKey: "",
  host: "127.0.0.1",
  port: 18910,
  autoStart: true,
  keepRunningInBackground: false,
  defaultModel: "",
  targetAgyProviderId: "",
  targetAgyProviderName: "",
  modelConfigs: {}
};
var logs = [];
function addLog(...args) {
  const line = `[${(/* @__PURE__ */ new Date()).toLocaleTimeString("zh-CN", { hour12: false })}] ${args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ")}`;
  logs.push(line);
  if (logs.length > 200) logs.splice(0, logs.length - 200);
}
function loadConfig() {
  try {
    if (fs5.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs5.readFileSync(CONFIG_FILE, "utf8"));
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        upstreamBase: normalizeUpstreamBase(raw.upstreamBase ?? DEFAULT_CONFIG.upstreamBase),
        port: Number(raw.port) || DEFAULT_CONFIG.port
      };
    }
  } catch (e) {
    addLog("读取配置失败，使用默认值:", e.message);
  }
  return { ...DEFAULT_CONFIG };
}
function saveConfig(next) {
  fs5.mkdirSync(CONFIG_DIR2, { recursive: true });
  const clean = {
    ...DEFAULT_CONFIG,
    ...next,
    upstreamBase: normalizeUpstreamBase(next.upstreamBase),
    port: Math.max(1024, Math.min(65535, Math.trunc(Number(next.port) || 18910))),
    host: "127.0.0.1"
  };
  fs5.writeFileSync(CONFIG_FILE, JSON.stringify(clean, null, 2), { mode: 384 });
  return clean;
}
function maskKey2(k) {
  if (!k || k.length <= 10) return k ? "****" : "";
  return `${k.slice(0, 6)}...${k.slice(-4)}`;
}
var config = loadConfig();
var bridge = createBridgeManager({ getConfig: () => config, onLog: addLog, mode: "sidecar" });
async function getEffectiveStatus() {
  const local = bridge.getStatus();
  const daemonInstalled = isInstalled();
  const daemonPlatformHint = getPlatformHint();
  if (local.running) {
    return { ...local, daemonInstalled, daemonPlatformHint };
  }
  const external = await probeRunningBridge(config.host, config.port);
  if (external && external.running) {
    return { ...external, daemonInstalled, daemonPlatformHint };
  }
  return {
    ...local,
    host: config.host,
    port: config.port,
    listenUrl: `http://${config.host}:${config.port}/v1`,
    daemonInstalled,
    daemonPlatformHint
  };
}
async function maybeAutoHydrateKey() {
  if (config.apiKey) return;
  try {
    const cc = await inspectCcSwitch(`http://${config.host}:${config.port}/v1`, config.upstreamBase);
    const match = cc.importCandidates.find((c) => c.matchesCurrentUpstream) || cc.importCandidates[0];
    if (match) {
      const creds = await readCredentialsFromCcSwitch(match.id, match.appType);
      config = saveConfig({ ...config, upstreamBase: creds.upstreamBase, apiKey: creds.apiKey });
      addLog(`已从 CC Switch (${match.appType}/${match.name}) 自动读取网关配置`);
    }
  } catch {
  }
}
function registerAiGatewayRoutes(app2) {
  app2.page("/agw", () => new Response(fs5.readFileSync(path5.join(__dirname, "agw.html"), "utf8"), {
    contentType: "text/html; charset=utf-8",
    headers: { "Cache-Control": "no-store" }
  }));
  app2.api("/api/overview", async () => {
    const status = await getEffectiveStatus();
    const cc = await inspectCcSwitch(status.listenUrl, config.upstreamBase).catch(() => ({
      installed: false,
      agyProviders: [],
      importCandidates: [],
      activeAgy: null
    }));
    return {
      ok: true,
      status,
      config: {
        upstreamBase: config.upstreamBase,
        hasApiKey: Boolean(config.apiKey),
        apiKeyMask: maskKey2(config.apiKey),
        host: config.host,
        port: config.port,
        autoStart: config.autoStart !== false,
        keepRunningInBackground: Boolean(config.keepRunningInBackground || status.mode === "daemon" || status.daemonInstalled),
        defaultModel: config.defaultModel,
        targetAgyProviderId: config.targetAgyProviderId,
        targetAgyProviderName: config.targetAgyProviderName,
        modelConfigs: config.modelConfigs || {},
        allowedEfforts: ALLOWED_EFFORTS
      },
      ccSwitch: cc
    };
  }, "GET");
  app2.api("/api/config", async (data) => {
    const prevPort = config.port;
    const prevUpstream = config.upstreamBase;
    const patch = {};
    if (data?.upstreamBase !== void 0) patch.upstreamBase = normalizeUpstreamBase(data.upstreamBase);
    if (data?.apiKey !== void 0 && String(data.apiKey).trim() !== "") patch.apiKey = String(data.apiKey).trim();
    if (data?.clearApiKey === true) patch.apiKey = "";
    if (data?.port !== void 0) patch.port = Math.max(1024, Math.min(65535, Math.trunc(Number(data.port) || 18910)));
    if (data?.autoStart !== void 0) patch.autoStart = Boolean(data.autoStart);
    if (data?.defaultModel !== void 0) patch.defaultModel = String(data.defaultModel || "");
    if (data?.targetAgyProviderId !== void 0) patch.targetAgyProviderId = String(data.targetAgyProviderId || "");
    if (data?.targetAgyProviderName !== void 0) patch.targetAgyProviderName = String(data.targetAgyProviderName || "");
    config = saveConfig({ ...config, ...patch });
    if (config.upstreamBase !== prevUpstream) bridge.clearCache();
    const curStatus = await getEffectiveStatus();
    if (curStatus.mode === "daemon" && curStatus.running) {
      const ok = await sendDaemonControl("reload", config.host, prevPort);
      if (!ok || config.port !== prevPort) {
        await new Promise((r) => setTimeout(r, 300));
        const after = await probeRunningBridge(config.host, config.port);
        if (!after) await restartDaemon({ host: config.host, port: config.port });
      }
    } else if (config.port !== prevPort && bridge.getStatus().running) {
      await bridge.restart();
    }
    return { ok: true, status: await getEffectiveStatus(), apiKeyMask: maskKey2(config.apiKey), hasApiKey: Boolean(config.apiKey) };
  }, "POST");
  app2.api("/api/daemon/toggle", async (data) => {
    const enable = Boolean(data?.enable);
    if (enable) {
      config = saveConfig({ ...config, keepRunningInBackground: true });
      await bridge.stop();
      try {
        await installAndStartDaemon({ host: config.host, port: config.port });
        addLog(`已开启后台独立常驻模式 (${config.host}:${config.port})`);
        return { ok: true, status: await getEffectiveStatus() };
      } catch (e) {
        config = saveConfig({ ...config, keepRunningInBackground: false });
        if (config.autoStart !== false) {
          try {
            await bridge.start();
          } catch {
          }
        }
        addLog("开启后台独立常驻失败，已回滚到随插件运行:", e.message);
        return { ok: false, error: e.message, status: await getEffectiveStatus() };
      }
    } else {
      config = saveConfig({ ...config, keepRunningInBackground: false });
      await stopAndUninstallDaemon({ host: config.host, port: config.port });
      if (config.autoStart !== false) {
        try {
          await bridge.start();
        } catch (e) {
          addLog("切回随插件运行启动失败:", e.message);
        }
      }
      addLog("已关闭后台独立常驻并切换回随插件运行");
      return { ok: true, status: await getEffectiveStatus() };
    }
  }, "POST");
  app2.api("/api/bridge/start", async () => {
    const cur = await getEffectiveStatus();
    if (cur.running) return { ok: true, status: cur };
    if (config.keepRunningInBackground || isInstalled()) {
      await installAndStartDaemon({ host: config.host, port: config.port });
    } else {
      await bridge.start();
    }
    return { ok: true, status: await getEffectiveStatus() };
  }, "POST");
  app2.api("/api/bridge/stop", async () => {
    const cur = await getEffectiveStatus();
    if (cur.mode === "daemon" || cur.daemonInstalled) {
      config = saveConfig({ ...config, keepRunningInBackground: false });
      await stopAndUninstallDaemon({ host: config.host, port: config.port });
      addLog("已停止独立常驻后台服务");
    }
    await bridge.stop();
    return { ok: true, status: await getEffectiveStatus() };
  }, "POST");
  app2.api("/api/bridge/restart", async () => {
    const cur = await getEffectiveStatus();
    if (cur.mode === "daemon" || cur.daemonInstalled) {
      await bridge.stop();
      await restartDaemon({ host: config.host, port: config.port });
      addLog("已重启独立常驻后台服务");
    } else {
      await bridge.restart();
    }
    return { ok: true, status: await getEffectiveStatus() };
  }, "POST");
  app2.api("/api/models", async (data) => {
    const force = Boolean(data?.force);
    const rawModels = await bridge.fetchModels(void 0, force);
    const status = await getEffectiveStatus();
    const cc = await inspectCcSwitch(status.listenUrl, config.upstreamBase).catch(() => null);
    const targetAgy = cc?.agyProviders?.find((p) => p.id === config.targetAgyProviderId) || cc?.agyProviders?.find((p) => p.isBridged) || cc?.agyProviders?.find((p) => p.id !== "default") || null;
    const ccOpts = targetAgy?.modelOptions || {};
    const userCfgs = config.modelConfigs || {};
    const models = rawModels.map((m) => {
      const base = defaultModelOption(m.id);
      const fromCc = ccOpts[m.id] || {};
      const fromUser = userCfgs[m.id] || {};
      const effortVariants = Array.isArray(fromUser.effortVariants) ? normalizeEffortVariants(fromUser.effortVariants) : Array.isArray(fromCc.effortVariants) && fromCc.effortVariants.length > 0 ? normalizeEffortVariants(fromCc.effortVariants) : base.effortVariants || [];
      return {
        ...m,
        effortVariants: effortVariants || [],
        defaultEffort: typeof fromUser.defaultEffort === "string" ? fromUser.defaultEffort : "",
        maxTokens: Number(fromUser.maxTokens || fromCc.maxTokens || base.maxTokens),
        maxOutputTokens: Number(fromUser.maxOutputTokens || fromCc.maxOutputTokens || base.maxOutputTokens),
        supportsImages: typeof fromUser.supportsImages === "boolean" ? fromUser.supportsImages : typeof fromCc.supportsImages === "boolean" ? fromCc.supportsImages : Boolean(base.supportsImages)
      };
    });
    return { ok: true, models, status };
  }, "POST");
  app2.api("/api/models/config", async (data) => {
    const nextConfigs = { ...config.modelConfigs || {} };
    const items = Array.isArray(data?.items) ? data.items : data?.modelId ? [data] : [];
    if (items.length === 0) return { ok: false, error: "缺少模型配置参数" };
    for (const item of items) {
      const modelId = String(item?.modelId || "").trim();
      if (!modelId) continue;
      const prev = nextConfigs[modelId] || {};
      const updated = { ...prev };
      if (Array.isArray(item.effortVariants)) {
        updated.effortVariants = normalizeEffortVariants(item.effortVariants) || [];
      }
      if (item.defaultEffort !== void 0) {
        const eff = String(item.defaultEffort || "").trim().toLowerCase();
        updated.defaultEffort = eff === "off" || ALLOWED_EFFORTS.includes(eff) ? eff : "";
      }
      if (item.maxTokens !== void 0 && Number.isFinite(Number(item.maxTokens))) {
        updated.maxTokens = Math.max(16384, Math.trunc(Number(item.maxTokens)));
      }
      if (item.maxOutputTokens !== void 0 && Number.isFinite(Number(item.maxOutputTokens))) {
        updated.maxOutputTokens = Math.max(1024, Math.trunc(Number(item.maxOutputTokens)));
      }
      if (typeof item.supportsImages === "boolean") {
        updated.supportsImages = item.supportsImages;
      }
      nextConfigs[modelId] = updated;
    }
    config = saveConfig({ ...config, modelConfigs: nextConfigs });
    const st = await getEffectiveStatus();
    if (st.mode === "daemon" && st.running) await sendDaemonControl("reload", config.host, config.port);
    addLog(`已更新 ${items.length} 个模型的思考等级/参数配置`);
    return { ok: true, modelConfigs: config.modelConfigs };
  }, "POST");
  app2.api("/api/models/test", async (data) => {
    const modelId = String(data?.modelId || "").trim();
    if (!modelId) return { ok: false, error: "缺少 modelId" };
    const st = await getEffectiveStatus();
    if (!st.running) return { ok: false, error: "本地桥接服务未运行，请先启动服务" };
    const externalTarget = st.mode === "daemon" ? { host: st.host, port: st.port } : null;
    return await bridge.testModel(modelId, void 0, externalTarget);
  }, "POST");
  app2.api("/api/ccswitch/import", async (data) => {
    const providerId = String(data?.providerId || "").trim();
    const appType = String(data?.appType || "").trim();
    const creds = await readCredentialsFromCcSwitch(providerId, appType);
    config = saveConfig({ ...config, upstreamBase: creds.upstreamBase, apiKey: creds.apiKey });
    bridge.clearCache();
    const st = await getEffectiveStatus();
    if (st.mode === "daemon" && st.running) await sendDaemonControl("reload", config.host, config.port);
    addLog(`已从 CC Switch 导入渠道「${creds.name}」(${creds.upstreamBase})`);
    return {
      ok: true,
      upstreamBase: creds.upstreamBase,
      apiKeyMask: maskKey2(creds.apiKey),
      hasApiKey: true,
      sourceName: creds.name
    };
  }, "POST");
  app2.api("/api/ccswitch/sync", async (data) => {
    let status = await getEffectiveStatus();
    if (!status.running) {
      if (config.keepRunningInBackground || isInstalled()) {
        await installAndStartDaemon({ host: config.host, port: config.port });
      } else {
        await bridge.start();
      }
      status = await getEffectiveStatus();
    }
    const models = await bridge.fetchModels(void 0, false);
    const targetProviderId = String(data?.targetProviderId ?? config.targetAgyProviderId ?? "").trim();
    const providerName = String(data?.providerName ?? config.targetAgyProviderName ?? "").trim();
    const defaultModel = String(data?.defaultModel ?? config.defaultModel ?? "").trim();
    const res = await syncToCcSwitchAgy({
      targetProviderId: targetProviderId === "__new__" ? "" : targetProviderId,
      providerName,
      listenUrl: status.listenUrl,
      apiKey: config.apiKey,
      models,
      defaultModel,
      modelConfigs: config.modelConfigs || {}
    });
    config = saveConfig({
      ...config,
      defaultModel: res.defaultModel,
      targetAgyProviderId: res.id,
      targetAgyProviderName: res.name
    });
    addLog(`已同步 ${res.modelCount} 个模型到 CC Switch (AGY / ${res.name})，默认模型: ${res.defaultModel}`);
    return res;
  }, "POST");
  app2.api("/api/context-unlock/status", async () => {
    try {
      return { ok: true, ...getContextUnlockStatus() };
    } catch (e) {
      return { ok: false, error: e?.message || String(e), supported: false, unlocked: false };
    }
  }, "GET");
  app2.api("/api/context-unlock/apply", async () => {
    try {
      const res = await applyContextUnlock();
      if (res.ok) {
        addLog(res.alreadyUnlocked ? "上下文解锁补丁已存在（Antigravity 语言服务 + agy CLI），无需重复写入" : "已写入 256K 上下文解锁补丁（Antigravity 语言服务 / agy CLI），请重启 Antigravity 生效");
      } else {
        addLog("上下文解锁失败:", res.error || "未知错误");
      }
      return res;
    } catch (e) {
      addLog("上下文解锁异常:", e?.message || String(e));
      return { ok: false, error: e?.message || String(e) };
    }
  }, "POST");
  app2.api("/api/logs", async () => {
    const daemonLines = readDaemonLogs(100);
    const merged = daemonLines.length > 0 ? [...logs, "--- 独立后台日志 (~/.ai-gateway-bridge/daemon.log) ---", ...daemonLines] : logs;
    return { ok: true, logs: merged };
  }, "GET");
  bootAiGateway();
}
var __agwBooted = false;
async function bootAiGateway() {
  if (__agwBooted) return;
  __agwBooted = true;
  await maybeAutoHydrateKey();
  const existing = await probeRunningBridge(config.host, config.port);
  if (existing && existing.running) {
    addLog(`检测到后台常驻桥接服务已在运行 (PID ${existing.pid} · ${existing.listenUrl})`);
    return;
  }
  if (config.keepRunningInBackground || isInstalled()) {
    try {
      await installAndStartDaemon({ host: config.host, port: config.port });
      addLog("已自动拉起后台独立常驻服务");
      return;
    } catch (e) {
      addLog("后台独立常驻启动失败，回退随插件运行:", e.message);
    }
  }
  if (config.autoStart !== false) {
    try {
      await bridge.start();
    } catch (e) {
      addLog("自动启动桥接服务失败:", e.message);
    }
  }
}

// src/server/app.ts
function createSidecarApp() {
  const app2 = new SidecarApp();
  registerRepoRoutes(app2);
  registerCompareRoutes(app2);
  registerBranchRoutes(app2);
  registerChangesRoutes(app2);
  registerWorktreeRoutes(app2);
  registerMrRoutes(app2);
  registerAiRoutes(app2);
  registerZentaoRoutes(app2);
  registerUpdaterRoutes(app2);
  registerServiceRoutes(app2);
  registerAiGatewayRoutes(app2);
  return app2;
}

// src/server/index.ts
ensureIdeWorktreeDetectionDisabled();
var app = createSidecarApp();
app.page("/", () => new Response2(readFileSync17(join17(__dirname, "index.html"), "utf-8"), {
  contentType: "text/html; charset=utf-8",
  headers: { "Cache-Control": "no-store" }
}));
app.run();
