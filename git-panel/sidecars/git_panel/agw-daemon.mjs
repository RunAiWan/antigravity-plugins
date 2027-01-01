// Built by git-panel (AI Gateway background daemon)


// src/server/ai-gateway/daemon.ts
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto3 from "node:crypto";

// src/server/ai-gateway/bridge.ts
import http from "node:http";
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
}, mode = "sidecar", controlToken: controlToken2 = "", onControl = null }) {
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
      if (req.method === "POST" && controlToken2 && (urlPath === "/__control/reload" || urlPath === "/__control/stop")) {
        const tok = String(req.headers["x-agb-control-token"] || "");
        if (!tok || tok !== controlToken2) {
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
    await new Promise((resolve, reject) => {
      const srv = http.createServer(handleRequest);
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
        resolve();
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
    await new Promise((resolve) => srv.close(() => resolve()));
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

// src/server/ai-gateway/daemon.ts
var CONFIG_DIR = path.join(os.homedir(), ".ai-gateway-bridge");
var CONFIG_FILE = path.join(CONFIG_DIR, "config.json");
var PID_FILE = path.join(CONFIG_DIR, "daemon.pid");
var LOG_FILE = path.join(CONFIG_DIR, "daemon.log");
var MAX_LOG_BYTES = 512 * 1024;
var DEFAULT_CONFIG = {
  upstreamBase: "",
  apiKey: "",
  host: "127.0.0.1",
  port: 18910
};
function appendLog(...args) {
  try {
    fs.mkdirSync(CONFIG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > MAX_LOG_BYTES) {
      const content = fs.readFileSync(LOG_FILE, "utf8");
      fs.writeFileSync(LOG_FILE, content.slice(-Math.floor(MAX_LOG_BYTES / 2)));
    }
    const line = `[${(/* @__PURE__ */ new Date()).toISOString()}] ${args.map((a) => typeof a === "string" ? a : JSON.stringify(a)).join(" ")}
`;
    fs.appendFileSync(LOG_FILE, line);
  } catch {
  }
}
var lastConfigMtime = 0;
function loadConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const stat = fs.statSync(CONFIG_FILE);
      lastConfigMtime = stat.mtimeMs;
      const raw = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf8"));
      return {
        ...DEFAULT_CONFIG,
        ...raw,
        upstreamBase: normalizeUpstreamBase(raw.upstreamBase ?? DEFAULT_CONFIG.upstreamBase),
        port: Math.max(1024, Math.min(65535, Math.trunc(Number(raw.port) || 18910))),
        host: "127.0.0.1"
      };
    }
  } catch (e) {
    appendLog("读取配置失败:", e.message);
  }
  return { ...DEFAULT_CONFIG };
}
var controlToken = crypto3.randomBytes(24).toString("hex");
var config = loadConfig();
function getLiveConfig() {
  try {
    if (fs.existsSync(CONFIG_FILE)) {
      const mtime = fs.statSync(CONFIG_FILE).mtimeMs;
      if (mtime !== lastConfigMtime) {
        config = loadConfig();
      }
    }
  } catch {
  }
  return config;
}
function writePidFile() {
  fs.mkdirSync(CONFIG_DIR, { recursive: true });
  fs.writeFileSync(PID_FILE, JSON.stringify({
    pid: process.pid,
    port: config.port,
    host: config.host,
    controlToken,
    startedAt: Date.now()
  }, null, 2), { mode: 384 });
}
function removePidFile() {
  try {
    if (fs.existsSync(PID_FILE)) {
      const meta = JSON.parse(fs.readFileSync(PID_FILE, "utf8"));
      if (meta.pid === process.pid) fs.unlinkSync(PID_FILE);
    }
  } catch {
  }
}
var bridge = createBridgeManager({
  getConfig: getLiveConfig,
  onLog: appendLog,
  mode: "daemon",
  controlToken,
  onControl: async (action) => {
    if (action === "reload") {
      const prevPort = config.port;
      config = loadConfig();
      bridge.clearCache();
      if (config.port !== prevPort) {
        appendLog(`端口变更 ${prevPort} -> ${config.port}，重启监听`);
        setTimeout(async () => {
          try {
            await bridge.restart();
            writePidFile();
          } catch (e) {
            appendLog("重启监听失败:", e.message);
          }
        }, 50);
      } else {
        appendLog("已热重载配置");
      }
      return { ok: true, reloaded: true, port: config.port };
    }
    if (action === "stop") {
      appendLog("收到停止控制指令，正在退出...");
      setTimeout(async () => {
        await bridge.stop();
        removePidFile();
        process.exit(0);
      }, 60);
      return { ok: true, stopping: true };
    }
    return { ok: true };
  }
});
async function main() {
  try {
    await bridge.start();
    writePidFile();
  } catch (e) {
    appendLog("独立后台启动失败:", e.message);
    removePidFile();
    process.exit(1);
  }
}
async function shutdown() {
  try {
    await bridge.stop();
  } catch {
  }
  removePidFile();
  process.exit(0);
}
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
main();
