#!/usr/bin/env node
/**
 * Standalone Background Daemon Entrypoint for AI Gateway Bridge.
 * Keeps running after Antigravity closes when the user enables "后台独立常驻".
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { createBridgeManager, normalizeUpstreamBase } from './bridge.mjs'

const CONFIG_DIR = path.join(os.homedir(), '.ai-gateway-bridge')
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json')
const PID_FILE = path.join(CONFIG_DIR, 'daemon.pid')
const LOG_FILE = path.join(CONFIG_DIR, 'daemon.log')
const MAX_LOG_BYTES = 512 * 1024

const DEFAULT_CONFIG = {
  upstreamBase: '',
  apiKey: '',
  host: '127.0.0.1',
  port: 18910,
}

function appendLog(...args) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true })
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) {
      const content = fs.readFileSync(LOG_FILE, 'utf8')
      fs.writeFileSync(LOG_FILE, content.slice(-Math.floor(MAX_LOG_BYTES / 2)))
    }
    const line = `[${new Date().toISOString()}] ${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}\n`
    fs.appendFileSync(LOG_FILE, line)
  } catch {}
}

let lastConfigMtime = 0
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const stat = fs.statSync(CONFIG_FILE)
      lastConfigMtime = stat.mtimeMs
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        upstreamBase: normalizeUpstreamBase(raw.upstreamBase ?? DEFAULT_CONFIG.upstreamBase),
        port: Math.max(1024, Math.min(65535, Math.trunc(Number(raw.port) || 18910))),
        host: '127.0.0.1',
      }
    }
  } catch (e) {
    appendLog('读取配置失败:', e.message)
  }
  return { ...DEFAULT_CONFIG }
}

const controlToken = crypto.randomBytes(24).toString('hex')
let config = loadConfig()

function getLiveConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const mtime = fs.statSync(CONFIG_FILE).mtimeMs
      if (mtime !== lastConfigMtime) {
        config = loadConfig()
      }
    }
  } catch {}
  return config
}

function writePidFile() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  fs.writeFileSync(PID_FILE, JSON.stringify({
    pid: process.pid,
    port: config.port,
    host: config.host,
    controlToken,
    startedAt: Date.now(),
  }, null, 2), { mode: 0o600 })
}

function removePidFile() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const meta = JSON.parse(fs.readFileSync(PID_FILE, 'utf8'))
      if (meta.pid === process.pid) fs.unlinkSync(PID_FILE)
    }
  } catch {}
}

const bridge = createBridgeManager({
  getConfig: getLiveConfig,
  onLog: appendLog,
  mode: 'daemon',
  controlToken,
  onControl: async action => {
    if (action === 'reload') {
      const prevPort = config.port
      config = loadConfig()
      bridge.clearCache()
      if (config.port !== prevPort) {
        appendLog(`端口变更 ${prevPort} -> ${config.port}，重启监听`)
        setTimeout(async () => {
          try {
            await bridge.restart()
            writePidFile()
          } catch (e) {
            appendLog('重启监听失败:', e.message)
          }
        }, 50)
      } else {
        appendLog('已热重载配置')
      }
      return { ok: true, reloaded: true, port: config.port }
    }
    if (action === 'stop') {
      appendLog('收到停止控制指令，正在退出...')
      setTimeout(async () => {
        await bridge.stop()
        removePidFile()
        process.exit(0)
      }, 60)
      return { ok: true, stopping: true }
    }
    return { ok: true }
  },
})

async function main() {
  try {
    await bridge.start()
    writePidFile()
  } catch (e) {
    appendLog('独立后台启动失败:', e.message)
    removePidFile()
    process.exit(1)
  }
}

async function shutdown() {
  try { await bridge.stop() } catch {}
  removePidFile()
  process.exit(0)
}

process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
main()
