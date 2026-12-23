#!/usr/bin/env node
/**
 * Antigravity 插件零依赖一键远程安装 / 更新脚本（支持 macOS / Windows / Linux）
 *
 * macOS / Linux:
 *   curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node
 *
 * Windows (PowerShell):
 *   irm https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node
 *
 * 传参示例（仅装指定插件 / 卸载 / 跳过）:
 *   curl -fsSL https://raw.githubusercontent.com/RunAiWan/antigravity-plugins/main/update.js | node - --only=git-branches,ai-gateway-bridge
 */

(async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const zlib = await import('node:zlib');
  const { execFileSync } = await import('node:child_process');

  const REPO = 'RunAiWan/antigravity-plugins';
  const BRANCH = 'main';
  const ZIP_URLS = [
    `https://codeload.github.com/${REPO}/zip/refs/heads/${BRANCH}`,
    `https://ghfast.top/https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip`,
  ];

  const major = Number.parseInt(process.versions.node.split('.')[0], 10);
  if (Number.isFinite(major) && major < 18) {
    console.error(`[错误] 需要 Node.js >= 18，当前版本：${process.version}`);
    process.exit(1);
  }

  const passArgs = process.argv.slice(2);
  if (passArgs.includes('--symlink')) {
    console.error('[错误] 远程临时解压模式不支持 --symlink（安装后临时目录会被清理）。');
    console.error(`       请先 git clone https://github.com/${REPO}.git 后本地执行 node install.mjs --symlink`);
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
    if (eocd < 0) throw new Error('下载的压缩包格式无效（未找到 ZIP EOCD）');

    const cdCount = buf.readUInt16LE(eocd + 10);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    if (cdCount === 0xffff || cdOffset === 0xffffffff) {
      throw new Error('暂不支持 ZIP64 格式压缩包');
    }

    const entries = [];
    let pos = cdOffset;
    for (let i = 0; i < cdCount; i++) {
      if (buf.readUInt32LE(pos) !== 0x02014b50) {
        throw new Error(`ZIP Central Directory 损坏 (index=${i})`);
      }
      const method = buf.readUInt16LE(pos + 10);
      const compSize = buf.readUInt32LE(pos + 20);
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const externalAttr = buf.readUInt32LE(pos + 38);
      const localOffset = buf.readUInt32LE(pos + 42);
      const rawName = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8').replace(/\\/g, '/');
      pos += 46 + nameLen + extraLen + commentLen;

      if (!rawName || rawName.endsWith('/')) continue;
      if (compSize === 0xffffffff || localOffset === 0xffffffff) {
        throw new Error(`暂不支持 ZIP64 条目：${rawName}`);
      }
      entries.push({ rawName, method, compSize, externalAttr, localOffset });
    }

    // 剥离 GitHub 源码 zip 自带的单一顶层目录（如 antigravity-plugins-main/）
    const firstParts = new Set(entries.map((e) => e.rawName.split('/')[0]).filter(Boolean));
    const stripPrefix = firstParts.size === 1 && entries.every((e) => e.rawName.includes('/'))
      ? `${[...firstParts][0]}/`
      : '';

    for (const entry of entries) {
      const relName = stripPrefix ? entry.rawName.slice(stripPrefix.length) : entry.rawName;
      if (!relName || relName.endsWith('/')) continue;

      // 防 Zip Slip 路径穿越
      const safePath = path.resolve(resolvedDest, relName);
      if (!safePath.startsWith(resolvedDest + path.sep)) {
        throw new Error(`非法压缩包路径：${entry.rawName}`);
      }

      if (buf.readUInt32LE(entry.localOffset) !== 0x04034b50) {
        throw new Error(`ZIP Local File Header 损坏：${entry.rawName}`);
      }
      const lNameLen = buf.readUInt16LE(entry.localOffset + 26);
      const lExtraLen = buf.readUInt16LE(entry.localOffset + 28);
      const dataStart = entry.localOffset + 30 + lNameLen + lExtraLen;
      const raw = buf.subarray(dataStart, dataStart + entry.compSize);

      let out;
      if (entry.method === 0) out = raw;
      else if (entry.method === 8) out = zlib.inflateRawSync(raw);
      else throw new Error(`不支持的压缩方式 method=${entry.method} (${entry.rawName})`);

      fs.mkdirSync(path.dirname(safePath), { recursive: true });
      fs.writeFileSync(safePath, out);

      if (process.platform !== 'win32') {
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
        console.log(`正在下载 ${url} ...`);
        const resp = await fetch(url, {
          headers: { 'User-Agent': 'antigravity-plugins-updater' },
          signal: AbortSignal.timeout(30000),
          redirect: 'follow',
        });
        if (!resp.ok) throw new Error(`HTTP ${resp.status} ${resp.statusText}`);
        const arrayBuf = await resp.arrayBuffer();
        return Buffer.from(arrayBuf);
      } catch (err) {
        lastErr = err;
        console.warn(`  下载失败：${err.message || err}`);
      }
    }
    throw lastErr || new Error('全部下载源均不可用');
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agp-update-'));
  try {
    console.log(`\n正在获取 ${REPO} (${BRANCH}) 最新代码...`);
    const zipBuf = await downloadZip();
    extractZipBuffer(zipBuf, tmpDir);

    const installScript = path.join(tmpDir, 'install.mjs');
    if (!fs.existsSync(installScript)) {
      throw new Error('解压后的仓库中未找到 install.mjs');
    }

    // 管道模式下 stdin 被脚本文本占用，install.mjs 会自动默认安装全部插件；
    // 若用户传了 --only / --skip / --uninstall 等参数则原样透传。
    execFileSync(process.execPath, [installScript, ...passArgs], {
      cwd: tmpDir,
      stdio: 'inherit',
    });
  } catch (err) {
    console.error(`\n[错误] 安装/更新失败：${err.message || err}`);
    process.exitCode = 1;
  } finally {
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})();
