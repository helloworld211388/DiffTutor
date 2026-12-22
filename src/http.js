const { tr } = require("./i18n");
function checkedUrl(baseUrl) {
  let url;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new Error(tr("badApi"));
  }
  const local = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.username || url.password || /[?#]/.test(url.href) || (url.protocol !== "https:" && !(local && url.protocol === "http:"))) {
    throw new Error(tr("http"));
  }
  return url.href.replace(/\/+$/, "");
}

async function postJson({ apiKey, signal, timeoutMs = 120000 }, endpoint, payload, auth = { Authorization: `Bearer ${apiKey}` }) {
  signal?.throwIfAborted();
  if (!apiKey?.trim()) throw new Error(tr("needApiKey"));
  const url = checkedUrl(endpoint);
  const timeout = AbortSignal.timeout(Math.ceil(timeoutMs));
  const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
  let response, body;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      signal: combined,
      redirect: "error",
    });
    if (response.ok) body = await response.json();
    else await response.body?.cancel();
  } catch {
    signal?.throwIfAborted();
    if (timeout.aborted) throw new Error(tr("apiTimeout"));
    if (response) throw new Error(tr("unreadableApi"));
    throw new Error(tr("apiConnect"));
  }
  // A proxy may echo prompts or credentials in an error body.
  if (response.status === 401 || response.status === 403) {
    throw new Error(tr("apiAuth", response.status));
  }
  if (response.status === 429) throw new Error(tr("limit"));
  if (!response.ok) throw new Error(tr("apiFailed", response.status));
  return body;
}

module.exports = { checkedUrl, postJson };
