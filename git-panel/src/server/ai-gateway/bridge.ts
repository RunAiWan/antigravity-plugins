// @ts-nocheck
/**
 * Local OpenAI Chat Completions <-> Anthropic Messages Protocol Bridge Engine.
 * Zero external dependencies. Works on macOS, Windows, and Linux.
 */

import http from 'node:http'
import crypto from 'node:crypto'
import {
  genaiToOpenaiRequest,
  flattenToolImagesForOpenai,
  convertErrorToGenai,
  anthropicToGenaiResponse,
  pipeAnthropicStreamToGenai,
  openaiToGenaiResponse,
  pipeOpenaiStreamToGenai,
} from './genai_bridge.js'

const MODELS_TTL_MS = 5 * 60 * 1000
const MAX_BODY_BYTES = 64 * 1024 * 1024 // 64 MB

export function normalizeUpstreamBase(raw) {
  const s = String(raw || '').trim().replace(/\/+$/, '')
  if (!s) return ''
  return s.replace(/\/v1$/i, '')
}

function extractApiKey(req, fallbackKey = '') {
  const auth = req.headers['authorization']
  if (typeof auth === 'string' && auth.trim()) {
    const m = auth.trim().match(/^Bearer\s+(.+)$/i)
    const key = (m ? m[1] : auth).trim()
    if (key && key !== 'sk-bridge') return key
  }
  const xKey = req.headers['x-api-key'] || req.headers['x-goog-api-key']
  if (typeof xKey === 'string' && xKey.trim() && xKey.trim() !== 'sk-bridge') {
    return xKey.trim()
  }
  try {
    const qKey = new URL(req.url || '/', 'http://localhost').searchParams.get('key')
    if (qKey && qKey.trim() && qKey.trim() !== 'sk-bridge') return qKey.trim()
  } catch {}
  return String(fallbackKey || '').trim()
}

function hashKey(key) {
  return crypto.createHash('sha256').update(key || '').digest('hex').slice(0, 16)
}

async function readBody(req) {
  const chunks = []
  let total = 0
  for await (const chunk of req) {
    total += chunk.length
    if (total > MAX_BODY_BYTES) {
      const err = new Error('Request body too large')
      err.statusCode = 413
      throw err
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
  })
  res.end(body)
}

// ============================================================================
// OpenAI Chat Completions -> Anthropic Messages Request Conversion
// ============================================================================

function safeParseJsonObject(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
      return { value: parsed }
    } catch {
      return { raw }
    }
  }
  return {}
}

function normalizeSchema(schema) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return { type: 'object', properties: {} }
  }
  const out = { ...schema }
  if (!out.type) out.type = 'object'
  if (out.type === 'object' && !out.properties) out.properties = {}
  return out
}

function convertImageUrl(imageUrlObj) {
  const url = typeof imageUrlObj === 'string' ? imageUrlObj : imageUrlObj?.url
  if (typeof url !== 'string' || !url.trim()) return null
  const dataMatch = url.match(/^data:([^;]+);base64,(.+)$/s)
  if (dataMatch) {
    let mediaType = dataMatch[1].trim().toLowerCase()
    if (mediaType === 'image/jpg') mediaType = 'image/jpeg'
    return {
      type: 'image',
      source: {
        type: 'base64',
        media_type: mediaType,
        data: dataMatch[2].replace(/\s+/g, ''),
      },
    }
  }
  if (/^https?:\/\//i.test(url)) {
    return { type: 'image', source: { type: 'url', url } }
  }
  return null
}

function extractTextFromContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && (part.type === 'text' || part.type === 'input_text')) {
          return String(part.text ?? '')
        }
        return ''
      })
      .filter(Boolean)
      .join('\n')
  }
  return ''
}

function convertContentPartsToBlocks(content) {
  if (typeof content === 'string') {
    return content ? [{ type: 'text', text: content }] : []
  }
  if (!Array.isArray(content)) return []
  const blocks = []
  for (const part of content) {
    if (typeof part === 'string') {
      if (part) blocks.push({ type: 'text', text: part })
      continue
    }
    if (!part || typeof part !== 'object') continue
    if (part.type === 'text' || part.type === 'input_text') {
      const t = String(part.text ?? '')
      if (t) blocks.push({ type: 'text', text: t })
    } else if (part.type === 'image_url') {
      const img = convertImageUrl(part.image_url)
      if (img) blocks.push(img)
    } else if (part.type === 'image' && part.source) {
      blocks.push(part)
    }
  }
  return blocks
}

function convertToolResultContent(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    const blocks = convertContentPartsToBlocks(content)
    if (blocks.length > 0) return blocks
    return JSON.stringify(content)
  }
  if (content === null || content === undefined) return ''
  return typeof content === 'object' ? JSON.stringify(content) : String(content)
}

export function openaiToAnthropicRequest(body, modelConfig = null) {
  const systemParts = []
  const rawTurns = []

  const messages = Array.isArray(body.messages) ? body.messages : []
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue
    const role = msg.role

    if (role === 'system' || role === 'developer') {
      const txt = extractTextFromContent(msg.content)
      if (txt.trim()) systemParts.push(txt)
      continue
    }

    if (role === 'user') {
      const blocks = convertContentPartsToBlocks(msg.content)
      if (blocks.length > 0) rawTurns.push({ role: 'user', content: blocks })
      continue
    }

    if (role === 'assistant') {
      const blocks = [...convertContentPartsToBlocks(msg.content)]
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          if (!tc || typeof tc !== 'object') continue
          const fn = tc.function || {}
          blocks.push({
            type: 'tool_use',
            id: String(tc.id || `toolu_${crypto.randomBytes(10).toString('hex')}`),
            name: String(fn.name || tc.name || 'tool'),
            input: safeParseJsonObject(fn.arguments ?? tc.arguments),
          })
        }
      } else if (msg.function_call && typeof msg.function_call === 'object') {
        blocks.push({
          type: 'tool_use',
          id: `toolu_${crypto.randomBytes(10).toString('hex')}`,
          name: String(msg.function_call.name || 'function'),
          input: safeParseJsonObject(msg.function_call.arguments),
        })
      }
      if (blocks.length > 0) rawTurns.push({ role: 'assistant', content: blocks })
      continue
    }

    if (role === 'tool' || role === 'function') {
      const toolUseId = String(msg.tool_call_id || msg.id || `toolu_${crypto.randomBytes(8).toString('hex')}`)
      rawTurns.push({
        role: 'user',
        content: [
          {
            type: 'tool_result',
            tool_use_id: toolUseId,
            content: convertToolResultContent(msg.content),
          },
        ],
      })
    }
  }

  // Merge consecutive same-role turns (Anthropic requires strict user/assistant alternation)
  const merged = []
  for (const turn of rawTurns) {
    const prev = merged[merged.length - 1]
    if (prev && prev.role === turn.role) {
      prev.content.push(...turn.content)
    } else {
      merged.push({ role: turn.role, content: [...turn.content] })
    }
  }
  if (merged.length === 0 || merged[0].role !== 'user') {
    merged.unshift({ role: 'user', content: [{ type: 'text', text: '.' }] })
  }

  let maxTokens = Number(body.max_completion_tokens ?? body.max_tokens ?? 16384)
  if (!Number.isFinite(maxTokens) || maxTokens < 1) maxTokens = 16384
  maxTokens = Math.trunc(maxTokens)

  const out = {
    model: body.model,
    max_tokens: maxTokens,
    messages: merged,
    stream: Boolean(body.stream),
  }

  if (systemParts.length > 0) {
    out.system = systemParts.join('\n\n')
  }

  // Resolve reasoning effort:
  // 1) Explicit plugin model setting (`defaultEffort`) takes effect immediately and overrides client input
  //    - 'off' / 'none': force disable thinking
  //    - 'low'..'max': force enable thinking with mapped budget
  // 2) Empty (`''`, 跟随客户端): follow client's `thinking` / `reasoning_effort` / `reasoning.effort`
  const effortBudgets = { minimal: 1024, low: 2048, medium: 8192, high: 16384, xhigh: 24576, max: 32768 }
  const configuredEffort = typeof modelConfig?.defaultEffort === 'string'
    ? modelConfig.defaultEffort.trim().toLowerCase()
    : ''
  let thinkingEnabled = false
  if (configuredEffort === 'off' || configuredEffort === 'none') {
    // Anthropic 协议省略 thinking 时，部分模型默认仍开启思考；必须显式 disabled 才真正关闭
    out.thinking = { type: 'disabled' }
  } else if (configuredEffort && effortBudgets[configuredEffort] && maxTokens > 1024) {
    let budget = effortBudgets[configuredEffort]
    if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6))
    if (budget < maxTokens && budget >= 1024) {
      out.thinking = { type: 'enabled', budget_tokens: budget }
      thinkingEnabled = true
    }
  } else if (body.thinking && typeof body.thinking === 'object' && body.thinking.type === 'disabled') {
    out.thinking = { type: 'disabled' }
  } else if (body.thinking && typeof body.thinking === 'object' && body.thinking.type === 'enabled') {
    let budget = Number(body.thinking.budget_tokens || 8192)
    if (!Number.isFinite(budget) || budget < 1024) budget = 2048
    if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6))
    if (budget < maxTokens && budget >= 1024) {
      out.thinking = { type: 'enabled', budget_tokens: Math.trunc(budget) }
      thinkingEnabled = true
    }
  } else {
    const clientEffort = ((typeof body.reasoning_effort === 'string' && body.reasoning_effort.trim())
      || (typeof body.reasoning?.effort === 'string' && body.reasoning.effort.trim())
      || '').toLowerCase()
    if (clientEffort === 'none' || clientEffort === 'off') {
      out.thinking = { type: 'disabled' }
    } else if (clientEffort && effortBudgets[clientEffort] && maxTokens > 1024) {
      let budget = effortBudgets[clientEffort]
      if (budget >= maxTokens) budget = Math.max(1024, Math.floor(maxTokens * 0.6))
      if (budget < maxTokens && budget >= 1024) {
        out.thinking = { type: 'enabled', budget_tokens: budget }
        thinkingEnabled = true
      }
    }
  }

  if (!thinkingEnabled) {
    if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
      out.temperature = Math.max(0, Math.min(1, body.temperature))
    }
    if (typeof body.top_p === 'number' && Number.isFinite(body.top_p)) {
      out.top_p = body.top_p
    }
  }

  if (typeof body.stop === 'string' && body.stop) {
    out.stop_sequences = [body.stop]
  } else if (Array.isArray(body.stop)) {
    const stops = body.stop.filter(s => typeof s === 'string' && s.length > 0)
    if (stops.length > 0) out.stop_sequences = stops
  }

  const toolChoiceNone = body.tool_choice === 'none'
  if (!toolChoiceNone && Array.isArray(body.tools) && body.tools.length > 0) {
    const tools = []
    for (const t of body.tools) {
      if (!t || typeof t !== 'object') continue
      if (t.type === 'function' && t.function) {
        tools.push({
          name: String(t.function.name || 'tool'),
          description: typeof t.function.description === 'string' ? t.function.description : '',
          input_schema: normalizeSchema(t.function.parameters),
        })
      } else if (t.name && t.input_schema) {
        tools.push(t)
      }
    }
    if (tools.length > 0) {
      out.tools = tools
      if (body.tool_choice === 'auto') out.tool_choice = { type: 'auto' }
      else if (body.tool_choice === 'required') out.tool_choice = { type: 'any' }
      else if (body.tool_choice && typeof body.tool_choice === 'object') {
        const fnName = body.tool_choice.function?.name || body.tool_choice.name
        if (fnName) out.tool_choice = { type: 'tool', name: String(fnName) }
      }
    }
  }

  return out
}

// ============================================================================
// Anthropic Messages -> OpenAI Chat Completions Response Conversion
// ============================================================================

function mapStopReason(stopReason, hasToolCalls) {
  if (stopReason === 'tool_use' || hasToolCalls) return 'tool_calls'
  if (stopReason === 'max_tokens') return 'length'
  if (stopReason === 'end_turn' || stopReason === 'stop_sequence') return 'stop'
  return 'stop'
}

function mapUsage(u) {
  if (!u || typeof u !== 'object') return undefined
  const baseIn = Number(u.input_tokens || 0)
  const cacheCreate = Number(u.cache_creation_input_tokens || 0)
  const cacheRead = Number(u.cache_read_input_tokens || 0)
  const promptTokens = baseIn + cacheCreate + cacheRead
  const completionTokens = Number(u.output_tokens || 0)
  const out = {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  }
  if (cacheRead > 0) out.prompt_tokens_details = { cached_tokens: cacheRead }
  return out
}

export function anthropicToOpenaiResponse(anth, fallbackModel) {
  const blocks = Array.isArray(anth?.content) ? anth.content : []
  let text = ''
  let reasoning = ''
  const toolCalls = []

  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'text') text += String(b.text ?? '')
    else if (b.type === 'thinking') reasoning += String(b.thinking ?? '')
    else if (b.type === 'tool_use') {
      toolCalls.push({
        id: String(b.id || `call_${crypto.randomBytes(8).toString('hex')}`),
        type: 'function',
        function: {
          name: String(b.name || 'tool'),
          arguments: JSON.stringify(b.input ?? {}),
        },
      })
    }
  }

  const message = {
    role: 'assistant',
    content: text || (toolCalls.length > 0 ? null : ''),
  }
  if (reasoning) message.reasoning_content = reasoning
  if (toolCalls.length > 0) message.tool_calls = toolCalls

  const id = typeof anth?.id === 'string' && anth.id
    ? anth.id.replace(/^msg_/, 'chatcmpl-')
    : `chatcmpl-${crypto.randomBytes(12).toString('hex')}`

  const resp = {
    id,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: anth?.model || fallbackModel,
    choices: [{ index: 0, message, finish_reason: mapStopReason(anth?.stop_reason, toolCalls.length > 0) }],
  }
  const usage = mapUsage(anth?.usage)
  if (usage) resp.usage = usage
  return resp
}

function convertAnthropicErrorToOpenai(status, rawText) {
  let message = rawText || `Upstream error (${status})`
  let type = 'upstream_error'
  let code = String(status)
  try {
    const parsed = JSON.parse(rawText)
    if (parsed?.error) {
      message = parsed.error.message || message
      type = parsed.error.type || type
      code = parsed.error.code || code
    }
  } catch {}
  return { error: { message, type, code } }
}

async function pipeAnthropicStreamToOpenai(upstreamResp, res, fallbackModel, includeUsage) {
  res.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    'connection': 'keep-alive',
    'x-accel-buffering': 'no',
  })

  let completionId = `chatcmpl-${crypto.randomBytes(12).toString('hex')}`
  let modelName = fallbackModel
  const created = Math.floor(Date.now() / 1000)
  let sentRole = false
  let nextToolCallIndex = 0
  let hadToolCalls = false
  let finished = false
  let finalStopReason = null
  const usageState = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const blockMap = new Map()

  const writeChunk = payload => {
    if (res.writableEnded) return
    res.write(`data: ${JSON.stringify(payload)}\n\n`)
  }
  const emitDelta = (delta, finishReason = null) => {
    writeChunk({
      id: completionId,
      object: 'chat.completion.chunk',
      created,
      model: modelName,
      choices: [{ index: 0, delta, finish_reason: finishReason }],
    })
  }
  const ensureRole = () => {
    if (!sentRole) {
      sentRole = true
      emitDelta({ role: 'assistant' }, null)
    }
  }

  const handleEvent = (eventName, dataStr) => {
    if (!dataStr || dataStr === '[DONE]') return
    let ev
    try { ev = JSON.parse(dataStr) } catch { return }
    const type = ev.type || eventName

    if (type === 'message_start') {
      const msg = ev.message || {}
      if (msg.id) completionId = String(msg.id).replace(/^msg_/, 'chatcmpl-')
      if (msg.model) modelName = String(msg.model)
      if (msg.usage) {
        if (typeof msg.usage.input_tokens === 'number') usageState.input_tokens = msg.usage.input_tokens
        if (typeof msg.usage.output_tokens === 'number') usageState.output_tokens = msg.usage.output_tokens
        if (typeof msg.usage.cache_creation_input_tokens === 'number') usageState.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens
        if (typeof msg.usage.cache_read_input_tokens === 'number') usageState.cache_read_input_tokens = msg.usage.cache_read_input_tokens
      }
      ensureRole()
      return
    }

    if (type === 'content_block_start') {
      ensureRole()
      const idx = ev.index ?? 0
      const cb = ev.content_block || {}
      if (cb.type === 'tool_use') {
        const tcIdx = nextToolCallIndex++
        hadToolCalls = true
        blockMap.set(idx, { type: 'tool_use', tcIdx, initialInput: cb.input, hasJsonDelta: false })
        emitDelta({
          tool_calls: [{
            index: tcIdx,
            id: String(cb.id || `call_${crypto.randomBytes(8).toString('hex')}`),
            type: 'function',
            function: { name: String(cb.name || 'tool'), arguments: '' },
          }],
        })
      } else if (cb.type === 'text') {
        blockMap.set(idx, { type: 'text' })
        if (typeof cb.text === 'string' && cb.text) emitDelta({ content: cb.text })
      } else if (cb.type === 'thinking') {
        blockMap.set(idx, { type: 'thinking' })
        if (typeof cb.thinking === 'string' && cb.thinking) emitDelta({ reasoning_content: cb.thinking })
      }
      return
    }

    if (type === 'content_block_delta') {
      ensureRole()
      const idx = ev.index ?? 0
      const delta = ev.delta || {}
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        emitDelta({ content: delta.text })
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        emitDelta({ reasoning_content: delta.thinking })
      } else if (delta.type === 'input_json_delta') {
        const info = blockMap.get(idx)
        const tcIdx = info ? info.tcIdx : Math.max(0, nextToolCallIndex - 1)
        const part = typeof delta.partial_json === 'string' ? delta.partial_json : ''
        if (part) {
          if (info) info.hasJsonDelta = true
          emitDelta({ tool_calls: [{ index: tcIdx, function: { arguments: part } }] })
        }
      }
      return
    }

    if (type === 'content_block_stop') {
      const idx = ev.index ?? 0
      const info = blockMap.get(idx)
      if (info && info.type === 'tool_use' && !info.hasJsonDelta) {
        emitDelta({ tool_calls: [{ index: info.tcIdx, function: { arguments: JSON.stringify(info.initialInput ?? {}) } }] })
      }
      return
    }

    if (type === 'message_delta') {
      if (ev.usage) {
        if (typeof ev.usage.input_tokens === 'number' && ev.usage.input_tokens > 0) usageState.input_tokens = ev.usage.input_tokens
        if (typeof ev.usage.output_tokens === 'number') usageState.output_tokens = ev.usage.output_tokens
        if (typeof ev.usage.cache_creation_input_tokens === 'number') usageState.cache_creation_input_tokens = ev.usage.cache_creation_input_tokens
        if (typeof ev.usage.cache_read_input_tokens === 'number') usageState.cache_read_input_tokens = ev.usage.cache_read_input_tokens
      }
      if (ev.delta?.stop_reason) finalStopReason = ev.delta.stop_reason
      return
    }

    if (type === 'message_stop') {
      if (!finished) {
        finished = true
        emitDelta({}, mapStopReason(finalStopReason, hadToolCalls))
        if (includeUsage) {
          writeChunk({ id: completionId, object: 'chat.completion.chunk', created, model: modelName, choices: [], usage: mapUsage(usageState) })
        }
      }
      return
    }

    if (type === 'error') {
      writeChunk({ error: { message: ev.error?.message || JSON.stringify(ev.error || ev), type: ev.error?.type || 'stream_error' } })
    }
  }

  const reader = upstreamResp.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  let currentEvent = ''
  let dataLines = []

  const flushEvent = () => {
    if (dataLines.length > 0) {
      handleEvent(currentEvent, dataLines.join('\n'))
      dataLines = []
    }
    currentEvent = ''
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let nl
      while ((nl = buffer.indexOf('\n')) !== -1) {
        let line = buffer.slice(0, nl)
        buffer = buffer.slice(nl + 1)
        if (line.endsWith('\r')) line = line.slice(0, -1)
        if (line === '') flushEvent()
        else if (line.startsWith('event:')) currentEvent = line.slice(6).trim()
        else if (line.startsWith('data:')) dataLines.push(line.slice(5).trimStart())
      }
    }
    if (buffer.trim().startsWith('data:')) dataLines.push(buffer.trim().slice(5).trimStart())
    flushEvent()
    if (!finished) {
      finished = true
      emitDelta({}, mapStopReason(finalStopReason, hadToolCalls))
      if (includeUsage) {
        writeChunk({ id: completionId, object: 'chat.completion.chunk', created, model: modelName, choices: [], usage: mapUsage(usageState) })
      }
    }
  } finally {
    if (!res.writableEnded) {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
}

// ============================================================================
// Bridge Server Manager
// ============================================================================

export function createBridgeManager({ getConfig, onLog = () => {}, mode = 'sidecar', controlToken = '', onControl = null }) {
  let server = null
  let running = false
  let boundHost = '127.0.0.1'
  let boundPort = 18910
  let startedAt = null
  let lastError = ''
  const stats = { total: 0, anthropicBridged: 0, openaiPassthrough: 0, errors: 0 }
  const modelCache = new Map() // `${upstream}|${keyHash}` -> { fetchedAt, list, endpointsByModel }
  const forcedAnthropicModels = new Set()

  function getUpstream() {
    return normalizeUpstreamBase(getConfig().upstreamBase)
  }

  function cacheKey(upstream, apiKey) {
    return `${upstream}|${hashKey(apiKey)}`
  }

  function updateCache(upstream, apiKey, payload) {
    const rawList = Array.isArray(payload?.data) ? payload.data : []
    const endpointsByModel = new Map()
    const list = []
    for (const item of rawList) {
      if (!item || typeof item.id !== 'string') continue
      const types = Array.isArray(item.supported_endpoint_types)
        ? item.supported_endpoint_types.map(s => String(s).toLowerCase())
        : []
      const set = new Set(types)
      endpointsByModel.set(item.id, set)
      const routeMode = (forcedAnthropicModels.has(item.id) || (set.has('anthropic') && !set.has('openai')))
        ? 'anthropic-bridge'
        : 'openai-passthrough'
      list.push({
        id: item.id,
        ownedBy: item.owned_by || '',
        endpoints: types,
        routeMode,
      })
    }
    modelCache.set(cacheKey(upstream, apiKey), { fetchedAt: Date.now(), list, endpointsByModel })
    return list
  }

  async function fetchModels(overrideKey, force = false) {
    const cfg = getConfig()
    const upstream = getUpstream()
    if (!upstream) throw new Error('尚未配置上游网关地址')
    const apiKey = String(overrideKey ?? cfg.apiKey ?? '').trim()
    const ck = cacheKey(upstream, apiKey)
    const cached = modelCache.get(ck)
    if (!force && cached && Date.now() - cached.fetchedAt < MODELS_TTL_MS) {
      return cached.list
    }
    const resp = await fetch(`${upstream}/v1/models`, {
      headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : {},
      signal: AbortSignal.timeout(12000),
    })
    if (!resp.ok) {
      const txt = await resp.text()
      throw new Error(`拉取模型列表失败 (${resp.status}): ${txt.slice(0, 200)}`)
    }
    const data = await resp.json()
    return updateCache(upstream, apiKey, data)
  }

  async function getModelEndpoints(upstream, apiKey, modelId) {
    const ck = cacheKey(upstream, apiKey)
    let entry = modelCache.get(ck)
    if (!entry || Date.now() - entry.fetchedAt > MODELS_TTL_MS) {
      try {
        await fetchModels(apiKey, true)
        entry = modelCache.get(ck)
      } catch (e) {
        onLog('刷新模型能力缓存失败:', e.message)
      }
    }
    return entry?.endpointsByModel?.get(modelId) || null
  }

  function shouldUseAnthropic(modelId, endpoints) {
    if (forcedAnthropicModels.has(modelId)) return true
    if (!endpoints || endpoints.size === 0) return false
    if (endpoints.has('openai')) return false
    if (endpoints.has('anthropic')) return true
    return false
  }

  async function handleAnthropicBridge(upstream, reqBody, apiKey, res, signal) {
    stats.anthropicBridged += 1
    const modelCfg = getConfig()?.modelConfigs?.[reqBody.model] || null
    const anthReq = openaiToAnthropicRequest(reqBody, modelCfg)
    const includeUsage = reqBody.stream_options?.include_usage !== false

    const upstreamResp = await fetch(`${upstream}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey ? { 'x-api-key': apiKey, authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(anthReq),
      signal,
    })

    if (!upstreamResp.ok) {
      stats.errors += 1
      const errText = await upstreamResp.text()
      sendJson(res, upstreamResp.status, convertAnthropicErrorToOpenai(upstreamResp.status, errText))
      return
    }

    const ct = (upstreamResp.headers.get('content-type') || '').toLowerCase()
    if (anthReq.stream && ct.includes('text/event-stream')) {
      await pipeAnthropicStreamToOpenai(upstreamResp, res, reqBody.model, includeUsage)
      return
    }

    const raw = await upstreamResp.json()
    const openaiObj = anthropicToOpenaiResponse(raw, reqBody.model)
    if (anthReq.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform' })
      const choice = openaiObj.choices[0]
      const msg = choice.message
      const base = { id: openaiObj.id, object: 'chat.completion.chunk', created: openaiObj.created, model: openaiObj.model }
      const delta = { role: 'assistant' }
      if (msg.reasoning_content) delta.reasoning_content = msg.reasoning_content
      if (msg.content) delta.content = msg.content
      if (msg.tool_calls) delta.tool_calls = msg.tool_calls.map((tc, index) => ({ index, ...tc }))
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ ...base, choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }] })}\n\n`)
      if (includeUsage && openaiObj.usage) res.write(`data: ${JSON.stringify({ ...base, choices: [], usage: openaiObj.usage })}\n\n`)
      res.write('data: [DONE]\n\n')
      res.end()
      return
    }
    sendJson(res, 200, openaiObj)
  }

  async function handlePassthrough(upstream, req, rawBody, res, signal, cacheApiKey = '') {
    const headers = {}
    for (const [k, v] of Object.entries(req.headers)) {
      const lk = k.toLowerCase()
      if (['host', 'connection', 'content-length', 'accept-encoding', 'transfer-encoding'].includes(lk)) continue
      if (v !== undefined) headers[k] = v
    }
    const upstreamResp = await fetch(`${upstream}${req.url}`, {
      method: req.method,
      headers,
      body: ['GET', 'HEAD'].includes(req.method) ? undefined : rawBody,
      signal,
    })
    const outHeaders = {}
    upstreamResp.headers.forEach((v, k) => {
      const lk = k.toLowerCase()
      if (['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(lk)) return
      outHeaders[k] = v
    })
    if (cacheApiKey && upstreamResp.ok) {
      const text = await upstreamResp.text()
      try { updateCache(upstream, cacheApiKey, JSON.parse(text)) } catch {}
      outHeaders['content-length'] = Buffer.byteLength(text)
      res.writeHead(upstreamResp.status, outHeaders)
      res.end(text)
      return
    }
    res.writeHead(upstreamResp.status, outHeaders)
    if (!upstreamResp.body) { res.end(); return }
    const reader = upstreamResp.body.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done || res.writableEnded) break
        res.write(value)
      }
    } finally {
      if (!res.writableEnded) res.end()
    }
  }

  async function handleChatCompletions(upstream, req, rawBody, res, signal) {
    stats.total += 1
    let reqBody
    try {
      reqBody = JSON.parse(rawBody.toString('utf8'))
    } catch {
      stats.errors += 1
      sendJson(res, 400, { error: { message: 'Invalid JSON request body', type: 'invalid_request_error' } })
      return
    }

    const apiKey = extractApiKey(req, getConfig().apiKey)
    const modelId = String(reqBody.model || '')
    const endpoints = modelId ? await getModelEndpoints(upstream, apiKey, modelId) : null

    if (shouldUseAnthropic(modelId, endpoints)) {
      await handleAnthropicBridge(upstream, reqBody, apiKey, res, signal)
      return
    }

    stats.openaiPassthrough += 1
    let forwardBody = rawBody
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null
    const configuredEffort = typeof modelCfg?.defaultEffort === 'string'
      ? modelCfg.defaultEffort.trim().toLowerCase()
      : ''
    if (configuredEffort) {
      const patched = { ...reqBody }
      if (configuredEffort === 'off' || configuredEffort === 'none') {
        // 直接删除 reasoning_effort 会让默认开启思考的模型继续思考；显式 none 才能真正关闭
        patched.reasoning_effort = 'none'
        delete patched.reasoning
        delete patched.thinking
      } else if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(configuredEffort)) {
        patched.reasoning_effort = configuredEffort
      }
      forwardBody = Buffer.from(JSON.stringify(patched), 'utf8')
    }
    const upstreamResp = await fetch(`${upstream}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: forwardBody,
      signal,
    })

    if ((upstreamResp.status === 503 || upstreamResp.status === 404) && modelId) {
      const errText = await upstreamResp.text()
      if (/No available channel|model_not_found|not supported/i.test(errText)) {
        onLog(`模型 ${modelId} 不支持 OpenAI 端点，自动切换为 Anthropic 转换`)
        forcedAnthropicModels.add(modelId)
        stats.openaiPassthrough = Math.max(0, stats.openaiPassthrough - 1)
        await handleAnthropicBridge(upstream, reqBody, apiKey, res, signal)
        return
      }
      stats.errors += 1
      res.writeHead(upstreamResp.status, { 'content-type': upstreamResp.headers.get('content-type') || 'application/json' })
      res.end(errText)
      return
    }

    if (!upstreamResp.ok) stats.errors += 1
    const outHeaders = {}
    upstreamResp.headers.forEach((v, k) => {
      const lk = k.toLowerCase()
      if (['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(lk)) return
      outHeaders[k] = v
    })
    res.writeHead(upstreamResp.status, outHeaders)
    if (!upstreamResp.body) { res.end(); return }
    const reader = upstreamResp.body.getReader()
    try {
      while (true) {
        const { value, done } = await reader.read()
        if (done || res.writableEnded) break
        res.write(value)
      }
    } finally {
      if (!res.writableEnded) res.end()
    }
  }

  async function handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal) {
    stats.anthropicBridged += 1
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null
    const anthReq = openaiToAnthropicRequest(openaiBody, modelCfg)

    const upstreamResp = await fetch(`${upstream}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(apiKey ? { 'x-api-key': apiKey, authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(anthReq),
      signal,
    })

    if (!upstreamResp.ok) {
      stats.errors += 1
      const errText = await upstreamResp.text()
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText))
      return
    }

    const ct = (upstreamResp.headers.get('content-type') || '').toLowerCase()
    if (isStream && ct.includes('text/event-stream')) {
      await pipeAnthropicStreamToGenai(upstreamResp, res, modelId, useSse)
      return
    }

    const raw = await upstreamResp.json()
    const genaiObj = anthropicToGenaiResponse(raw, modelId)
    if (isStream) {
      if (useSse) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform' })
        res.write(`data: ${JSON.stringify(genaiObj)}\n\n`)
        res.end()
      } else {
        sendJson(res, 200, [genaiObj])
      }
      return
    }
    sendJson(res, 200, genaiObj)
  }

  async function handleGenaiGenerateContent(upstream, req, rawBody, modelId, isStream, useSse, res, signal) {
    stats.total += 1
    let genaiBody
    try {
      genaiBody = JSON.parse(rawBody.toString('utf8'))
    } catch {
      stats.errors += 1
      sendJson(res, 400, convertErrorToGenai(400, 'Invalid JSON request body'))
      return
    }

    const apiKey = extractApiKey(req, getConfig().apiKey)
    const openaiBody = genaiToOpenaiRequest(modelId, genaiBody, isStream)
    const endpoints = modelId ? await getModelEndpoints(upstream, apiKey, modelId) : null

    if (shouldUseAnthropic(modelId, endpoints)) {
      await handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal)
      return
    }

    stats.openaiPassthrough += 1
    const patched = {
      ...openaiBody,
      messages: flattenToolImagesForOpenai(openaiBody.messages || []),
    }
    if (isStream) {
      patched.stream_options = { include_usage: true }
    }
    const modelCfg = getConfig()?.modelConfigs?.[modelId] || null
    const configuredEffort = typeof modelCfg?.defaultEffort === 'string'
      ? modelCfg.defaultEffort.trim().toLowerCase()
      : ''
    if (configuredEffort) {
      if (configuredEffort === 'off' || configuredEffort === 'none') {
        patched.reasoning_effort = 'none'
        delete patched.reasoning
        delete patched.thinking
      } else if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(configuredEffort)) {
        patched.reasoning_effort = configuredEffort
      }
    }
    delete patched.thinking

    const upstreamResp = await fetch(`${upstream}/v1/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify(patched),
      signal,
    })

    if ((upstreamResp.status === 503 || upstreamResp.status === 404) && modelId) {
      const errText = await upstreamResp.text()
      if (/No available channel|model_not_found|not supported/i.test(errText)) {
        onLog(`模型 ${modelId} 不支持 OpenAI 端点，自动切换为 Anthropic 转换 (GenAI)`)
        forcedAnthropicModels.add(modelId)
        stats.openaiPassthrough = Math.max(0, stats.openaiPassthrough - 1)
        await handleGenaiToAnthropic(upstream, openaiBody, modelId, isStream, useSse, apiKey, res, signal)
        return
      }
      stats.errors += 1
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText))
      return
    }

    if (!upstreamResp.ok) {
      stats.errors += 1
      const errText = await upstreamResp.text()
      sendJson(res, upstreamResp.status, convertErrorToGenai(upstreamResp.status, errText))
      return
    }

    const ct = (upstreamResp.headers.get('content-type') || '').toLowerCase()
    if (isStream && ct.includes('text/event-stream')) {
      await pipeOpenaiStreamToGenai(upstreamResp, res, modelId, useSse)
      return
    }

    const raw = await upstreamResp.json()
    const genaiObj = openaiToGenaiResponse(raw, modelId)
    if (isStream) {
      if (useSse) {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache, no-transform' })
        res.write(`data: ${JSON.stringify(genaiObj)}\n\n`)
        res.end()
      } else {
        sendJson(res, 200, [genaiObj])
      }
      return
    }
    sendJson(res, 200, genaiObj)
  }

  async function handleRequest(req, res) {
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })

    try {
      const urlPath = (req.url || '/').split('?')[0]
      const upstream = getUpstream()

      if (req.method === 'GET' && urlPath === '/health') {
        sendJson(res, 200, getStatus())
        return
      }

      if (req.method === 'POST' && controlToken && (urlPath === '/__control/reload' || urlPath === '/__control/stop')) {
        const tok = String(req.headers['x-agb-control-token'] || '')
        if (!tok || tok !== controlToken) {
          sendJson(res, 403, { ok: false, error: 'forbidden' })
          return
        }
        const action = urlPath.endsWith('/stop') ? 'stop' : 'reload'
        const result = onControl ? await onControl(action) : { ok: true }
        sendJson(res, 200, result || { ok: true })
        return
      }

      if (!upstream) {
        sendJson(res, 503, { error: { message: '上游网关地址尚未配置，请在「AI 协议转换」插件面板中填写。', type: 'bridge_not_configured' } })
        return
      }

      if (req.method === 'GET' && (urlPath === '/v1/models' || urlPath === '/models')) {
        req.url = '/v1/models'
        const apiKey = extractApiKey(req, getConfig().apiKey)
        if (!req.headers['authorization'] && apiKey) req.headers['authorization'] = `Bearer ${apiKey}`
        await handlePassthrough(upstream, req, undefined, res, controller.signal, apiKey)
        return
      }

      const genaiMatch = urlPath.match(/^\/(?:v1\/)?v1(?:beta|alpha)?\/models\/([^/:]+):(streamGenerateContent|generateContent)$/)
      if (req.method === 'POST' && genaiMatch) {
        const rawBody = await readBody(req)
        const modelId = decodeURIComponent(genaiMatch[1])
        const isStream = genaiMatch[2] === 'streamGenerateContent'
        const qs = new URL(req.url || '/', 'http://localhost').searchParams
        const useSse = isStream && qs.get('alt') === 'sse'
        await handleGenaiGenerateContent(upstream, req, rawBody, modelId, isStream, useSse, res, controller.signal)
        return
      }

      if (req.method === 'POST' && (urlPath === '/v1/chat/completions' || urlPath === '/chat/completions')) {
        const rawBody = await readBody(req)
        await handleChatCompletions(upstream, req, rawBody, res, controller.signal)
        return
      }

      if (req.method === 'POST' && (urlPath === '/v1/responses' || urlPath === '/responses')) {
        let rawBody = await readBody(req)
        try {
          const parsed = JSON.parse(rawBody.toString('utf8'))
          const modelCfg = parsed?.model ? getConfig()?.modelConfigs?.[String(parsed.model)] : null
          const configuredEffort = typeof modelCfg?.defaultEffort === 'string'
            ? modelCfg.defaultEffort.trim().toLowerCase()
            : ''
          if (configuredEffort) {
            const prevReasoning = parsed.reasoning && typeof parsed.reasoning === 'object' ? parsed.reasoning : {}
            if (configuredEffort === 'off' || configuredEffort === 'none') {
              parsed.reasoning = { ...prevReasoning, effort: 'none' }
            } else if (['minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(configuredEffort)) {
              parsed.reasoning = { ...prevReasoning, effort: configuredEffort }
            }
            rawBody = Buffer.from(JSON.stringify(parsed), 'utf8')
          }
        } catch {}
        await handlePassthrough(upstream, req, rawBody, res, controller.signal)
        return
      }

      const rawBody = ['GET', 'HEAD'].includes(req.method) ? undefined : await readBody(req)
      await handlePassthrough(upstream, req, rawBody, res, controller.signal)
    } catch (err) {
      if (controller.signal.aborted || err?.name === 'AbortError') return
      stats.errors += 1
      onLog('请求处理异常:', req.method, req.url, err?.message || err)
      if (!res.headersSent) {
        sendJson(res, err?.statusCode || 502, { error: { message: `Bridge error: ${err?.message || String(err)}`, type: 'bridge_error' } })
      } else if (!res.writableEnded) {
        res.end()
      }
    }
  }

  async function start() {
    if (running && server) return getStatus()
    const cfg = getConfig()
    const host = cfg.host || '127.0.0.1'
    const port = Number(cfg.port) || 18910
    lastError = ''

    await new Promise((resolve, reject) => {
      const srv = http.createServer(handleRequest)
      srv.once('error', err => {
        lastError = err.code === 'EADDRINUSE'
          ? `端口 ${port} 已被占用，请在配置中更换端口或停止占用进程`
          : (err.message || String(err))
        running = false
        server = null
        reject(new Error(lastError))
      })
      srv.listen(port, host, () => {
        server = srv
        running = true
        boundHost = host
        boundPort = port
        startedAt = Date.now()
        lastError = ''
        onLog(`协议转换服务已启动: http://${host}:${port} -> ${getUpstream() || '(未配置)'}`)
        resolve()
      })
    })
    return getStatus()
  }

  async function stop() {
    if (!server) { running = false; return }
    const srv = server
    server = null
    running = false
    await new Promise(resolve => srv.close(() => resolve()))
    onLog('协议转换服务已停止')
  }

  async function restart() {
    await stop()
    modelCache.clear()
    forcedAnthropicModels.clear()
    return await start()
  }

  async function testModel(modelId, overrideKey, externalTarget = null) {
    const targetHost = externalTarget?.host || boundHost
    const targetPort = externalTarget?.port || boundPort
    if (!running && !externalTarget) throw new Error('本地桥接服务未运行，请先启动服务')
    const cfg = getConfig()
    const apiKey = String(overrideKey ?? cfg.apiKey ?? '').trim()
    const upstream = getUpstream()
    const endpoints = await getModelEndpoints(upstream, apiKey, modelId)
    const routeMode = shouldUseAnthropic(modelId, endpoints) ? 'anthropic-bridge' : 'openai-passthrough'
    const t0 = Date.now()
    try {
      const resp = await fetch(`http://${targetHost}:${targetPort}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: modelId,
          messages: [{ role: 'user', content: 'Reply OK' }],
          max_tokens: 32,
          stream: false,
        }),
        signal: AbortSignal.timeout(25000),
      })
      const latencyMs = Date.now() - t0
      const text = await resp.text()
      if (!resp.ok) {
        let msg = text.slice(0, 260)
        try {
          const parsed = JSON.parse(text)
          if (parsed?.error?.message) msg = String(parsed.error.message).slice(0, 260)
        } catch {}
        let errorKind = 'other'
        if (resp.status === 422 || /budget|quota|limit|429/i.test(msg)) errorKind = 'quota'
        else if (resp.status === 401 || resp.status === 403) errorKind = 'auth'
        else if (resp.status === 503 || /no available channel/i.test(msg)) errorKind = 'channel'
        return { ok: false, modelId, status: resp.status, latencyMs, routeMode, error: msg, errorKind }
      }
      const data = JSON.parse(text)
      const msgObj = data?.choices?.[0]?.message || {}
      const preview = String(msgObj.content || msgObj.reasoning_content || 'OK').trim().slice(0, 80)
      return { ok: true, modelId, status: resp.status, latencyMs, routeMode, preview }
    } catch (err) {
      const latencyMs = Date.now() - t0
      const isTimeout = err?.name === 'TimeoutError' || err?.name === 'AbortError'
      return {
        ok: false,
        modelId,
        status: 0,
        latencyMs,
        routeMode,
        error: isTimeout ? '请求超时 (25s)' : (err?.message || String(err)),
        errorKind: isTimeout ? 'timeout' : 'other',
      }
    }
  }

  function getStatus() {
    let cachedModels = 0
    for (const v of modelCache.values()) cachedModels = Math.max(cachedModels, v.list.length)
    return {
      service: 'ai-gateway-bridge',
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
      stats: { ...stats },
    }
  }

  return { start, stop, restart, getStatus, fetchModels, testModel, clearCache: () => { modelCache.clear(); forcedAnthropicModels.clear() } }
}
