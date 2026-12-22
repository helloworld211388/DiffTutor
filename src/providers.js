const { tr } = require("./i18n");
const { validModel, resolveEffort, thinkingConfig } = require("./effort");
const { generateCodex } = require("./codex");
const { generateApi } = require("./openai");
const { generateClient } = require("./clients");
const { checkedUrl, postJson } = require("./http");

// IDs and settings are persistent. Keep the two original IDs and model fields.
const services = {
  codex: { label: "Codex CLI", field: "codexModel", detail: tr("codexLogin") },
  claude: { label: "Claude Code", field: "claudeModel", detail: tr("claudeLogin") },
  gemini: { label: "Gemini CLI", field: "geminiModel", detail: tr("geminiLogin") },
  opencode: { label: "OpenCode CLI", field: "opencodeModel", detail: tr("opencodeLogin") },
  api: { label: "Responses API", field: "model", address: "baseUrl",
    official: "https://api.openai.com/v1", gateway: "openai/v1", env: "OPENAI_API_KEY", suffix: "/responses" },
  anthropic: { label: "Claude API", field: "anthropicModel", address: "anthropicBaseUrl",
    official: "https://api.anthropic.com/v1", gateway: "anthropic/v1", env: "ANTHROPIC_API_KEY", suffix: "/messages" },
  geminiApi: { label: "Gemini API", field: "geminiApiModel", address: "geminiBaseUrl",
    official: "https://generativelanguage.googleapis.com/v1beta", gateway: "google/v1beta", env: "GEMINI_API_KEY" },
  chat: { label: tr("compatible"), field: "chatModel", address: "chatBaseUrl",
    official: "https://api.openai.com/v1", gateway: "openai/v1", env: "OPENAI_API_KEY", suffix: "/chat/completions" },
};

function apiBase(service, value) {
  const url = checkedUrl(value);
  return service.suffix && url.endsWith(service.suffix) ? url.slice(0, -service.suffix.length) : url;
}

function serviceFor(settings, id = settings.get("provider") ?? "codex") {
  if (!Object.hasOwn(services, id)) throw Error(tr("unknownModel"));
  const entry = services[id];
  const service = { ...entry, id, model: settings.get(entry.field)?.trim() || "" };
  if (entry.address) {
    service.baseUrl = apiBase(entry, settings.get(entry.address));
  } else {
    service.executable = settings.get(id + "Path")?.trim() || id;
  }
  return service;
}

// Only text-mode transports need a schema in the prompt. All teaching rules
// live in tutor.js and all responses pass through the same local validation.
function schemaPrompt({ schema, prompt }) {
  return "JSON Schema\n" + JSON.stringify(schema) + "\n" + prompt;
}

async function generateHttp(opts) {
  const { id, apiKey, baseUrl, model, prompt, schema } = opts;
  if (id === "api") return generateApi(opts);
  let text;
  if (id === "anthropic") {
    const body = await postJson(opts, baseUrl + "/messages", {
      model, max_tokens: 8192, messages: [{ role: "user", content: prompt }],
      output_config: { format: { type: "json_schema", schema }, effort: opts.effort },
    }, { "x-api-key": apiKey, "anthropic-version": "2023-06-01" });
    if (body?.stop_reason === "end_turn" && Array.isArray(body.content)) {
      text = body.content.filter(p => p?.type === "text").map(p => p.text).join("");
    }
  } else if (id === "geminiApi") {
    const body = await postJson(opts, baseUrl + "/models/" + encodeURIComponent(model) + ":generateContent", {
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: { responseMimeType: "application/json", responseJsonSchema: schema, ...thinkingConfig(opts.effort) },
    }, { "x-goog-api-key": apiKey });
    const first = body?.candidates?.[0];
    if (first?.finishReason === "STOP" && Array.isArray(first.content?.parts)) {
      text = first.content.parts.filter(p => p && !p.thought).map(p => p.text).join("");
    }
  } else if (id === "chat") {
    const body = await postJson(opts, baseUrl + "/chat/completions", {
      model, messages: [{ role: "user", content: schemaPrompt(opts) }], stream: false, reasoning_effort: opts.effort,
    });
    const first = body?.choices?.[0];
    if (first?.finish_reason === "stop") text = first.message?.content;
  }
  if (typeof text !== "string" || !text.trim()) throw Error(tr("emptyApi"));
  return text;
}

async function generate(request, resolveKey, settings, store) {
  request.signal?.throwIfAborted();
  const service = serviceFor(settings);
  const { id, model, address } = service;
  if ((model || address) && !validModel(id, model)) {
    throw Error(id === "opencode" ? tr("opencodeModel") : tr("missingModel", service.label));
  }
  const { effort } = await resolveEffort(service, store);
  const opts = { ...request, ...service, effort, timeoutMs: (settings.get("timeoutSeconds") || 90) * 1000 };
  if (id === "codex") return generateCodex(opts);
  let text;
  if (address) {
    const apiKey = await resolveKey(service);
    if (!apiKey) throw Error(tr("missingKey", service.label));
    text = await generateHttp({ ...opts, apiKey });
  } else {
    text = await generateClient({ ...opts, prompt: id === "claude" ? request.prompt : schemaPrompt(request) });
  }
  return text.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i, "$1");
}

module.exports = { services, serviceFor, apiBase, validModel, generate };
