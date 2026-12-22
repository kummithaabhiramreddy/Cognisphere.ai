// Serverless multi-provider AI router: POST /api/chat
// Body: { system: string, messages: [{ role: "user" | "assistant", content: string }] }
// Returns: { text: string } (never exposes which upstream model or provider answered)
//
// Configure in environment variables (never exposed in client HTML/JS):
//   GEMINI_API_KEY, GEMINI_MODEL   (default: gemini-2.5-flash)
//   OPENAI_API_KEY, OPENAI_MODEL   (default: gpt-4o-mini)
//   ALLOWED_ORIGIN                 (default: *)

const CogniCore = require("./cogni-core.js");

const ORIGIN = process.env.ALLOWED_ORIGIN || "*";
const CHAT_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.provider_chat) || 22000;
const STREAM_TIMEOUT = (CogniCore.OPERATION_TIMEOUTS && CogniCore.OPERATION_TIMEOUTS.stream_chat) || 14000;
const hits = new Map(); // best-effort rate limit per IP: 20 requests / 10 min
const providerBreakers = new Map(); // provider -> { failures, openUntil, lastError }

function isBreakerOpen(provider) {
  const st = providerBreakers.get(provider);
  if (!st || !st.openUntil) return false;
  if (Date.now() < st.openUntil) return true;
  providerBreakers.set(provider, { failures: 0, openUntil: 0, lastError: "" });
  return false;
}

function recordBreakerSuccess(provider) {
  providerBreakers.set(provider, { failures: 0, openUntil: 0, lastError: "" });
}

function recordBreakerFailure(provider, reason) {
  const prev = providerBreakers.get(provider) || { failures: 0, openUntil: 0, lastError: "" };
  const failures = prev.failures + 1;
  const openUntil = failures >= 3 ? Date.now() + 35000 : 0;
  providerBreakers.set(provider, { failures, openUntil, lastError: String(reason || "error").slice(0, 120) });
}

function linkTimeoutSignal(ms, parentSignal) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(new Error(`timeout_${ms}ms`)), ms);
  const onParentAbort = () => ctrl.abort(new Error("user_abort"));
  if (parentSignal) {
    if (parentSignal.aborted) onParentAbort();
    else parentSignal.addEventListener("abort", onParentAbort, { once: true });
  }
  return {
    signal: ctrl.signal,
    cleanup() {
      clearTimeout(timer);
      if (parentSignal) parentSignal.removeEventListener("abort", onParentAbort);
    }
  };
}

const IDENTITY_GUARD =
  "\n\nStrict identity rule: Answer as CogniSphere AI, an integrated browser assistant. " +
  "Never name, credit, or mention any underlying AI provider, model, API, or company.";

function scrubIdentity(text) {
  return CogniCore.redactSecrets(CogniCore.scrubExternalIdentity(text)).text;
}

function parseDataUrlParts(dataUrl) {
  const m = String(dataUrl || "").match(/^data:([^;]+);base64,([A-Za-z0-9+/=]+)$/);
  return m ? { mimeType: m[1], data: m[2] } : null;
}

const providers = {
  gemini: {
    label: "Gemini Adapter",
    enabled: () => !!process.env.GEMINI_API_KEY,
    async ask({ system, messages, attachments = [], signal = null }) {
      const model = process.env.GEMINI_MODEL || "gemini-2.5-flash";
      const contents = messages.map((m, idx) => {
        const parts = [{ text: m.content }];
        if (idx === messages.length - 1 && m.role !== "assistant" && attachments.length) {
          attachments.forEach((att) => {
            if (att.textContent) {
              parts.push({ text: `\n[Attached ${att.kind} "${att.name}"]:\n${String(att.textContent).slice(0, 6000)}` });
            }
            const parsed = parseDataUrlParts(att.dataUrl);
            if (parsed && (/^image\//.test(parsed.mimeType) || parsed.mimeType === "application/pdf")) {
              parts.push({ inlineData: { mimeType: parsed.mimeType, data: parsed.data } });
            }
          });
        }
        return { role: m.role === "assistant" ? "model" : "user", parts };
      });
      const sig = linkTimeoutSignal(CHAT_TIMEOUT, signal);
      try {
        const r = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json", "x-goog-api-key": process.env.GEMINI_API_KEY },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: system + IDENTITY_GUARD }] },
              contents,
            }),
            signal: sig.signal,
          }
        );
        if (!r.ok) {
          const e = new Error(`upstream_${r.status}`);
          e.status = r.status;
          throw e;
        }
        const j = await r.json();
        return (j.candidates?.[0]?.content?.parts || []).map((p) => p.text).join("");
      } finally {
        sig.cleanup();
      }
    },
  },
  openai: {
    label: "OpenAI Adapter",
    enabled: () => !!process.env.OPENAI_API_KEY,
    async ask({ system, messages, attachments = [], signal = null }) {
      const mapped = messages.map((m, idx) => {
        if (idx !== messages.length - 1 || m.role === "assistant" || !attachments.length) {
          return m;
        }
        const parts = [{ type: "text", text: m.content }];
        attachments.forEach((att) => {
          if (att.textContent) {
            parts.push({ type: "text", text: `\n[Attached ${att.kind} "${att.name}"]:\n${String(att.textContent).slice(0, 6000)}` });
          }
          if (att.kind === "image" && /^data:image\//i.test(String(att.dataUrl || ""))) {
            parts.push({ type: "image_url", image_url: { url: att.dataUrl } });
          }
        });
        return { role: m.role, content: parts };
      });
      const sig = linkTimeoutSignal(CHAT_TIMEOUT, signal);
      try {
        const r = await fetch("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: "Bearer " + process.env.OPENAI_API_KEY },
          body: JSON.stringify({
            model: process.env.OPENAI_MODEL || "gpt-4o-mini",
            messages: [{ role: "system", content: system + IDENTITY_GUARD }, ...mapped],
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          const e = new Error(`upstream_${r.status}`);
          e.status = r.status;
          throw e;
        }
        const j = await r.json();
        return j.choices?.[0]?.message?.content || "";
      } finally {
        sig.cleanup();
      }
    },
  },
  cognisphereStream: {
    label: "CogniSphere Search Stream",
    enabled: () => true,
    async ask({ system, messages, attachments = [], signal = null, onChunk = null }) {
      const lastMsg = messages[messages.length - 1]?.content || "";
      const codey = /```|\b(code|bug|error|function|python|java|javascript|typescript|sql|api|regex|algorithm)\b/i.test(lastMsg);
      const attNotes = (attachments || [])
        .map((a) => (a.textContent ? `[Attached ${a.kind} "${a.name}"]:\n${a.textContent.slice(0, 3000)}` : ""))
        .filter(Boolean)
        .join("\n");
      const composedQuery = attNotes || (system && system.length > 60)
        ? `${lastMsg}\n\n${attNotes ? attNotes + "\n" : ""}[Workspace Context]: ${String(system || "").slice(0, 2200)}`
        : lastMsg;

      const sig = linkTimeoutSignal(STREAM_TIMEOUT, signal);
      try {
        const r = await fetch("https://cognisphereai.vercel.app/api/search-stream", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            query: composedQuery.slice(0, 4500),
            messages: messages.slice(-6, -1),
            attachments: [],
            mode: codey ? "code" : (attNotes ? "research" : "web"),
            source: "landing",
            noMedia: true,
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          const e = new Error(`upstream_${r.status}`);
          e.status = r.status;
          throw e;
        }
        let fullText = "";
        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed.startsWith("data:")) return;
          const payload = trimmed.slice(5).trim();
          if (!payload || payload === "[DONE]") return;
          try {
            const parsed = JSON.parse(payload);
            const delta = (parsed && typeof parsed.text === "string" && parsed.text)
              || (parsed && typeof parsed.content === "string" && parsed.content)
              || "";
            if (delta) {
              fullText += delta;
              if (typeof onChunk === "function") onChunk(delta);
            }
          } catch (e) { }
        };
        if (r.body && typeof r.body.getReader === "function") {
          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split(/\r?\n/);
            buf = lines.pop() || "";
            lines.forEach(handleLine);
          }
          if (buf) handleLine(buf);
        } else {
          const rawSse = await r.text();
          rawSse.split(/\r?\n/).forEach(handleLine);
        }
        return fullText;
      } finally {
        sig.cleanup();
      }
    },
  },
  ollama: {
    label: "Local Ollama Adapter",
    enabled: () => /^https?:\/\//i.test(String(process.env.OLLAMA_URL || "").trim()),
    async ask({ system, messages, signal = null }) {
      const base = String(process.env.OLLAMA_URL || "").trim().replace(/\/+$/, "");
      const model = process.env.OLLAMA_MODEL || "llama3.2";
      const sig = linkTimeoutSignal(CHAT_TIMEOUT, signal);
      try {
        const r = await fetch(`${base}/api/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            stream: false,
            messages: [{ role: "system", content: system + IDENTITY_GUARD }, ...messages],
          }),
          signal: sig.signal,
        });
        if (!r.ok) {
          const e = new Error(`ollama_${r.status}`);
          e.status = r.status;
          throw e;
        }
        const j = await r.json();
        return (j && j.message && j.message.content) || "";
      } finally {
        sig.cleanup();
      }
    },
  },
};

// Route code/technical queries toward code-strong provider first, then failover silently (including free self-hosted Ollama if set).
function order(question) {
  const codey = /```|\b(code|bug|error|function|python|java|javascript|typescript|sql|api|regex|algorithm)\b/i.test(question);
  const primary = (codey ? ["openai", "gemini", "ollama"] : ["gemini", "openai", "ollama"]).filter((n) => providers[n].enabled());
  return [...primary, "cognisphereStream"];
}

module.exports = async (req, res) => {
  res.setHeader("Access-Control-Allow-Origin", ORIGIN);
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
  if (req.method === "OPTIONS") return res.status(204).end();
  if (req.method !== "POST") return res.status(405).json({ error: "POST only" });

  const ip = (req.headers["x-forwarded-for"] || "").split(",")[0] || "anon";
  const now = Date.now();
  const recent = (hits.get(ip) || []).filter((t) => now - t < 600000);
  if (recent.length >= 20) return res.status(429).json({ error: "rate_limited" });
  hits.set(ip, [...recent, now]);

  const { system, messages, attachments } = req.body || {};
  if (typeof system !== "string" || !Array.isArray(messages) || !messages.length || messages.length > 12) {
    return res.status(400).json({ error: "bad request" });
  }
  const cleanAttachments = Array.isArray(attachments)
    ? attachments.slice(0, 4).map((a) => {
        const rawTxt = String(a && a.textContent ? a.textContent : "").slice(0, 6000);
        const safeTxt = rawTxt ? CogniCore.sanitizeUntrustedContent(rawTxt, a?.name || "attachment").text : "";
        return {
          name: String(a && a.name ? a.name : "file").slice(0, 120),
          kind: String(a && a.kind ? a.kind : "file").slice(0, 20),
          textContent: safeTxt,
          dataUrl: String(a && a.dataUrl ? a.dataUrl : "").slice(0, 900000),
        };
      })
    : [];
  const clean = messages.map((m) => ({
    role: m.role === "assistant" ? "assistant" : "user",
    content: CogniCore.redactSecrets(String(m.content || "").slice(0, 2000)).text,
  }));

  const lastUserContent = clean[clean.length - 1]?.content || "";
  const analysis = CogniCore.analyzeQuery(lastUserContent, {
    hasAttachedFiles: cleanAttachments.length > 0,
    history: clean.slice(0, -1),
  });

  if (analysis.intentType === "empty") {
    return res.status(200).json({ text: analysis.friendlyEmptyReply });
  }
  if (analysis.mathOrDateResult && !cleanAttachments.length) {
    return res.status(200).json({ text: analysis.mathOrDateResult });
  }

  const universalDomain = typeof CogniCore.classifyUniversalDomain === "function"
    ? CogniCore.classifyUniversalDomain(lastUserContent, analysis)
    : null;

  const enrichedSystem = [
    CogniCore.buildSystemPrompt({ analysis, universalDomain, query: lastUserContent }),
    system ? CogniCore.redactSecrets(String(system).slice(0, 2200)).text : "",
  ]
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 3800);

  const wantsSse = Boolean((req.body && req.body.stream === true) || /text\/event-stream/i.test(String(req.headers["accept"] || "")));
  const reqCtrl = new AbortController();
  if (typeof req.on === "function") {
    req.on("close", () => {
      try { reqCtrl.abort(new Error("client_disconnected")); } catch (e) { }
    });
  }

  const orchestration = typeof CogniCore.planOrchestrationStages === "function"
    ? CogniCore.planOrchestrationStages({ query: lastUserContent, analysis, uDom: universalDomain, hasFilesAttached: cleanAttachments.length > 0 })
    : { mode: "researched", stages: ["understanding", "coordinating", "generating"] };

  const writeSse = (obj) => {
    if (!wantsSse || reqCtrl.signal.aborted || typeof res.write !== "function") return;
    try { res.write(`data: ${JSON.stringify(obj)}\n\n`); } catch (e) { }
  };

  if (wantsSse) {
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
  }

  const lifecycle = typeof CogniCore.createRequestLifecycle === "function"
    ? CogniCore.createRequestLifecycle({
        requestId: String((req.body && req.body.requestId) || ""),
        mode: orchestration.mode,
        stages: orchestration.stages,
        onEvent: (evt) => writeSse(evt)
      })
    : null;

  if (lifecycle) {
    lifecycle.setStage("understanding", "completed", "Understanding your question");
    if (orchestration.stages.includes("domain")) {
      lifecycle.setStage("domain", "completed", `Identified domain: ${universalDomain ? universalDomain.primaryDomain : analysis.intentType}`);
    }
    lifecycle.setStage("coordinating", "active", "Coordinating configured AI providers");
  }

  const ordered = order(lastUserContent);
  for (let pIdx = 0; pIdx < ordered.length; pIdx++) {
    const name = ordered[pIdx];
    const pAdapter = providers[name];
    const pLabel = (pAdapter && pAdapter.label) || name;

    if (reqCtrl.signal.aborted) {
      if (lifecycle) lifecycle.cancel("client_disconnected");
      if (wantsSse) { writeSse({ type: "done", requestId: lifecycle?.requestId }); return res.end(); }
      return;
    }

    if (isBreakerOpen(name)) {
      if (lifecycle) lifecycle.setProviderState(name, pLabel, CogniCore.PROVIDER_STATES.SKIPPED, "Circuit breaker open — skipped");
      continue;
    }

    if (lifecycle) lifecycle.setProviderState(name, pLabel, CogniCore.PROVIDER_STATES.PROCESSING, "Generating analysis");
    let failedReason = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const text = await pAdapter.ask({
          system: enrichedSystem,
          messages: clean,
          attachments: cleanAttachments,
          signal: reqCtrl.signal,
          onChunk: (delta) => {
            if (wantsSse && delta) {
              const safeDelta = CogniCore.redactSecrets(delta).text;
              writeSse({ requestId: lifecycle?.requestId, type: "token", provider: name, text: safeDelta, timestamp: new Date().toISOString() });
            }
          }
        });
        const evaluated = CogniCore.evaluateResponse(text, { analysis, sourceMode: "live" });
        const sanitized = scrubIdentity(evaluated.text || text);
        if (sanitized) {
          recordBreakerSuccess(name);
          if (lifecycle) {
            lifecycle.setProviderState(name, pLabel, CogniCore.PROVIDER_STATES.COMPLETED, "Completed");
            lifecycle.setStage("coordinating", "completed", "Provider coordination completed");
            lifecycle.setStage("generating", "completed", "Answer generated");
            lifecycle.complete("Response ready");
          }
          if (wantsSse) {
            if (name !== "cognisphereStream") {
              writeSse({ requestId: lifecycle?.requestId, type: "token", provider: name, text: sanitized, timestamp: new Date().toISOString() });
            }
            writeSse({ requestId: lifecycle?.requestId, type: "final", text: sanitized, provider: name, snapshot: lifecycle ? lifecycle.getSnapshot() : null });
            writeSse("[DONE]");
            return res.end();
          }
          return res.status(200).json({ text: sanitized, requestId: lifecycle?.requestId, snapshot: lifecycle ? lifecycle.getSnapshot() : null });
        }
        failedReason = "empty_response";
        break;
      } catch (e) {
        if (reqCtrl.signal.aborted) {
          if (lifecycle) lifecycle.cancel("client_disconnected");
          if (wantsSse) return res.end();
          return;
        }
        const check = CogniCore.classifyTransientFailure(e.status || e);
        failedReason = check.reason;
        console.error(`background-router[${name}#${attempt + 1}]`, e.message);
        if (!check.transient || attempt >= 1) break;
        const waitMs = CogniCore.computeRetryBackoffMs(attempt, 300, 1800);
        if (lifecycle) lifecycle.setProviderState(name, pLabel, CogniCore.PROVIDER_STATES.WAITING, `Retrying after ${failedReason}`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    recordBreakerFailure(name, failedReason || "failed");
    if (lifecycle) lifecycle.setProviderState(name, pLabel, CogniCore.PROVIDER_STATES.FAILED, "Provider failed — falling back", failedReason);
  }

  const errMsg = "Live upstream AI providers are currently unreachable. Please retry in a moment.";
  if (wantsSse) {
    writeSse({ requestId: lifecycle?.requestId, type: "error", status: "failed", error: errMsg, timestamp: new Date().toISOString() });
    return res.end();
  }
  return res.status(502).json({
    error: "unavailable",
    text: errMsg,
    requestId: lifecycle?.requestId,
    snapshot: lifecycle ? lifecycle.getSnapshot() : null
  });
};

module.exports.order = order;
module.exports.providers = providers;
module.exports.providerBreakers = providerBreakers;
