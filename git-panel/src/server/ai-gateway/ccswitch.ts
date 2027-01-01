// @ts-nocheck
/**
 * Cross-platform CC Switch SQLite integration (macOS / Windows / Linux).
 * Uses Node built-in `node:sqlite` first; automatically falls back to `python3`/`python`
 * when running on older Node runtimes without `node:sqlite`.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFile, spawn } from 'node:child_process'
import { promisify } from 'node:util'
import { normalizeUpstreamBase } from './bridge.js'

const execFileAsync = promisify(execFile)

export function getCcSwitchDbPath() {
  return path.join(os.homedir(), '.cc-switch', 'cc-switch.db')
}

function getBackupDir() {
  return path.join(os.homedir(), '.cc-switch', 'backups')
}

async function tryLoadNodeSqlite() {
  try {
    const mod = await import('node:sqlite')
    if (mod?.DatabaseSync) return mod.DatabaseSync
  } catch {}
  return null
}

async function runPythonSqlite(script, payload) {
  const candidates = process.platform === 'win32' ? ['python', 'python3', 'py'] : ['python3', 'python']
  const payloadJson = JSON.stringify(payload)
  let lastErr = null
  for (const bin of candidates) {
    try {
      const args = bin === 'py' ? ['-3', '-c', script] : ['-c', script]
      const stdout = await new Promise((resolve, reject) => {
        const child = spawn(bin, args, {
          env: {
            ...process.env,
            PYTHONUTF8: '1',
            PYTHONIOENCODING: 'utf-8',
          },
          windowsHide: true,
          stdio: ['pipe', 'pipe', 'pipe'],
        })
        let out = ''
        let err = ''
        const timer = setTimeout(() => {
          try { child.kill() } catch {}
          reject(new Error('python sqlite 执行超时'))
        }, 15000)
        child.stdout.setEncoding('utf8')
        child.stderr.setEncoding('utf8')
        child.stdout.on('data', chunk => { out += chunk })
        child.stderr.on('data', chunk => { err += chunk })
        child.on('error', e => { clearTimeout(timer); reject(e) })
        child.on('close', code => {
          clearTimeout(timer)
          if (code === 0) resolve(out)
          else reject(new Error(err.trim() || `exit code ${code}`))
        })
        child.stdin.on('error', () => {})
        child.stdin.end(payloadJson, 'utf8')
      })
      return JSON.parse(stdout.trim())
    } catch (e) {
      lastErr = e
    }
  }
  throw new Error(`无法读写 CC Switch 数据库（当前运行环境无 node:sqlite 且未找到 python3）: ${lastErr?.message || ''}`)
}

function backupDb(dbPath) {
  const dir = getBackupDir()
  fs.mkdirSync(dir, { recursive: true })
  const now = new Date()
  const pad = n => String(n).padStart(2, '0')
  const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`
  const bakPath = path.join(dir, `cc-switch.db.before-agb-${stamp}.bak`)
  fs.copyFileSync(dbPath, bakPath)
  // Keep latest 10 backups
  try {
    const files = fs.readdirSync(dir)
      .filter(f => f.startsWith('cc-switch.db.before-agb-') && f.endsWith('.bak'))
      .sort()
    while (files.length > 10) {
      const oldest = files.shift()
      if (oldest) fs.unlinkSync(path.join(dir, oldest))
    }
  } catch {}
  return bakPath
}

function maskKey(k) {
  if (!k || k.length <= 10) return k ? '****' : ''
  return `${k.slice(0, 6)}...${k.slice(-4)}`
}

function extractUpstreamAndKey(appType, cfg) {
  if (!cfg || typeof cfg !== 'object') return null
  if (appType === 'agy') {
    const url = cfg.env?.GOOGLE_GEMINI_BASE_URL || ''
    const key = cfg.env?.GEMINI_API_KEY || ''
    return { url, key }
  }
  if (appType === 'claude' || appType === 'claude-desktop') {
    const url = cfg.env?.ANTHROPIC_BASE_URL || ''
    const key = cfg.env?.ANTHROPIC_AUTH_TOKEN || cfg.env?.ANTHROPIC_API_KEY || ''
    return { url, key }
  }
  if (appType === 'codex') {
    const key = cfg.auth?.OPENAI_API_KEY || ''
    const rawToml = String(cfg.config || '')
    const m = rawToml.match(/base_url\s*=\s*"([^"]+)"/)
    const url = m ? m[1] : ''
    return { url, key }
  }
  return null
}

export const ALLOWED_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']

export function normalizeEffortVariants(list) {
  if (!Array.isArray(list)) return null
  const set = new Set(list.map(s => String(s || '').trim().toLowerCase()).filter(s => ALLOWED_EFFORTS.includes(s)))
  return ALLOWED_EFFORTS.filter(e => set.has(e))
}

export function defaultModelOption(modelId, codexCatalogMap = new Map()) {
  const id = String(modelId || '')
  const low = id.toLowerCase()
  const fromCodex = codexCatalogMap.get(id)
  const isDeepseekV4 = /deepseek[-_]?v?4/i.test(low)

  let maxTokens = fromCodex?.contextWindow || 200000
  if (!fromCodex?.contextWindow) {
    if (/qwen(3\.7|3\.8|4)|glm-5|gemini[-_]?(2\.5|3|4)|claude.*1m/i.test(low) || isDeepseekV4) {
      maxTokens = 1000000
    } else if (/gpt-6|gpt-5/i.test(low)) {
      maxTokens = 272000
    } else if (/kimi/i.test(low)) {
      maxTokens = 262144
    } else if (/deepseek/i.test(low)) {
      maxTokens = 128000
    }
  }
  maxTokens = Math.max(16384, Math.trunc(maxTokens))

  let maxOutputTokens = 65536
  if (/gpt-6|gpt-5/i.test(low) && maxTokens >= 500000) maxOutputTokens = 128000
  else if (/deepseek/i.test(low) && !isDeepseekV4) maxOutputTokens = 32768
  // Enforce Antigravity hard rule: contextWindow >= 2 * maxOutputTokens
  maxOutputTokens = Math.max(4096, Math.min(maxOutputTokens, Math.floor(maxTokens / 2)))

  const isMultimodalDeepseek = /deepseek[-_]?v?4(?:\.\d+)?[-_]?flash|deepseek[-_]?flash|deepseek.*vision/i.test(low)
  const isMultimodalGlm = /(?:^|[-_/])glm[-_]?5(?:\.\d+)?[-_]?flash|(?:^|[-_/])glm[\d.]*v\b/i.test(low)
  const supportsImages = fromCodex?.inputModalities
    ? fromCodex.inputModalities.includes('image')
    : !((/deepseek/i.test(low) && !isMultimodalDeepseek) || (/(?:^|[-_/])glm/i.test(low) && !isMultimodalGlm))

  const opt = { maxTokens, maxOutputTokens, supportsImages }
  if (Array.isArray(fromCodex?.reasoningLevels) && fromCodex.reasoningLevels.length > 0) {
    const levels = normalizeEffortVariants(fromCodex.reasoningLevels)
    if (levels && levels.length > 0) {
      opt.effortVariants = levels
      opt.defaultEffort = levels.includes('medium') ? 'medium' : levels[Math.floor(levels.length / 2)]
    }
  } else if (/gpt-6|gpt-5|qwen|glm|kimi|deepseek|claude|gemini|reason|think|r1|o1|o3|o4/i.test(low)) {
    opt.effortVariants = [...ALLOWED_EFFORTS]
    opt.defaultEffort = 'medium'
  }
  return opt
}

async function queryAllProviders(dbPath) {
  const DatabaseSync = await tryLoadNodeSqlite()
  if (DatabaseSync) {
    const db = new DatabaseSync(dbPath, { readOnly: true })
    try {
      return db.prepare('SELECT id, app_type, name, is_current, settings_config FROM providers').all()
    } finally {
      db.close()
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
`
  return await runPythonSqlite(py, { dbPath })
}

function normalizeBridgeBase(raw) {
  return String(raw || '').trim().replace(/\/+$/, '').replace(/\/v1$/i, '')
}

function getGeminiConfigPath() {
  return path.join(os.homedir(), '.gemini', 'config', 'config.json')
}

export function syncActiveGeminiConfig({ listenUrl, apiKey, modelIds, defaultModel, modelOptions }) {
  const cfgPath = getGeminiConfigPath()
  if (!fs.existsSync(cfgPath)) return false
  try {
    const raw = JSON.parse(fs.readFileSync(cfgPath, 'utf8'))
    const gw = raw?.gateway
    if (!gw || !gw.enabled) return false
    const targetBase = normalizeBridgeBase(listenUrl)
    const curBase = normalizeBridgeBase(gw.url)
    if (!targetBase || curBase !== targetBase) return false

    raw.gateway = {
      ...gw,
      url: targetBase,
      apiKey: apiKey || gw.apiKey || '',
      wireProtocol: 'genai',
    }
    raw.models = {
      defaultModelId: defaultModel,
      list: modelIds.map(id => {
        const opt = modelOptions?.[id] || {}
        const entry = {
          modelId: id,
          maxTokens: Number(opt.maxTokens) || 200000,
          maxOutputTokens: Number(opt.maxOutputTokens) || 65536,
        }
        if (opt.supportsImages === true) entry.supportsImages = true
        return entry
      }),
    }
    fs.writeFileSync(cfgPath, JSON.stringify(raw, null, 2), 'utf8')
    return true
  } catch {
    return false
  }
}

export async function inspectCcSwitch(listenUrl, upstreamBase) {
  const dbPath = getCcSwitchDbPath()
  if (!fs.existsSync(dbPath)) {
    return { installed: false, dbPath, agyProviders: [], importCandidates: [], activeAgy: null }
  }
  const rows = await queryAllProviders(dbPath)
  const agyProviders = []
  const importCandidates = []
  let activeAgy = null
  const normUpstream = normalizeUpstreamBase(upstreamBase)

  for (const r of rows) {
    let cfg = null
    try { cfg = JSON.parse(r.settings_config || '{}') } catch {}
    if (!cfg) continue

    if (r.app_type === 'agy') {
      const url = cfg.env?.GOOGLE_GEMINI_BASE_URL || ''
      const gw = cfg.gateway || {}
      const info = {
        id: r.id,
        name: r.name,
        isCurrent: Boolean(r.is_current),
        baseUrl: url,
        wireProtocol: gw.wireProtocol || '',
        defaultModel: gw.defaultModel || cfg.env?.GEMINI_MODEL || '',
        modelCount: Array.isArray(gw.models) ? gw.models.length : 0,
        isBridged: Boolean(url && listenUrl && normalizeBridgeBase(url) === normalizeBridgeBase(listenUrl)),
        hasKey: Boolean(cfg.env?.GEMINI_API_KEY),
        keyMask: maskKey(cfg.env?.GEMINI_API_KEY || ''),
        modelOptions: (gw.modelOptions && typeof gw.modelOptions === 'object') ? gw.modelOptions : {},
      }
      agyProviders.push(info)
      if (info.isCurrent) activeAgy = info
    }

    const extracted = extractUpstreamAndKey(r.app_type, cfg)
    if (extracted && extracted.url && extracted.key) {
      const cleanUrl = normalizeUpstreamBase(extracted.url)
      // Exclude local bridge URL itself from upstream import candidates
      if (cleanUrl && !/^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/i.test(cleanUrl)) {
        importCandidates.push({
          id: r.id,
          appType: r.app_type,
          name: r.name,
          upstreamBase: cleanUrl,
          keyMask: maskKey(extracted.key),
          matchesCurrentUpstream: Boolean(normUpstream && cleanUrl === normUpstream),
        })
      }
    }
  }

  return { installed: true, dbPath, agyProviders, importCandidates, activeAgy }
}

export async function readCredentialsFromCcSwitch(providerId, appType) {
  const dbPath = getCcSwitchDbPath()
  if (!fs.existsSync(dbPath)) throw new Error('本机未检测到 CC Switch 数据库')
  const rows = await queryAllProviders(dbPath)
  for (const r of rows) {
    if (r.id === providerId && (!appType || r.app_type === appType)) {
      const cfg = JSON.parse(r.settings_config || '{}')
      const extracted = extractUpstreamAndKey(r.app_type, cfg)
      if (!extracted?.url || !extracted?.key) throw new Error('所选渠道未包含完整的地址或 API Key')
      return {
        name: r.name,
        appType: r.app_type,
        upstreamBase: normalizeUpstreamBase(extracted.url),
        apiKey: extracted.key,
      }
    }
  }
  throw new Error('未在 CC Switch 中找到对应渠道')
}

export async function syncToCcSwitchAgy({ targetProviderId, providerName, listenUrl, apiKey, models, defaultModel, modelConfigs = {} }) {
  const dbPath = getCcSwitchDbPath()
  if (!fs.existsSync(dbPath)) throw new Error('本机未检测到 CC Switch（~/.cc-switch/cc-switch.db 不存在）')
  if (!apiKey) throw new Error('请先填写或导入 API Key 后再同步到 CC Switch')
  if (!Array.isArray(models) || models.length === 0) throw new Error('模型列表为空，请先测试连接并拉取模型')

  const rawModelIds = [...new Set(models.map(m => (typeof m === 'string' ? m : m.id)).filter(Boolean))]
  const cleanDefault = String(defaultModel || '').split('@')[0]
  const chosenDefault = rawModelIds.includes(cleanDefault) ? cleanDefault : rawModelIds[0]
  // Put defaultModel strictly at index 0 so Antigravity / CC Switch always shows it first
  const modelIds = [chosenDefault, ...rawModelIds.filter(id => id !== chosenDefault)]

  const rows = await queryAllProviders(dbPath)
  // Collect Codex modelCatalog metadata if present for richer contextWindow / effortVariants
  const codexCatalogMap = new Map()
  for (const r of rows) {
    if (r.app_type === 'codex') {
      try {
        const c = JSON.parse(r.settings_config || '{}')
        for (const item of c?.modelCatalog?.models || []) {
          if (item?.model) codexCatalogMap.set(item.model, item)
        }
      } catch {}
    }
  }

  const existingRow = targetProviderId
    ? rows.find(r => r.app_type === 'agy' && r.id === targetProviderId)
    : null

  const existingCfg = existingRow ? (() => { try { return JSON.parse(existingRow.settings_config || '{}') } catch { return {} } })() : {}
  const prevModelOpts = existingCfg?.gateway?.modelOptions || {}
  const modelOptions = {}

  for (const id of modelIds) {
    const base = defaultModelOption(id, codexCatalogMap)
    const prev = prevModelOpts[id]
    let merged = (prev && typeof prev === 'object' && prev.maxTokens >= 2 * prev.maxOutputTokens)
      ? { ...base, ...prev }
      : { ...base }
    // Auto-upgrade legacy hardcoded 128K cap for DeepSeek V4/V4.1 models
    if (prev && /deepseek[-_]?v?4/i.test(id) && prev.maxTokens === 128000 && base.maxTokens > 128000) {
      merged.maxTokens = base.maxTokens
      if (prev.maxOutputTokens === 32768) merged.maxOutputTokens = base.maxOutputTokens
    }
    // Avoid reserving nearly half of a <=300K context window for output on GPT-5/GPT-6 models
    if (prev && /gpt-6|gpt-5/i.test(id) && prev.maxOutputTokens === 128000 && merged.maxTokens <= 300000) {
      merged.maxOutputTokens = base.maxOutputTokens
    }
    const userCfg = modelConfigs && typeof modelConfigs === 'object' ? modelConfigs[id] : null
    if (userCfg && typeof userCfg === 'object') {
      if (Number.isFinite(Number(userCfg.maxTokens)) && Number(userCfg.maxTokens) >= 16384) {
        merged.maxTokens = Math.trunc(Number(userCfg.maxTokens))
      }
      if (Number.isFinite(Number(userCfg.maxOutputTokens)) && Number(userCfg.maxOutputTokens) >= 1024) {
        merged.maxOutputTokens = Math.trunc(Number(userCfg.maxOutputTokens))
      }
      if (typeof userCfg.supportsImages === 'boolean') {
        merged.supportsImages = userCfg.supportsImages
      }
      if (Array.isArray(userCfg.effortVariants)) {
        const cleaned = normalizeEffortVariants(userCfg.effortVariants)
        if (cleaned && cleaned.length > 0) merged.effortVariants = cleaned
        else {
          delete merged.effortVariants
          delete merged.defaultEffort
        }
      }
      if (typeof userCfg.defaultEffort === 'string') {
        const eff = userCfg.defaultEffort.trim().toLowerCase()
        if (eff && ALLOWED_EFFORTS.includes(eff)) merged.defaultEffort = eff
      }
    }
    if (Array.isArray(merged.effortVariants) && merged.effortVariants.length > 0) {
      if (!merged.defaultEffort || !merged.effortVariants.includes(merged.defaultEffort)) {
        merged.defaultEffort = merged.effortVariants.includes('medium')
          ? 'medium'
          : merged.effortVariants[Math.floor(merged.effortVariants.length / 2)]
      }
    } else {
      delete merged.defaultEffort
    }
    // Always enforce Antigravity hard rule: contextWindow >= 2 * maxOutputTokens
    merged.maxTokens = Math.max(16384, Math.trunc(Number(merged.maxTokens) || 200000))
    merged.maxOutputTokens = Math.max(1024, Math.min(Math.trunc(Number(merged.maxOutputTokens) || 65536), Math.floor(merged.maxTokens / 2)))
    modelOptions[id] = merged
  }

  const bridgeBaseUrl = normalizeBridgeBase(listenUrl)
  const nextCfg = {
    ...existingCfg,
    env: {
      ...(existingCfg.env || {}),
      GOOGLE_GEMINI_BASE_URL: bridgeBaseUrl,
      GEMINI_API_KEY: apiKey,
      GEMINI_MODEL: chosenDefault,
    },
    config: {
      ...(existingCfg.config || {}),
      model: { name: chosenDefault },
    },
    gateway: {
      ...(existingCfg.gateway || {}),
      wireProtocol: 'genai',
      models: modelIds,
      defaultModel: chosenDefault,
      modelOptions,
    },
  }

  const backupPath = backupDb(dbPath)
  const finalName = String(providerName || existingRow?.name || 'AI 协议转换').trim()
  const finalId = existingRow ? existingRow.id : `agb-${crypto.randomBytes(6).toString('hex')}`
  const serialized = JSON.stringify(nextCfg)

  const DatabaseSync = await tryLoadNodeSqlite()
  if (DatabaseSync) {
    const db = new DatabaseSync(dbPath)
    try {
      if (existingRow) {
        db.prepare('UPDATE providers SET name=?, settings_config=? WHERE id=? AND app_type=?')
          .run(finalName, serialized, finalId, 'agy')
      } else {
        const maxSortRow = db.prepare("SELECT COALESCE(MAX(sort_index), 0) AS m FROM providers WHERE app_type='agy'").get()
        const sortIndex = Number(maxSortRow?.m || 0) + 1
        db.prepare(`
          INSERT INTO providers (id, app_type, name, settings_config, website_url, category, created_at, sort_index, notes, icon, icon_color, meta, is_current, in_failover_queue)
          VALUES (?, 'agy', ?, ?, '', 'custom', ?, ?, '由 AI 协议转换插件自动同步', '', '', '{}', 0, 0)
        `).run(finalId, finalName, serialized, Date.now(), sortIndex)
      }
      const integrity = db.prepare('PRAGMA integrity_check').get()
      if (integrity?.integrity_check !== 'ok') throw new Error('SQLite 完整性校验失败')
    } finally {
      db.close()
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
`
    await runPythonSqlite(py, { dbPath, isUpdate: Boolean(existingRow), id: finalId, name: finalName, cfg: serialized })
  }

  const geminiConfigSynced = syncActiveGeminiConfig({
    listenUrl: bridgeBaseUrl,
    apiKey,
    modelIds,
    defaultModel: chosenDefault,
    modelOptions,
  })

  return {
    ok: true,
    id: finalId,
    name: finalName,
    updated: Boolean(existingRow),
    defaultModel: chosenDefault,
    modelCount: modelIds.length,
    listenUrl: bridgeBaseUrl,
    wireProtocol: 'genai',
    geminiConfigSynced,
    backupPath,
  }
}
