// @ts-nocheck
/**
 * Antigravity 256K 上下文上限解锁（集成到 AI 协议转换插件）
 *
 * 仅做磁盘补丁，不主动重启任何进程：补丁写入并 ad-hoc 重签名后，
 * 需要用户重启 Antigravity 才会加载新的 language_server。
 *
 * 支持范围：macOS arm64 的 /Applications/Antigravity.app/Contents/Resources/bin/language_server
 *  - Gate 3A: utils.GetCheckpointConfig 内 256,000 封顶 clamp 指令 -> NOP x6
 *  - Gate 3B: config.applyCheckpointExperimentOverride（旧版在
 *             config.applyFeatureProviderCheckpointOverrideConfig）里
 *             selectCheckpointExperimentKey 后的条件跳转 -> NOP
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  parseMachO64,
  isMachO64Buffer,
  atomicWriteMachOBinarySync,
} from './macos-binary-utils.js';

export const DEFAULT_TARGET = '/Applications/Antigravity.app/Contents/Resources/bin/language_server';
const STATE_DIR = path.join(os.homedir(), '.ai-gateway-bridge', 'context-unlock');
const BACKUP_DIR = path.join(STATE_DIR, 'backups');
const STATE_FILE = path.join(STATE_DIR, 'state.json');
const LOG_FILE = path.join(STATE_DIR, 'patch.log');

const NOP_ARM64 = Buffer.from('1f2003d5', 'hex');
const CLAMP_256K_ARM64 = Buffer.from('04009dd26400a0f27f00046b04009dd26400a0f26330849a', 'hex');
const PATCH_256K_ARM64 = Buffer.concat([NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64, NOP_ARM64]);

const FUNC_CHECKPOINT = 'utils.GetCheckpointConfig';
const FUNC_SELECT_EXP_KEY = 'config.selectCheckpointExperimentKey';
const FUNC_APPLY_EXP_OVERRIDE = 'config.applyCheckpointExperimentOverride';
const FUNC_APPLY_FP_OVERRIDE = 'config.applyFeatureProviderCheckpointOverrideConfig';

const statusCache = new Map();
let versionCache = null;

function log(msg) {
  const line = `[${new Date().toISOString()}] ${msg}`;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.appendFileSync(LOG_FILE, line + '\n', 'utf8');
  } catch {}
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const chunk = Buffer.allocUnsafe(4 * 1024 * 1024);
    let pos = 0;
    while (true) {
      const n = fs.readSync(fd, chunk, 0, chunk.length, pos);
      if (n <= 0) break;
      hash.update(chunk.subarray(0, n));
      pos += n;
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}

function readState() {
  try { return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8')); } catch { return {}; }
}

function writeState(state) {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const tmp = `${STATE_FILE}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n', 'utf8');
  fs.renameSync(tmp, STATE_FILE);
}

function getAntigravityVersion() {
  if (versionCache) return versionCache;
  try {
    versionCache = execFileSync('/usr/bin/defaults', [
      'read', '/Applications/Antigravity.app/Contents/Info.plist', 'CFBundleShortVersionString',
    ], { encoding: 'utf8', timeout: 5000 }).trim() || null;
  } catch {
    versionCache = null;
  }
  return versionCache;
}

function findPclntab(buf) {
  const magic = Buffer.from([0xf1, 0xff, 0xff, 0xff, 0x00, 0x00]);
  let pos = 0;
  while (pos < buf.length - 64) {
    const idx = buf.indexOf(magic, pos);
    if (idx < 0) break;
    pos = idx + 1;
    const minLC = buf[idx + 6];
    const ptrSize = buf[idx + 7];
    if ((minLC === 1 || minLC === 2 || minLC === 4) && ptrSize === 8) {
      const nfunc = Number(buf.readBigUInt64LE(idx + 8));
      if (nfunc > 1000 && nfunc < 5000000) {
        const fnOff = Number(buf.readBigUInt64LE(idx + 32));
        if (idx + fnOff + 16 <= buf.length) {
          const head = buf.subarray(idx + fnOff, idx + fnOff + 16);
          let valid = true;
          for (const b of head) {
            if (!((b >= 0x20 && b < 0x7f) || b === 0)) { valid = false; break; }
          }
          if (valid) return { base: idx, nfunc };
        }
      }
    }
  }
  throw new Error('未检测到 Go .gopclntab 符号表');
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
    const fullName = buf.subarray(s, end).toString('ascii');
    const shortName = fullName.split('/').pop();
    if (targetSet.has(shortName) && !funcs[shortName]) {
      funcs[shortName] = { entryoff, size: Math.max(0, nextEntry - entryoff), fullName };
      if (Object.keys(funcs).length >= targetSet.size) break;
    }
  }
  return funcs;
}

function decodeArm64BlTarget(instr, pcVA) {
  if (((instr & 0xfc000000) >>> 0) !== 0x94000000) return null;
  let imm26 = instr & 0x03ffffff;
  if (imm26 & 0x02000000) imm26 -= 0x04000000;
  return pcVA + BigInt(imm26 * 4);
}

function findGate3A(buf, text, symCheckpoint) {
  const fnOff = text.offset + symCheckpoint.entryoff;
  const body = buf.subarray(fnOff, Math.min(buf.length, fnOff + (symCheckpoint.size || 0x600)));
  const hits = [];
  for (let i = 0; i <= body.length - 24; i += 4) {
    const slice = body.subarray(i, i + 24);
    if (slice.equals(CLAMP_256K_ARM64)) hits.push({ state: 'orig', offset: fnOff + i });
    else if (slice.equals(PATCH_256K_ARM64)) hits.push({ state: 'patched', offset: fnOff + i });
  }
  if (hits.length !== 1) {
    return { ok: false, reason: hits.length === 0 ? '未定位到 256K clamp 指令序列' : '定位到多个 clamp 候选，拒绝猜测' };
  }
  return { ok: true, ...hits[0] };
}

function isArm64CondBranch(instr) {
  const op = ((instr & 0x7e000000) >>> 0);
  return op === 0x36000000 || op === 0x34000000;
}

function findGate3BSite(buf, text, symFn, symSelect) {
  const fnOff = text.offset + symFn.entryoff;
  const size = symFn.size || 0x200;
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
        hits.push({ state: 'orig', offset: fnOff + j, instr: w, fnName: symFn.fullName });
        break;
      }
      if (w === 0xd503201f) {
        hits.push({ state: 'patched', offset: fnOff + j, instr: w, fnName: symFn.fullName });
        break;
      }
    }
  }
  if (hits.length !== 1) {
    return { ok: false, reason: hits.length === 0 ? '未定位到 Gate 3B 跳转站点' : '定位到多个 Gate 3B 候选，拒绝猜测' };
  }
  return { ok: true, ...hits[0] };
}

function listRunningProcesses(targetPath) {
  try {
    const out = execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', timeout: 5000 });
    const res = [];
    for (const line of out.split('\n')) {
      const m = line.trim().match(/^(\d+)\s+(.*)$/);
      if (!m) continue;
      const cmd = m[2].trim();
      if (cmd === targetPath || cmd.startsWith(targetPath + ' ')) res.push({ pid: Number(m[1]), command: cmd });
    }
    return res;
  } catch {
    return [];
  }
}

function getProcessStartMs(pid) {
  try {
    const out = execFileSync('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 5000 }).trim();
    if (!out) return null;
    const t = Date.parse(out.replace(/\s+/g, ' '));
    return Number.isFinite(t) ? t : null;
  } catch {
    return null;
  }
}

function inspectBinary(buf) {
  if (!isMachO64Buffer(buf)) return { ok: false, reason: '目标不是 Mach-O 64 位二进制' };
  const info = parseMachO64(buf);
  if (!info) return { ok: false, reason: 'Mach-O 结构解析失败' };
  if (info.arch !== 'arm64') return { ok: false, reason: `仅支持 arm64，当前为 ${info.arch}` };
  const text = info.sections.find((s) => s.segname === '__TEXT' && s.sectname === '__text');
  if (!text) return { ok: false, reason: '未找到 __TEXT,__text 节' };

  const funcs = buildFunctions(buf, [FUNC_CHECKPOINT, FUNC_SELECT_EXP_KEY, FUNC_APPLY_EXP_OVERRIDE, FUNC_APPLY_FP_OVERRIDE]);
  if (!funcs[FUNC_CHECKPOINT]) return { ok: false, reason: `缺少符号 ${FUNC_CHECKPOINT}` };
  if (!funcs[FUNC_SELECT_EXP_KEY]) return { ok: false, reason: `缺少符号 ${FUNC_SELECT_EXP_KEY}` };

  const gate3a = findGate3A(buf, text, funcs[FUNC_CHECKPOINT]);
  if (!gate3a.ok) return { ok: false, reason: gate3a.reason };

  const candidateFns = [FUNC_APPLY_EXP_OVERRIDE, FUNC_APPLY_FP_OVERRIDE].map((n) => funcs[n]).filter(Boolean);
  if (candidateFns.length === 0) return { ok: false, reason: '缺少 checkpoint override 函数符号' };
  const matches = [];
  for (const fn of candidateFns) {
    const r = findGate3BSite(buf, text, fn, funcs[FUNC_SELECT_EXP_KEY]);
    if (r.ok) matches.push(r);
    else if (r.reason && !/^未定位到/.test(r.reason)) return { ok: false, reason: r.reason };
  }
  if (matches.length !== 1) {
    return { ok: false, reason: matches.length === 0 ? '未定位到 Gate 3B 跳转站点（可能 Antigravity 版本结构已变化）' : '同时匹配到多个 Gate 3B 站点，拒绝写入' };
  }
  return { ok: true, gate3a, gate3b: matches[0] };
}

/**
 * 获取解锁状态（只读）。结果按文件 mtime/size 缓存，避免频繁读 230MB 二进制。
 */
function resolveAgyCliPath() {
  if (process.platform !== 'darwin') return null;
  const home = os.homedir();
  const candidates = [
    path.join(home, '.gemini', 'bin', 'agy'),
    '/usr/local/bin/agy',
    '/opt/homebrew/bin/agy',
  ];
  for (const p of candidates) {
    try { if (fs.existsSync(p)) return p; } catch {}
  }
  return null;
}

export function getUnlockTargets(opts = {}) {
  if (opts.targetPath) return [{ key: 'target', name: '目标二进制', targetPath: opts.targetPath }];
  const list = [{ key: 'desktop', name: 'Antigravity 语言服务', targetPath: DEFAULT_TARGET }];
  const cli = resolveAgyCliPath();
  if (cli) list.push({ key: 'agy-cli', name: 'agy CLI', targetPath: cli });
  return list;
}

function inspectSingleTarget(targetPath) {
  const platformSupported = process.platform === 'darwin' && process.arch === 'arm64';
  if (!platformSupported) {
    return {
      supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false,
      targetPath, reason: '仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁',
    };
  }
  if (!fs.existsSync(targetPath)) {
    return {
      supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false,
      targetPath, reason: `未找到目标文件: ${targetPath}`,
    };
  }
  let stat;
  try { stat = fs.statSync(targetPath); } catch (e) {
    return { supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false, targetPath, reason: e.message };
  }
  const cached = statusCache.get(targetPath);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) {
    return { ...cached.result, ...computeRuntimeFlags(cached.result, targetPath, stat.mtimeMs) };
  }
  let buf;
  try { buf = fs.readFileSync(targetPath); } catch (e) {
    return { supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false, targetPath, reason: e.message };
  }
  const inspected = inspectBinary(buf);
  const version = getAntigravityVersion();
  if (!inspected.ok) {
    const result = {
      supported: false, unlocked: false, partial: false, needsRestart: false, runningUnlocked: false,
      targetPath, version, reason: inspected.reason,
    };
    statusCache.set(targetPath, { mtimeMs: stat.mtimeMs, size: stat.size, result });
    return result;
  }
  const unlocked = inspected.gate3a.state === 'patched' && inspected.gate3b.state === 'patched';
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
    reason: partial ? '检测到半补丁状态，请先恢复原版二进制再重新解锁' : null,
    gate3a: { state: inspected.gate3a.state, offset: inspected.gate3a.offset },
    gate3b: { state: inspected.gate3b.state, offset: inspected.gate3b.offset, fnName: inspected.gate3b.fnName },
  };
  statusCache.set(targetPath, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return { ...result, ...computeRuntimeFlags(result, targetPath, stat.mtimeMs) };
}

export function getContextUnlockStatus(opts = {}) {
  const platformSupported = process.platform === 'darwin' && process.arch === 'arm64';
  const defs = getUnlockTargets(opts);
  const targets = defs.map((t) => {
    const info = inspectSingleTarget(t.targetPath);
    return {
      key: t.key, name: t.name, targetPath: t.targetPath,
      supported: info.supported, unlocked: Boolean(info.unlocked), partial: Boolean(info.partial),
      needsRestart: Boolean(info.needsRestart), runningUnlocked: Boolean(info.runningUnlocked),
      version: info.version || null, sha256: info.sha256 || null, reason: info.reason || null,
      gate3a: info.gate3a || null, gate3b: info.gate3b || null,
    };
  });
  const primary = targets[0] || { targetPath: DEFAULT_TARGET, version: null, sha256: null };
  const allSupported = platformSupported && targets.length > 0 && targets.every((t) => t.supported);
  let supported = allSupported;
  let reason = null;
  if (!platformSupported) {
    supported = false;
    reason = '仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁';
  } else if (!allSupported) {
    reason = targets.find((t) => !t.supported && t.reason)?.reason || '无法识别目标二进制';
    // 桌面端本身不可用时整体不支持；仅附加 agy CLI 不可用时仍允许桌面端解锁，但给出提示原因
    const primaryOk = primary && primary.supported;
    supported = Boolean(primaryOk);
  }
  const unlocked = targets.length > 0 && targets.every((t) => t.unlocked);
  const partial = targets.some((t) => t.partial);
  const needsRestart = targets.some((t) => t.needsRestart);
  const runningUnlocked = targets.some((t) => t.runningUnlocked);
  if (partial) reason = '检测到半补丁状态，请先恢复原版二进制后再重新解锁';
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
    targets,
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
    if (st === null || st < fileMtimeMs - 1000) needsRestart = true;
    else runningUnlocked = true;
  }
  return { needsRestart, runningUnlocked };
}

/**
 * 对 language_server 写入解锁补丁 + ad-hoc 重签名。
 * 不重启语言服务；当前运行中的旧进程需用户重启 Antigravity 后才被替换。
 */
function applySingleTarget(targetPath, targetName) {
  const buf = fs.readFileSync(targetPath);
  const inspected = inspectBinary(buf);
  if (!inspected.ok) {
    return { ok: false, targetPath, error: inspected.reason || '无法识别目标二进制' };
  }
  const gate3a = inspected.gate3a;
  const gate3b = inspected.gate3b;
  if (gate3a.state === 'patched' && gate3b.state === 'patched') {
    return { ok: true, alreadyUnlocked: true, targetPath, name: targetName };
  }
  if (gate3a.state !== 'orig' || gate3b.state !== 'orig') {
    return { ok: false, targetPath, error: '检测到半补丁状态，请先还原原版二进制再重新解锁' };
  }
  const currentSha = sha256File(targetPath);
  const base = path.basename(targetPath);
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  const backupPath = path.join(BACKUP_DIR, `${base}_${currentSha.slice(0, 12)}.orig`);
  if (!fs.existsSync(backupPath)) {
    fs.copyFileSync(targetPath, backupPath);
    const backupSha = sha256File(backupPath);
    if (backupSha !== currentSha) {
      try { fs.unlinkSync(backupPath); } catch {}
      return { ok: false, targetPath, error: '原版备份哈希校验不一致，已中止' };
    }
  }
  const version = getAntigravityVersion();
  fs.writeFileSync(path.join(BACKUP_DIR, `${base}_${currentSha.slice(0, 12)}.json`), JSON.stringify({
    targetPath,
    version,
    origSha256: currentSha,
    backupPath,
    createdAt: new Date().toISOString(),
    mode: 'dynamic',
  }, null, 2) + '\n', 'utf8');

  for (let i = 0; i < 6; i++) NOP_ARM64.copy(buf, gate3a.offset + i * 4);
  NOP_ARM64.copy(buf, gate3b.offset);

  let writeRes;
  try {
    writeRes = atomicWriteMachOBinarySync(targetPath, buf, {
      entitlementsSourcePath: targetPath,
      codesignBin: '/usr/bin/codesign',
    });
  } catch (e) {
    return { ok: false, targetPath, error: `写入或重签名失败: ${e && e.message ? e.message : e}` };
  }

  const verifyBuf = fs.readFileSync(targetPath);
  const verify3a = verifyBuf.subarray(gate3a.offset, gate3a.offset + 24).equals(PATCH_256K_ARM64);
  const verify3b = verifyBuf.readUInt32LE(gate3b.offset) === 0xd503201f;
  if (!verify3a || !verify3b) {
    return { ok: false, targetPath, error: '补丁写入后校验不通过' };
  }
  const afterSha = sha256File(targetPath);
  const newState = {
    targetPath,
    version,
    origSha256: currentSha,
    patchedSha256: afterSha,
    backupPath,
    patchedAt: new Date().toISOString(),
    mode: 'dynamic',
    status: 'patched',
    signatureMode: writeRes.signatureMode,
    entitlementsPreserved: writeRes.entitlementsPreserved,
    gate3a: { offset: gate3a.offset, state: 'patched' },
    gate3b: { offset: gate3b.offset, state: 'patched', fnName: gate3b.fnName },
  };
  const prevState = readState();
  const nextState = { targets: { ...(prevState.targets || {}) } };
  nextState.targets[targetPath] = newState;
  writeState(nextState);
  statusCache.delete(targetPath);
  log(`解锁补丁已写入(${base}): version=${version || '?'} origSha=${currentSha.slice(0, 12)} newSha=${afterSha.slice(0, 12)} sig=${writeRes.signatureMode || '?'} ent=${writeRes.entitlementsPreserved ? 'yes' : 'no'}`);
  return { ok: true, alreadyUnlocked: false, targetPath, name: targetName };
}

/**
 * 对 Antigravity 语言服务与已安装的 agy CLI 写入解锁补丁 + ad-hoc 重签名。
 * 不重启任何进程；桌面端当前运行中的旧语言服务需用户重启 Antigravity 后才被替换，
 * agy CLI 新启动的命令行进程会直接加载补丁后的二进制。
 */
export async function applyContextUnlock(opts = {}) {
  const platformSupported = process.platform === 'darwin' && process.arch === 'arm64';
  if (!platformSupported) {
    return { ok: false, error: '仅支持 macOS arm64 的 Antigravity 语言服务 / agy CLI 解锁' };
  }
  const defs = getUnlockTargets(opts);
  const results = [];
  const errors = [];
  let anyPatched = false;
  for (const t of defs) {
    if (t.key === 'desktop' && !fs.existsSync(t.targetPath)) {
      results.push({ ok: false, targetPath: t.targetPath, name: t.name, error: `未找到目标文件: ${t.targetPath}` });
      errors.push(`${t.name}: 未找到目标文件`);
      continue;
    }
    if (t.key === 'agy-cli' && !fs.existsSync(t.targetPath)) {
      results.push({ ok: true, skipped: true, targetPath: t.targetPath, name: t.name });
      continue;
    }
    try {
      const r = applySingleTarget(t.targetPath, t.name);
      results.push(r);
      if (!r.ok) errors.push(`${t.name}: ${r.error || '未知错误'}`);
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
    error: allOk ? undefined : errors.join('；'),
    results,
    status: getContextUnlockStatus(statusOpts),
  };
}
