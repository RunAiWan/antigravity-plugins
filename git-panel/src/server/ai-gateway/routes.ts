// @ts-nocheck
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Response } from 'sidecar_sdk'
import { __dirname } from '../platform/runtime.js'
import { createBridgeManager, normalizeUpstreamBase } from './bridge.js'
import { ALLOWED_EFFORTS, defaultModelOption, inspectCcSwitch, normalizeEffortVariants, readCredentialsFromCcSwitch, syncToCcSwitchAgy } from './ccswitch.js'
import { getContextUnlockStatus, applyContextUnlock } from './context_unlock.js'
import {
  getPlatformHint,
  installAndStartDaemon,
  isInstalled as isDaemonInstalled,
  probeRunningBridge,
  readDaemonLogs,
  restartDaemon,
  sendDaemonControl,
  stopAndUninstallDaemon,
} from './daemon_manager.js'

const CONFIG_DIR = path.join(os.homedir(), '.ai-gateway-bridge')
const CONFIG_FILE = path.join(CONFIG_DIR, 'config.json')

const DEFAULT_CONFIG = {
  upstreamBase: '',
  apiKey: '',
  host: '127.0.0.1',
  port: 18910,
  autoStart: true,
  keepRunningInBackground: false,
  defaultModel: '',
  targetAgyProviderId: '',
  targetAgyProviderName: '',
  modelConfigs: {},
}

const logs = []
function addLog(...args) {
  const line = `[${new Date().toLocaleTimeString('zh-CN', { hour12: false })}] ${args.map(a => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')}`
  logs.push(line)
  if (logs.length > 200) logs.splice(0, logs.length - 200)
}

function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, 'utf8'))
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        upstreamBase: normalizeUpstreamBase(raw.upstreamBase ?? DEFAULT_CONFIG.upstreamBase),
        port: Number(raw.port) || DEFAULT_CONFIG.port,
      }
    }
  } catch (e) {
    addLog('读取配置失败，使用默认值:', e.message)
  }
  return { ...DEFAULT_CONFIG }
}

function saveConfig(next) {
  fs.mkdirSync(CONFIG_DIR, { recursive: true })
  const clean = {
    ...DEFAULT_CONFIG,
    ...next,
    upstreamBase: normalizeUpstreamBase(next.upstreamBase),
    port: Math.max(1024, Math.min(65535, Math.trunc(Number(next.port) || 18910))),
    host: '127.0.0.1',
  }
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(clean, null, 2), { mode: 0o600 })
  return clean
}

function maskKey(k) {
  if (!k || k.length <= 10) return k ? '****' : ''
  return `${k.slice(0, 6)}...${k.slice(-4)}`
}

let config = loadConfig()
const bridge = createBridgeManager({ getConfig: () => config, onLog: addLog, mode: 'sidecar' })

async function getEffectiveStatus() {
  const local = bridge.getStatus()
  const daemonInstalled = isDaemonInstalled()
  const daemonPlatformHint = getPlatformHint()
  if (local.running) {
    return { ...local, daemonInstalled, daemonPlatformHint }
  }
  const external = await probeRunningBridge(config.host, config.port)
  if (external && external.running) {
    return { ...external, daemonInstalled, daemonPlatformHint }
  }
  return {
    ...local,
    host: config.host,
    port: config.port,
    listenUrl: `http://${config.host}:${config.port}/v1`,
    daemonInstalled,
    daemonPlatformHint,
  }
}

async function maybeAutoHydrateKey() {
  if (config.apiKey) return
  try {
    const cc = await inspectCcSwitch(`http://${config.host}:${config.port}/v1`, config.upstreamBase)
    const match = cc.importCandidates.find(c => c.matchesCurrentUpstream) || cc.importCandidates[0]
    if (match) {
      const creds = await readCredentialsFromCcSwitch(match.id, match.appType)
      config = saveConfig({ ...config, upstreamBase: creds.upstreamBase, apiKey: creds.apiKey })
      addLog(`已从 CC Switch (${match.appType}/${match.name}) 自动读取网关配置`)
    }
  } catch {}
}

export function registerAiGatewayRoutes(app: any): void {
  app.page('/agw', () => new Response(fs.readFileSync(path.join(__dirname, 'agw.html'), 'utf8'), {
  contentType: 'text/html; charset=utf-8',
  headers: { 'Cache-Control': 'no-store' },
}))

app.api('/api/overview', async () => {
  const status = await getEffectiveStatus()
  const cc = await inspectCcSwitch(status.listenUrl, config.upstreamBase).catch(() => ({
    installed: false, agyProviders: [], importCandidates: [], activeAgy: null,
  }))
  return {
    ok: true,
    status,
    config: {
      upstreamBase: config.upstreamBase,
      hasApiKey: Boolean(config.apiKey),
      apiKeyMask: maskKey(config.apiKey),
      host: config.host,
      port: config.port,
      autoStart: config.autoStart !== false,
      keepRunningInBackground: Boolean(config.keepRunningInBackground || status.mode === 'daemon' || status.daemonInstalled),
      defaultModel: config.defaultModel,
      targetAgyProviderId: config.targetAgyProviderId,
      targetAgyProviderName: config.targetAgyProviderName,
      modelConfigs: config.modelConfigs || {},
      allowedEfforts: ALLOWED_EFFORTS,
    },
    ccSwitch: cc,
  }
}, 'GET')

app.api('/api/config', async data => {
  const prevPort = config.port
  const prevUpstream = config.upstreamBase
  const patch = {}
  if (data?.upstreamBase !== undefined) patch.upstreamBase = normalizeUpstreamBase(data.upstreamBase)
  if (data?.apiKey !== undefined && String(data.apiKey).trim() !== '') patch.apiKey = String(data.apiKey).trim()
  if (data?.clearApiKey === true) patch.apiKey = ''
  if (data?.port !== undefined) patch.port = Math.max(1024, Math.min(65535, Math.trunc(Number(data.port) || 18910)))
  if (data?.autoStart !== undefined) patch.autoStart = Boolean(data.autoStart)
  if (data?.defaultModel !== undefined) patch.defaultModel = String(data.defaultModel || '')
  if (data?.targetAgyProviderId !== undefined) patch.targetAgyProviderId = String(data.targetAgyProviderId || '')
  if (data?.targetAgyProviderName !== undefined) patch.targetAgyProviderName = String(data.targetAgyProviderName || '')

  config = saveConfig({ ...config, ...patch })
  if (config.upstreamBase !== prevUpstream) bridge.clearCache()

  const curStatus = await getEffectiveStatus()
  if (curStatus.mode === 'daemon' && curStatus.running) {
    const ok = await sendDaemonControl('reload', config.host, prevPort)
    if (!ok || config.port !== prevPort) {
      await new Promise(r => setTimeout(r, 300))
      const after = await probeRunningBridge(config.host, config.port)
      if (!after) await restartDaemon({ host: config.host, port: config.port })
    }
  } else if (config.port !== prevPort && bridge.getStatus().running) {
    await bridge.restart()
  }

  return { ok: true, status: await getEffectiveStatus(), apiKeyMask: maskKey(config.apiKey), hasApiKey: Boolean(config.apiKey) }
}, 'POST')

app.api('/api/daemon/toggle', async data => {
  const enable = Boolean(data?.enable)
  if (enable) {
    config = saveConfig({ ...config, keepRunningInBackground: true })
    await bridge.stop()
    try {
      await installAndStartDaemon({ host: config.host, port: config.port })
      addLog(`已开启后台独立常驻模式 (${config.host}:${config.port})`)
      return { ok: true, status: await getEffectiveStatus() }
    } catch (e) {
      config = saveConfig({ ...config, keepRunningInBackground: false })
      if (config.autoStart !== false) {
        try { await bridge.start() } catch {}
      }
      addLog('开启后台独立常驻失败，已回滚到随插件运行:', e.message)
      return { ok: false, error: e.message, status: await getEffectiveStatus() }
    }
  } else {
    config = saveConfig({ ...config, keepRunningInBackground: false })
    await stopAndUninstallDaemon({ host: config.host, port: config.port })
    if (config.autoStart !== false) {
      try { await bridge.start() } catch (e) { addLog('切回随插件运行启动失败:', e.message) }
    }
    addLog('已关闭后台独立常驻并切换回随插件运行')
    return { ok: true, status: await getEffectiveStatus() }
  }
}, 'POST')

app.api('/api/bridge/start', async () => {
  const cur = await getEffectiveStatus()
  if (cur.running) return { ok: true, status: cur }
  if (config.keepRunningInBackground || isDaemonInstalled()) {
    await installAndStartDaemon({ host: config.host, port: config.port })
  } else {
    await bridge.start()
  }
  return { ok: true, status: await getEffectiveStatus() }
}, 'POST')

app.api('/api/bridge/stop', async () => {
  const cur = await getEffectiveStatus()
  if (cur.mode === 'daemon' || cur.daemonInstalled) {
    config = saveConfig({ ...config, keepRunningInBackground: false })
    await stopAndUninstallDaemon({ host: config.host, port: config.port })
    addLog('已停止独立常驻后台服务')
  }
  await bridge.stop()
  return { ok: true, status: await getEffectiveStatus() }
}, 'POST')

app.api('/api/bridge/restart', async () => {
  const cur = await getEffectiveStatus()
  if (cur.mode === 'daemon' || cur.daemonInstalled) {
    await bridge.stop()
    await restartDaemon({ host: config.host, port: config.port })
    addLog('已重启独立常驻后台服务')
  } else {
    await bridge.restart()
  }
  return { ok: true, status: await getEffectiveStatus() }
}, 'POST')

app.api('/api/models', async data => {
  const force = Boolean(data?.force)
  const rawModels = await bridge.fetchModels(undefined, force)
  const status = await getEffectiveStatus()
  const cc = await inspectCcSwitch(status.listenUrl, config.upstreamBase).catch(() => null)
  const targetAgy = cc?.agyProviders?.find(p => p.id === config.targetAgyProviderId)
    || cc?.agyProviders?.find(p => p.isBridged)
    || cc?.agyProviders?.find(p => p.id !== 'default')
    || null
  const ccOpts = targetAgy?.modelOptions || {}
  const userCfgs = config.modelConfigs || {}
  const models = rawModels.map(m => {
    const base = defaultModelOption(m.id)
    const fromCc = ccOpts[m.id] || {}
    const fromUser = userCfgs[m.id] || {}
    const effortVariants = Array.isArray(fromUser.effortVariants)
      ? normalizeEffortVariants(fromUser.effortVariants)
      : (Array.isArray(fromCc.effortVariants) && fromCc.effortVariants.length > 0
          ? normalizeEffortVariants(fromCc.effortVariants)
          : (base.effortVariants || []))
    return {
      ...m,
      effortVariants: effortVariants || [],
      defaultEffort: typeof fromUser.defaultEffort === 'string' ? fromUser.defaultEffort : '',
      maxTokens: Number(fromUser.maxTokens || fromCc.maxTokens || base.maxTokens),
      maxOutputTokens: Number(fromUser.maxOutputTokens || fromCc.maxOutputTokens || base.maxOutputTokens),
      supportsImages: typeof fromUser.supportsImages === 'boolean'
        ? fromUser.supportsImages
        : (typeof fromCc.supportsImages === 'boolean' ? fromCc.supportsImages : Boolean(base.supportsImages)),
    }
  })
  return { ok: true, models, status }
}, 'POST')

app.api('/api/models/config', async data => {
  const nextConfigs = { ...(config.modelConfigs || {}) }
  const items = Array.isArray(data?.items)
    ? data.items
    : (data?.modelId ? [data] : [])
  if (items.length === 0) return { ok: false, error: '缺少模型配置参数' }

  for (const item of items) {
    const modelId = String(item?.modelId || '').trim()
    if (!modelId) continue
    const prev = nextConfigs[modelId] || {}
    const updated = { ...prev }
    if (Array.isArray(item.effortVariants)) {
      updated.effortVariants = normalizeEffortVariants(item.effortVariants) || []
    }
    if (item.defaultEffort !== undefined) {
      const eff = String(item.defaultEffort || '').trim().toLowerCase()
      updated.defaultEffort = (eff === 'off' || ALLOWED_EFFORTS.includes(eff)) ? eff : ''
    }
    if (item.maxTokens !== undefined && Number.isFinite(Number(item.maxTokens))) {
      updated.maxTokens = Math.max(16384, Math.trunc(Number(item.maxTokens)))
    }
    if (item.maxOutputTokens !== undefined && Number.isFinite(Number(item.maxOutputTokens))) {
      updated.maxOutputTokens = Math.max(1024, Math.trunc(Number(item.maxOutputTokens)))
    }
    if (typeof item.supportsImages === 'boolean') {
      updated.supportsImages = item.supportsImages
    }
    nextConfigs[modelId] = updated
  }

  config = saveConfig({ ...config, modelConfigs: nextConfigs })
  const st = await getEffectiveStatus()
  if (st.mode === 'daemon' && st.running) await sendDaemonControl('reload', config.host, config.port)
  addLog(`已更新 ${items.length} 个模型的思考等级/参数配置`)
  return { ok: true, modelConfigs: config.modelConfigs }
}, 'POST')

app.api('/api/models/test', async data => {
  const modelId = String(data?.modelId || '').trim()
  if (!modelId) return { ok: false, error: '缺少 modelId' }
  const st = await getEffectiveStatus()
  if (!st.running) return { ok: false, error: '本地桥接服务未运行，请先启动服务' }
  const externalTarget = st.mode === 'daemon' ? { host: st.host, port: st.port } : null
  return await bridge.testModel(modelId, undefined, externalTarget)
}, 'POST')

app.api('/api/ccswitch/import', async data => {
  const providerId = String(data?.providerId || '').trim()
  const appType = String(data?.appType || '').trim()
  const creds = await readCredentialsFromCcSwitch(providerId, appType)
  config = saveConfig({ ...config, upstreamBase: creds.upstreamBase, apiKey: creds.apiKey })
  bridge.clearCache()
  const st = await getEffectiveStatus()
  if (st.mode === 'daemon' && st.running) await sendDaemonControl('reload', config.host, config.port)
  addLog(`已从 CC Switch 导入渠道「${creds.name}」(${creds.upstreamBase})`)
  return {
    ok: true,
    upstreamBase: creds.upstreamBase,
    apiKeyMask: maskKey(creds.apiKey),
    hasApiKey: true,
    sourceName: creds.name,
  }
}, 'POST')

app.api('/api/ccswitch/sync', async data => {
  let status = await getEffectiveStatus()
  if (!status.running) {
    if (config.keepRunningInBackground || isDaemonInstalled()) {
      await installAndStartDaemon({ host: config.host, port: config.port })
    } else {
      await bridge.start()
    }
    status = await getEffectiveStatus()
  }
  const models = await bridge.fetchModels(undefined, false)
  const targetProviderId = String(data?.targetProviderId ?? config.targetAgyProviderId ?? '').trim()
  const providerName = String(data?.providerName ?? config.targetAgyProviderName ?? '').trim()
  const defaultModel = String(data?.defaultModel ?? config.defaultModel ?? '').trim()

  const res = await syncToCcSwitchAgy({
    targetProviderId: targetProviderId === '__new__' ? '' : targetProviderId,
    providerName,
    listenUrl: status.listenUrl,
    apiKey: config.apiKey,
    models,
    defaultModel,
    modelConfigs: config.modelConfigs || {},
  })
  config = saveConfig({
    ...config,
    defaultModel: res.defaultModel,
    targetAgyProviderId: res.id,
    targetAgyProviderName: res.name,
  })
  addLog(`已同步 ${res.modelCount} 个模型到 CC Switch (AGY / ${res.name})，默认模型: ${res.defaultModel}`)
  return res
}, 'POST')

app.api('/api/context-unlock/status', async () => {
  try {
    return { ok: true, ...getContextUnlockStatus() }
  } catch (e) {
    return { ok: false, error: e?.message || String(e), supported: false, unlocked: false }
  }
}, 'GET')

app.api('/api/context-unlock/apply', async () => {
  try {
    const res = await applyContextUnlock()
    if (res.ok) {
      addLog(res.alreadyUnlocked ? '上下文解锁补丁已存在（Antigravity 语言服务 + agy CLI），无需重复写入' : '已写入 256K 上下文解锁补丁（Antigravity 语言服务 / agy CLI），请重启 Antigravity 生效')
    } else {
      addLog('上下文解锁失败:', res.error || '未知错误')
    }
    return res
  } catch (e) {
    addLog('上下文解锁异常:', e?.message || String(e))
    return { ok: false, error: e?.message || String(e) }
  }
}, 'POST')

app.api('/api/logs', async () => {
  const daemonLines = readDaemonLogs(100)
  const merged = daemonLines.length > 0
    ? [...logs, '--- 独立后台日志 (~/.ai-gateway-bridge/daemon.log) ---', ...daemonLines]
    : logs
  return { ok: true, logs: merged }
}, 'GET')

  bootAiGateway()
}

let __agwBooted = false
async function bootAiGateway(): Promise<void> {
  if (__agwBooted) return
  __agwBooted = true

    await maybeAutoHydrateKey()
    const existing = await probeRunningBridge(config.host, config.port)
    if (existing && existing.running) {
      addLog(`检测到后台常驻桥接服务已在运行 (PID ${existing.pid} · ${existing.listenUrl})`)
      return
    }
    if (config.keepRunningInBackground || isDaemonInstalled()) {
      try {
        await installAndStartDaemon({ host: config.host, port: config.port })
        addLog('已自动拉起后台独立常驻服务')
        return
      } catch (e) {
        addLog('后台独立常驻启动失败，回退随插件运行:', e.message)
      }
    }
    if (config.autoStart !== false) {
      try {
        await bridge.start()
      } catch (e) {
        addLog('自动启动桥接服务失败:', e.message)
      }
    }
}
