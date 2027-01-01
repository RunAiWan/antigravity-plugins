// @ts-nocheck
/**
 * Google GenAI (Gemini v1beta generateContent / streamGenerateContent)
 * <-> OpenAI Chat Completions / Anthropic Messages Protocol Translator.
 *
 * Enables Antigravity `wireProtocol: "genai"` with full multimodal image support
 * (both user-attached images and `read_file` multimodal FunctionResponse.parts),
 * streaming thinking (`thought: true`), tool calling, and token usage reporting.
 * Zero external dependencies. Works on macOS, Windows, and Linux.
 */

import crypto from 'node:crypto'

// ============================================================================
// Helpers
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

function normalizeMimeType(raw) {
  const m = String(raw || '').trim().toLowerCase()
  if (m === 'image/jpg') return 'image/jpeg'
  return m
}

function isTextMimeType(mime) {
  return (
    mime.startsWith('text/') ||
    mime === 'application/json' ||
    mime === 'application/xml' ||
    mime === 'application/javascript' ||
    mime === 'application/x-javascript' ||
    mime === 'application/x-typescript' ||
    mime === 'application/x-python-code'
  )
}

/**
 * Recursively convert Gemini OpenAPI-subset Schema into standard JSON Schema
 * accepted by Anthropic / OpenAI tool validators.
 */
export function normalizeGeminiSchema(schema, isRoot = true) {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    return isRoot ? { type: 'object', properties: {} } : { type: 'string' }
  }
  const out = {}
  for (const [k, v] of Object.entries(schema)) {
    if (k === 'nullable' || k === 'propertyOrdering' || k === 'example') continue
    if (k === 'type') {
      const t = String(v || '').toLowerCase()
      if (t && t !== 'type_unspecified') out.type = t
    } else if (k === 'properties' && v && typeof v === 'object' && !Array.isArray(v)) {
      const props = {}
      for (const [pk, pv] of Object.entries(v)) {
        props[pk] = normalizeGeminiSchema(pv, false)
      }
      out.properties = props
    } else if (k === 'items') {
      out.items = Array.isArray(v)
        ? v.map(item => normalizeGeminiSchema(item, false))
        : normalizeGeminiSchema(v, false)
    } else if ((k === 'anyOf' || k === 'oneOf' || k === 'allOf') && Array.isArray(v)) {
      out[k] = v.map(item => normalizeGeminiSchema(item, false))
    } else if (k === 'additionalProperties' && v && typeof v === 'object') {
      out.additionalProperties = normalizeGeminiSchema(v, false)
    } else {
      out[k] = v
    }
  }
  if (isRoot) {
    if (!out.type) out.type = 'object'
    if (out.type === 'object' && !out.properties) out.properties = {}
  }
  return out
}

function extractInlinePart(part) {
  const inline = part?.inlineData || part?.inline_data
  if (inline && typeof inline === 'object' && inline.data) {
    const mime = normalizeMimeType(inline.mimeType || inline.mime_type || 'application/octet-stream')
    const b64 = String(inline.data).replace(/\s+/g, '')
    if (mime.startsWith('image/')) {
      return { type: 'image_url', image_url: { url: `data:${mime};base64,${b64}` } }
    }
    if (isTextMimeType(mime)) {
      try {
        const decoded = Buffer.from(b64, 'base64').toString('utf8')
        return { type: 'text', text: decoded }
      } catch {}
    }
    const label = inline.displayName || inline.display_name || mime
    return { type: 'text', text: `[Attached binary file: ${label} (${mime})]` }
  }

  const fileData = part?.fileData || part?.file_data
  if (fileData && typeof fileData === 'object') {
    const uri = String(fileData.fileUri || fileData.file_uri || '').trim()
    const mime = normalizeMimeType(fileData.mimeType || fileData.mime_type || '')
    if (/^https?:\/\//i.test(uri) && (!mime || mime.startsWith('image/'))) {
      return { type: 'image_url', image_url: { url: uri } }
    }
    if (uri) {
      return { type: 'text', text: `[Attached file URI: ${uri}${mime ? ` (${mime})` : ''}]` }
    }
  }
  return null
}

// ============================================================================
// GenAI Request -> OpenAI-compatible Internal Request
// ============================================================================

export function genaiToOpenaiRequest(modelId, genaiBody, isStream) {
  const messages = []

  // 1) systemInstruction
  const sysInst = genaiBody?.systemInstruction || genaiBody?.system_instruction
  if (sysInst) {
    const sysParts = Array.isArray(sysInst.parts)
      ? sysInst.parts
      : (typeof sysInst === 'string' ? [{ text: sysInst }] : [])
    const sysText = sysParts
      .map(p => (typeof p === 'string' ? p : (typeof p?.text === 'string' ? p.text : '')))
      .filter(Boolean)
      .join('\n\n')
    if (sysText.trim()) {
      messages.push({ role: 'system', content: sysText })
    }
  }

  // 2) contents -> messages (track FIFO call IDs by function name when id is omitted)
  const pendingCallIds = new Map()
  const pushCallId = (name, id) => {
    const key = String(name || 'tool')
    if (!pendingCallIds.has(key)) pendingCallIds.set(key, [])
    pendingCallIds.get(key).push(id)
  }
  const shiftCallId = name => {
    const key = String(name || 'tool')
    const q = pendingCallIds.get(key)
    if (q && q.length > 0) return q.shift()
    return `call_${crypto.randomBytes(8).toString('hex')}`
  }

  const contents = Array.isArray(genaiBody?.contents) ? genaiBody.contents : []
  for (const turn of contents) {
    if (!turn || typeof turn !== 'object') continue
    const role = (turn.role === 'model' || turn.role === 'assistant') ? 'assistant' : 'user'
    const parts = Array.isArray(turn.parts) ? turn.parts : []

    if (role === 'assistant') {
      const textChunks = []
      const toolCalls = []

      for (const p of parts) {
        if (!p || typeof p !== 'object') continue
        // Skip unsigned thinking parts in conversation history
        if (p.thought === true && !p.functionCall && !p.function_call) continue
        if (typeof p.text === 'string' && p.text.length > 0) {
          textChunks.push(p.text)
        }
        const fc = p.functionCall || p.function_call
        if (fc && typeof fc === 'object' && fc.name) {
          const id = String(fc.id || `call_${crypto.randomBytes(8).toString('hex')}`)
          pushCallId(fc.name, id)
          toolCalls.push({
            id,
            type: 'function',
            function: {
              name: String(fc.name),
              arguments: JSON.stringify(fc.args ?? {}),
            },
          })
        }
      }

      const joinedText = textChunks.join('')
      if (joinedText || toolCalls.length > 0) {
        const msg = {
          role: 'assistant',
          content: joinedText || (toolCalls.length > 0 ? null : ''),
        }
        if (toolCalls.length > 0) msg.tool_calls = toolCalls
        messages.push(msg)
      }
      continue
    }

    // User turn: may contain functionResponse parts AND/OR text / inlineData parts
    const toolMsgs = []
    const userParts = []

    for (const p of parts) {
      if (!p || typeof p !== 'object') continue
      const fr = p.functionResponse || p.function_response
      if (fr && typeof fr === 'object') {
        const fnName = String(fr.name || 'tool')
        const callId = fr.id ? String(fr.id) : shiftCallId(fnName)
        const respText = typeof fr.response === 'string'
          ? fr.response
          : JSON.stringify(fr.response ?? {})

        const extraParts = []
        if (Array.isArray(fr.parts)) {
          for (const fp of fr.parts) {
            const converted = extractInlinePart(fp)
            if (converted) extraParts.push(converted)
            else if (typeof fp?.text === 'string' && fp.text) {
              extraParts.push({ type: 'text', text: fp.text })
            }
          }
        }

        const hasImages = extraParts.some(ep => ep.type === 'image_url')
        let toolContent
        if (hasImages) {
          toolContent = []
          if (respText) toolContent.push({ type: 'text', text: respText })
          toolContent.push(...extraParts)
        } else if (extraParts.length > 0) {
          const extraText = extraParts.map(ep => ep.text || '').filter(Boolean).join('\n')
          toolContent = [respText, extraText].filter(Boolean).join('\n')
        } else {
          toolContent = respText
        }

        toolMsgs.push({
          role: 'tool',
          tool_call_id: callId,
          name: fnName,
          content: toolContent,
        })
        continue
      }

      if (typeof p.text === 'string' && p.text.length > 0) {
        userParts.push({ type: 'text', text: p.text })
        continue
      }
      const media = extractInlinePart(p)
      if (media) userParts.push(media)
    }

    for (const tm of toolMsgs) messages.push(tm)
    if (userParts.length > 0) {
      const content = userParts.length === 1 && userParts[0].type === 'text'
        ? userParts[0].text
        : userParts
      messages.push({ role: 'user', content })
    }
  }

  // 3) generationConfig
  const genCfg = genaiBody?.generationConfig || genaiBody?.generation_config || {}
  const out = {
    model: modelId,
    messages,
    stream: Boolean(isStream),
  }

  const maxOut = Number(genCfg.maxOutputTokens ?? genCfg.max_output_tokens)
  if (Number.isFinite(maxOut) && maxOut > 0) out.max_tokens = Math.trunc(maxOut)
  if (typeof genCfg.temperature === 'number' && Number.isFinite(genCfg.temperature)) {
    out.temperature = genCfg.temperature
  }
  const topP = genCfg.topP ?? genCfg.top_p
  if (typeof topP === 'number' && Number.isFinite(topP)) {
    out.top_p = topP
  }
  const stops = genCfg.stopSequences || genCfg.stop_sequences
  if (Array.isArray(stops) && stops.length > 0) {
    const cleanStops = stops.filter(s => typeof s === 'string' && s.length > 0)
    if (cleanStops.length > 0) out.stop = cleanStops
  }

  const thinkCfg = genCfg.thinkingConfig || genCfg.thinking_config
  if (thinkCfg && typeof thinkCfg === 'object') {
    const budget = Number(thinkCfg.thinkingBudget ?? thinkCfg.thinking_budget)
    const level = String(thinkCfg.thinkingLevel ?? thinkCfg.thinking_level ?? '').trim().toLowerCase()
    if (Number.isFinite(budget) && budget > 0) {
      out.thinking = { type: 'enabled', budget_tokens: Math.trunc(budget) }
    } else if (level && ['minimal', 'low', 'medium', 'high'].includes(level)) {
      out.reasoning_effort = level
    }
  }

  // 4) tools & toolConfig
  const rawTools = Array.isArray(genaiBody?.tools) ? genaiBody.tools : []
  const openaiTools = []
  for (const t of rawTools) {
    if (!t || typeof t !== 'object') continue
    const decls = t.functionDeclarations || t.function_declarations
    if (!Array.isArray(decls)) continue
    for (const d of decls) {
      if (!d || typeof d !== 'object' || !d.name) continue
      const rawSchema = d.parametersJsonSchema || d.parameters_json_schema || d.parameters
      openaiTools.push({
        type: 'function',
        function: {
          name: String(d.name),
          description: typeof d.description === 'string' ? d.description : '',
          parameters: normalizeGeminiSchema(rawSchema, true),
        },
      })
    }
  }
  if (openaiTools.length > 0) {
    out.tools = openaiTools
    const toolCfg = genaiBody?.toolConfig || genaiBody?.tool_config
    const fcc = toolCfg?.functionCallingConfig || toolCfg?.function_calling_config
    if (fcc && typeof fcc === 'object') {
      const mode = String(fcc.mode || '').toUpperCase()
      const allowed = Array.isArray(fcc.allowedFunctionNames || fcc.allowed_function_names)
        ? (fcc.allowedFunctionNames || fcc.allowed_function_names)
        : []
      if (mode === 'NONE') out.tool_choice = 'none'
      else if (mode === 'ANY') {
        out.tool_choice = allowed.length === 1
          ? { type: 'function', function: { name: String(allowed[0]) } }
          : 'required'
      } else if (mode === 'AUTO') {
        out.tool_choice = 'auto'
      }
    }
  }

  return out
}

/**
 * OpenAI `/v1/chat/completions` upstreams commonly reject `image_url` inside `role: "tool"`.
 * Move any tool-result images into a trailing `role: "user"` message right after each tool block.
 */
export function flattenToolImagesForOpenai(messages) {
  const out = []
  let pendingImages = []

  const flushImages = () => {
    if (pendingImages.length === 0) return
    out.push({
      role: 'user',
      content: [
        { type: 'text', text: '[Tool output image(s) attached below]' },
        ...pendingImages,
      ],
    })
    pendingImages = []
  }

  for (const msg of messages) {
    if (msg.role === 'tool' && Array.isArray(msg.content)) {
      const textParts = []
      for (const p of msg.content) {
        if (p?.type === 'image_url') pendingImages.push(p)
        else if (typeof p?.text === 'string' && p.text) textParts.push(p.text)
      }
      out.push({
        ...msg,
        content: textParts.join('\n') || '(see attached image below)',
      })
      continue
    }
    if (msg.role !== 'tool') flushImages()
    out.push(msg)
  }
  flushImages()
  return out
}

// ============================================================================
// Upstream Errors / Usage / FinishReason -> GenAI Format
// ============================================================================

export function convertErrorToGenai(status, rawText) {
  let message = rawText || `Upstream error (${status})`
  try {
    const parsed = JSON.parse(rawText)
    if (parsed?.error?.message) message = String(parsed.error.message)
    else if (typeof parsed?.message === 'string') message = parsed.message
  } catch {}
  const statusMap = {
    400: 'INVALID_ARGUMENT',
    401: 'UNAUTHENTICATED',
    403: 'PERMISSION_DENIED',
    404: 'NOT_FOUND',
    422: 'RESOURCE_EXHAUSTED',
    429: 'RESOURCE_EXHAUSTED',
    500: 'INTERNAL',
    503: 'UNAVAILABLE',
  }
  return {
    error: {
      code: Number(status) || 500,
      message,
      status: statusMap[status] || 'UNKNOWN',
    },
  }
}

function mapFinishReasonToGenai(reason) {
  if (reason === 'max_tokens' || reason === 'length') return 'MAX_TOKENS'
  if (reason === 'content_filter') return 'SAFETY'
  return 'STOP'
}

function mapAnthropicUsageToGenai(u) {
  if (!u || typeof u !== 'object') return undefined
  const baseIn = Number(u.input_tokens || 0)
  const cacheCreate = Number(u.cache_creation_input_tokens || 0)
  const cacheRead = Number(u.cache_read_input_tokens || 0)
  const promptTokenCount = baseIn + cacheCreate + cacheRead
  const candidatesTokenCount = Number(u.output_tokens || 0)
  const out = {
    promptTokenCount,
    candidatesTokenCount,
    totalTokenCount: promptTokenCount + candidatesTokenCount,
  }
  if (cacheRead > 0) out.cachedContentTokenCount = cacheRead
  return out
}

function mapOpenaiUsageToGenai(u) {
  if (!u || typeof u !== 'object') return undefined
  const promptTokenCount = Number(u.prompt_tokens || 0)
  const candidatesTokenCount = Number(u.completion_tokens || 0)
  const totalTokenCount = Number(u.total_tokens || (promptTokenCount + candidatesTokenCount))
  const out = { promptTokenCount, candidatesTokenCount, totalTokenCount }
  const cached = Number(u.prompt_tokens_details?.cached_tokens || 0)
  if (cached > 0) out.cachedContentTokenCount = cached
  return out
}

function makeGenaiChunk({ parts = [], finishReason, usageMetadata, modelVersion }) {
  const candidate = {
    index: 0,
    content: { role: 'model', parts },
  }
  if (finishReason) candidate.finishReason = finishReason
  const obj = { candidates: [candidate] }
  if (usageMetadata) obj.usageMetadata = usageMetadata
  if (modelVersion) obj.modelVersion = modelVersion
  return obj
}

function writeGenaiStreamHeaders(res, useSse) {
  if (useSse) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      'connection': 'keep-alive',
      'x-accel-buffering': 'no',
    })
  } else {
    res.writeHead(200, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
    })
  }
}

// ============================================================================
// Anthropic Messages -> GenAI Response Conversion (Non-stream + Stream)
// ============================================================================

export function anthropicToGenaiResponse(anth, fallbackModel) {
  const blocks = Array.isArray(anth?.content) ? anth.content : []
  const parts = []
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue
    if (b.type === 'thinking' && b.thinking) {
      parts.push({ text: String(b.thinking), thought: true })
    } else if (b.type === 'text' && b.text) {
      parts.push({ text: String(b.text) })
    } else if (b.type === 'tool_use') {
      parts.push({
        functionCall: {
          id: String(b.id || `call_${crypto.randomBytes(8).toString('hex')}`),
          name: String(b.name || 'tool'),
          args: safeParseJsonObject(b.input),
        },
      })
    }
  }
  return makeGenaiChunk({
    parts,
    finishReason: mapFinishReasonToGenai(anth?.stop_reason),
    usageMetadata: mapAnthropicUsageToGenai(anth?.usage),
    modelVersion: anth?.model || fallbackModel,
  })
}

export async function pipeAnthropicStreamToGenai(upstreamResp, res, fallbackModel, useSse) {
  writeGenaiStreamHeaders(res, useSse)
  const bufferedChunks = []
  let modelVersion = fallbackModel
  let finalStopReason = null
  let finished = false
  const usageState = { input_tokens: 0, output_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }
  const blockMap = new Map()

  const emitChunk = chunk => {
    if (res.writableEnded) return
    if (useSse) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    else bufferedChunks.push(chunk)
  }

  const handleEvent = (eventName, dataStr) => {
    if (!dataStr || dataStr === '[DONE]') return
    let ev
    try { ev = JSON.parse(dataStr) } catch { return }
    const type = ev.type || eventName

    if (type === 'message_start') {
      const msg = ev.message || {}
      if (msg.model) modelVersion = String(msg.model)
      if (msg.usage) {
        if (typeof msg.usage.input_tokens === 'number') usageState.input_tokens = msg.usage.input_tokens
        if (typeof msg.usage.output_tokens === 'number') usageState.output_tokens = msg.usage.output_tokens
        if (typeof msg.usage.cache_creation_input_tokens === 'number') usageState.cache_creation_input_tokens = msg.usage.cache_creation_input_tokens
        if (typeof msg.usage.cache_read_input_tokens === 'number') usageState.cache_read_input_tokens = msg.usage.cache_read_input_tokens
      }
      return
    }

    if (type === 'content_block_start') {
      const idx = ev.index ?? 0
      const cb = ev.content_block || {}
      if (cb.type === 'tool_use') {
        blockMap.set(idx, {
          type: 'tool_use',
          id: String(cb.id || `call_${crypto.randomBytes(8).toString('hex')}`),
          name: String(cb.name || 'tool'),
          initialInput: cb.input,
          jsonBuf: '',
        })
      } else if (cb.type === 'text') {
        blockMap.set(idx, { type: 'text' })
        if (typeof cb.text === 'string' && cb.text) {
          emitChunk(makeGenaiChunk({ parts: [{ text: cb.text }], modelVersion }))
        }
      } else if (cb.type === 'thinking') {
        blockMap.set(idx, { type: 'thinking' })
        if (typeof cb.thinking === 'string' && cb.thinking) {
          emitChunk(makeGenaiChunk({ parts: [{ text: cb.thinking, thought: true }], modelVersion }))
        }
      }
      return
    }

    if (type === 'content_block_delta') {
      const idx = ev.index ?? 0
      const delta = ev.delta || {}
      if (delta.type === 'text_delta' && typeof delta.text === 'string' && delta.text) {
        emitChunk(makeGenaiChunk({ parts: [{ text: delta.text }], modelVersion }))
      } else if (delta.type === 'thinking_delta' && typeof delta.thinking === 'string' && delta.thinking) {
        emitChunk(makeGenaiChunk({ parts: [{ text: delta.thinking, thought: true }], modelVersion }))
      } else if (delta.type === 'input_json_delta' && typeof delta.partial_json === 'string') {
        const info = blockMap.get(idx)
        if (info && info.type === 'tool_use') info.jsonBuf += delta.partial_json
      }
      return
    }

    if (type === 'content_block_stop') {
      const idx = ev.index ?? 0
      const info = blockMap.get(idx)
      if (info && info.type === 'tool_use') {
        const args = info.jsonBuf ? safeParseJsonObject(info.jsonBuf) : safeParseJsonObject(info.initialInput)
        emitChunk(makeGenaiChunk({
          parts: [{ functionCall: { id: info.id, name: info.name, args } }],
          modelVersion,
        }))
        blockMap.delete(idx)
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
        emitChunk(makeGenaiChunk({
          parts: [],
          finishReason: mapFinishReasonToGenai(finalStopReason),
          usageMetadata: mapAnthropicUsageToGenai(usageState),
          modelVersion,
        }))
      }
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
      emitChunk(makeGenaiChunk({
        parts: [],
        finishReason: mapFinishReasonToGenai(finalStopReason),
        usageMetadata: mapAnthropicUsageToGenai(usageState),
        modelVersion,
      }))
    }
  } finally {
    if (!res.writableEnded) {
      if (!useSse) res.write(JSON.stringify(bufferedChunks))
      res.end()
    }
  }
}

// ============================================================================
// OpenAI Chat Completions -> GenAI Response Conversion (Non-stream + Stream)
// ============================================================================

export function openaiToGenaiResponse(openaiObj, fallbackModel) {
  const choice = openaiObj?.choices?.[0] || {}
  const msg = choice.message || {}
  const parts = []
  const reasoning = msg.reasoning_content || msg.reasoning
  if (typeof reasoning === 'string' && reasoning) {
    parts.push({ text: reasoning, thought: true })
  }
  if (typeof msg.content === 'string' && msg.content) {
    parts.push({ text: msg.content })
  }
  if (Array.isArray(msg.tool_calls)) {
    for (const tc of msg.tool_calls) {
      if (!tc || typeof tc !== 'object') continue
      const fn = tc.function || {}
      parts.push({
        functionCall: {
          id: String(tc.id || `call_${crypto.randomBytes(8).toString('hex')}`),
          name: String(fn.name || tc.name || 'tool'),
          args: safeParseJsonObject(fn.arguments ?? tc.arguments),
        },
      })
    }
  }
  return makeGenaiChunk({
    parts,
    finishReason: mapFinishReasonToGenai(choice.finish_reason),
    usageMetadata: mapOpenaiUsageToGenai(openaiObj?.usage),
    modelVersion: openaiObj?.model || fallbackModel,
  })
}

export async function pipeOpenaiStreamToGenai(upstreamResp, res, fallbackModel, useSse) {
  writeGenaiStreamHeaders(res, useSse)
  const bufferedChunks = []
  let modelVersion = fallbackModel
  let finalFinishReason = null
  let usageMetadata = undefined
  let finished = false
  const toolAccum = new Map() // index -> { id, name, argsBuf }

  const emitChunk = chunk => {
    if (res.writableEnded) return
    if (useSse) res.write(`data: ${JSON.stringify(chunk)}\n\n`)
    else bufferedChunks.push(chunk)
  }

  const flushToolCalls = () => {
    if (toolAccum.size === 0) return
    const sorted = [...toolAccum.entries()].sort((a, b) => a[0] - b[0])
    const parts = sorted.map(([, tc]) => ({
      functionCall: {
        id: tc.id || `call_${crypto.randomBytes(8).toString('hex')}`,
        name: tc.name || 'tool',
        args: safeParseJsonObject(tc.argsBuf),
      },
    }))
    toolAccum.clear()
    emitChunk(makeGenaiChunk({ parts, modelVersion }))
  }

  const handleData = dataStr => {
    if (!dataStr || dataStr === '[DONE]') return
    let ev
    try { ev = JSON.parse(dataStr) } catch { return }
    if (ev.model) modelVersion = String(ev.model)
    if (ev.usage) usageMetadata = mapOpenaiUsageToGenai(ev.usage)
    const choice = ev.choices?.[0]
    if (!choice) return
    const delta = choice.delta || {}

    const reasoning = delta.reasoning_content || delta.reasoning
    if (typeof reasoning === 'string' && reasoning) {
      emitChunk(makeGenaiChunk({ parts: [{ text: reasoning, thought: true }], modelVersion }))
    }
    if (typeof delta.content === 'string' && delta.content) {
      emitChunk(makeGenaiChunk({ parts: [{ text: delta.content }], modelVersion }))
    }
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc.index === 'number' ? tc.index : 0
        let entry = toolAccum.get(idx)
        if (!entry) {
          entry = { id: '', name: '', argsBuf: '' }
          toolAccum.set(idx, entry)
        }
        if (tc.id) entry.id = String(tc.id)
        if (tc.function?.name) entry.name += String(tc.function.name)
        if (typeof tc.function?.arguments === 'string') entry.argsBuf += tc.function.arguments
      }
    }
    if (choice.finish_reason) {
      finalFinishReason = choice.finish_reason
    }
  }

  const reader = upstreamResp.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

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
        if (line.startsWith('data:')) handleData(line.slice(5).trimStart())
      }
    }
    if (buffer.trim().startsWith('data:')) handleData(buffer.trim().slice(5).trimStart())
    flushToolCalls()
    if (!finished) {
      finished = true
      emitChunk(makeGenaiChunk({
        parts: [],
        finishReason: mapFinishReasonToGenai(finalFinishReason),
        usageMetadata,
        modelVersion,
      }))
    }
  } finally {
    if (!res.writableEnded) {
      if (!useSse) res.write(JSON.stringify(bufferedChunks))
      res.end()
    }
  }
}
