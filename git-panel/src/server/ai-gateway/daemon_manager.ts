// @ts-nocheck
/**
 * Cross-platform Standalone Background Daemon Manager (macOS / Windows / Linux).
 * - macOS: ~/Library/LaunchAgents/com.agb.ai-gateway-bridge.plist (launchctl)
 * - Windows: %APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup\ai-gateway-bridge.vbs (zero black CMD window)
 * - Linux: ~/.config/systemd/user/ai-gateway-bridge.service (or detached process fallback)
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'

const execFileAsync = promisify(execFile)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DAEMON_SCRIPT = path.join(__dirname, 'agw-daemon.mjs')
const CONFIG_DIR = path.join(os.homedir(), '.ai-gateway-bridge')
const PID_FILE = path.join(CONFIG_DIR, 'daemon.pid')
const LOG_FILE = path.join(CONFIG_DIR, 'daemon.log')

const MAC_LABEL = 'com.agb.ai-gateway-bridge'

function getMacPlistPath() {
  return path.join(os.homedir(), 'Library', 'LaunchAgents', `${MAC_LABEL}.plist`)
}

function getWinStartupVbsPath() {
  const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
  return path.join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup', 'ai-gateway-bridge.vbs')
}

function getLinuxUnitPath() {
  return path.join(os.homedir(), '.config', 'systemd', 'user', 'ai-gateway-bridge.service')
}

async function resolveNodeRuntime() {
  // Prefer a real system node if available; otherwise fall back to Antigravity's Electron binary with ELECTRON_RUN_AS_NODE=1
  if (process.platform === 'win32') {
    try {
      const { stdout } = await execFileAsync('where', ['node'], { windowsHide: true, timeout: 4000 })
      const first = stdout.split(/\r?\n/).map(s => s.trim()).find(s => s && fs.existsSync(s))
      if (first) return { bin: first, env: {} }
    } catch {}
    return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
  }

  const candidates = [
    '/opt/homebrew/bin/node',
    '/usr/local/bin/node',
    '/usr/bin/node',
  ]
  for (const c of candidates) {
    if (fs.existsSync(c)) return { bin: c, env: {} }
  }
  try {
    const { stdout } = await execFileAsync('/bin/sh', ['-lc', 'command -v node'], { timeout: 4000 })
    const found = stdout.trim()
    if (found && fs.existsSync(found)) return { bin: found, env: {} }
  } catch {}
  return { bin: process.execPath, env: { ELECTRON_RUN_AS_NODE: '1' } }
}

function xmlEscape(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function vbsEscape(s) {
  return String(s).replace(/"/g, '""')
}

export function readPidMeta() {
  try {
    if (!fs.existsSync(PID_FILE)) return null
    return JSON.parse(fs.readFileSync(PID_FILE, 'utf8'))
  } catch {
    return null
  }
}

export function isInstalled() {
  if (process.platform === 'darwin') return fs.existsSync(getMacPlistPath())
  if (process.platform === 'win32') return fs.existsSync(getWinStartupVbsPath())
  return fs.existsSync(getLinuxUnitPath())
}

export function getPlatformHint() {
  if (process.platform === 'darwin') return 'macOS LaunchAgent（开机自启，关闭 Antigravity 后继续运行）'
  if (process.platform === 'win32') return 'Windows 用户启动项（静默后台运行、无黑框，关闭 Antigravity 后继续运行）'
  return 'Linux 用户后台服务（关闭 Antigravity 后继续运行）'
}

export async function probeRunningBridge(host = '127.0.0.1', port = 18910) {
  try {
    const resp = await fetch(`http://${host}:${port}/health`, { signal: AbortSignal.timeout(1200) })
    if (!resp.ok) return null
    const data = await resp.json()
    if (data && data.service === 'ai-gateway-bridge') return data
  } catch {}
  return null
}

async function waitForDaemonHealth(host, port, timeoutMs = 6000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const health = await probeRunningBridge(host, port)
    if (health && health.mode === 'daemon' && health.running) return health
    await new Promise(r => setTimeout(r, 200))
  }
  return null
}

export async function sendDaemonControl(action, host = '127.0.0.1', port = 18910) {
  const meta = readPidMeta()
  if (!meta?.controlToken) return false
  const targetPort = meta.port || port
  const targetHost = meta.host || host
  try {
    const resp = await fetch(`http://${targetHost}:${targetPort}/__control/${action}`, {
      method: 'POST',
      headers: { 'x-agb-control-token': meta.controlToken },
      signal: AbortSignal.timeout(3000),
    })
    return resp.ok
  } catch {
    return false
  }
}

export async function installAndStartDaemon({ host = '127.0.0.1', port = 18910 }) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const runtime = await resolveNodeRuntime()

  if (process.platform === 'darwin') {
    const plistPath = getMacPlistPath()
    fs.mkdirSync(path.dirname(plistPath), { recursive: true })
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501
    try { await execFileAsync('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`], { timeout: 5000 }) } catch {}

    const envEntries = Object.entries(runtime.env)
      .map(([k, v]) => `    <key>${xmlEscape(k)}</key>\n    <string>${xmlEscape(v)}</string>`)
      .join('\n')
    const envBlock = envEntries
      ? `  <key>EnvironmentVariables</key>\n  <dict>\n${envEntries}\n  </dict>\n`
      : ''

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
  <string>${xmlEscape(LOG_FILE)}</string>
  <key>StandardErrorPath</key>
  <string>${xmlEscape(LOG_FILE)}</string>
</dict>
</plist>
`
    fs.writeFileSync(plistPath, plist, 'utf8')
    await execFileAsync('launchctl', ['bootstrap', `gui/${uid}`, plistPath], { timeout: 8000 })
  } else if (process.platform === 'win32') {
    const vbsPath = getWinStartupVbsPath()
    fs.mkdirSync(path.dirname(vbsPath), { recursive: true })
    const setEnvLines = Object.entries(runtime.env)
      .map(([k, v]) => `sh.Environment("Process")("${vbsEscape(k)}") = "${vbsEscape(v)}"`)
      .join('\r\n')
    const cmd = `"""${vbsEscape(runtime.bin)}"" ""${vbsEscape(DAEMON_SCRIPT)}"""`
    const vbs = [
      'Set sh = CreateObject("WScript.Shell")',
      setEnvLines,
      `sh.Run ${cmd}, 0, False`,
      '',
    ].filter(Boolean).join('\r\n')
    // Windows wscript.exe 按系统 ANSI(GBK) 读 UTF-8 文件，中文用户名路径会乱码；写 UTF-16LE + BOM 可完美支持任意 Unicode 路径
    fs.writeFileSync(vbsPath, Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(vbs, 'utf16le')]))

    // Spawn immediately in detached hidden background mode
    const child = spawn(runtime.bin, [DAEMON_SCRIPT], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ...runtime.env },
    })
    child.unref()
  } else {
    // Linux: try systemd --user, fallback to detached spawn
    const unitPath = getLinuxUnitPath()
    fs.mkdirSync(path.dirname(unitPath), { recursive: true })
    const envLines = Object.entries(runtime.env).map(([k, v]) => `Environment=${k}=${v}`).join('\n')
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
`
    fs.writeFileSync(unitPath, unit, 'utf8')
    let systemdOk = false
    try {
      await execFileAsync('systemctl', ['--user', 'daemon-reload'], { timeout: 5000 })
      await execFileAsync('systemctl', ['--user', 'enable', '--now', 'ai-gateway-bridge.service'], { timeout: 5000 })
      systemdOk = true
    } catch {}
    if (!systemdOk) {
      const child = spawn(runtime.bin, [DAEMON_SCRIPT], {
        detached: true,
        stdio: 'ignore',
        env: { ...process.env, ...runtime.env },
      })
      child.unref()
    }
  }

  const health = await waitForDaemonHealth(host, port, 6500)
  if (!health) {
    throw new Error('独立后台进程未能在预期时间内就绪，请点击「日志」查看详情')
  }
  return health
}

export async function stopAndUninstallDaemon({ host = '127.0.0.1', port = 18910 }) {
  const meta = readPidMeta()

  if (process.platform === 'darwin') {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 501
    try { await execFileAsync('launchctl', ['bootout', `gui/${uid}/${MAC_LABEL}`], { timeout: 6000 }) } catch {}
    const plistPath = getMacPlistPath()
    try { if (fs.existsSync(plistPath)) fs.unlinkSync(plistPath) } catch {}
  } else if (process.platform === 'win32') {
    const vbsPath = getWinStartupVbsPath()
    try { if (fs.existsSync(vbsPath)) fs.unlinkSync(vbsPath) } catch {}
  } else {
    try { await execFileAsync('systemctl', ['--user', 'disable', '--now', 'ai-gateway-bridge.service'], { timeout: 5000 }) } catch {}
    const unitPath = getLinuxUnitPath()
    try { if (fs.existsSync(unitPath)) fs.unlinkSync(unitPath) } catch {}
  }

  await sendDaemonControl('stop', host, port)
  if (meta?.pid) {
    try { process.kill(meta.pid, 'SIGTERM') } catch {}
  }

  // Wait briefly until port is released
  const end = Date.now() + 3500
  while (Date.now() < end) {
    const h = await probeRunningBridge(host, port)
    if (!h) break
    await new Promise(r => setTimeout(r, 150))
  }
  try { if (fs.existsSync(PID_FILE)) fs.unlinkSync(PID_FILE) } catch {}
}

export async function restartDaemon({ host = '127.0.0.1', port = 18910 }) {
  if (process.platform === 'darwin') {
    // Re-bootstrap cleanly so port/config/script updates take effect
    return await installAndStartDaemon({ host, port })
  }
  const meta = readPidMeta()
  const stopPort = meta?.port || port
  await sendDaemonControl('stop', host, stopPort)
  if (meta?.pid) {
    try { process.kill(meta.pid, 'SIGTERM') } catch {}
  }
  const end = Date.now() + 3500
  while (Date.now() < end) {
    const h = await probeRunningBridge(host, stopPort)
    if (!h) break
    await new Promise(r => setTimeout(r, 150))
  }
  return await installAndStartDaemon({ host, port })
}

export function readDaemonLogs(maxLines = 120) {
  try {
    if (!fs.existsSync(LOG_FILE)) return []
    const lines = fs.readFileSync(LOG_FILE, 'utf8').split(/\r?\n/).filter(Boolean)
    return lines.slice(-maxLines)
  } catch {
    return []
  }
}
