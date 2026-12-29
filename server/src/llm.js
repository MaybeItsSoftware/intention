import { config, hasOpenAiWif } from './config.js';
import { fetchWithTimeout } from './http.js';
import { logEvent } from './log.js';

// The hosted coach's LLM call, made under Intention's own provider key.
//
// Input and output match what the client's provider adapters already speak
// ({ system, messages, tools } in, { text, toolCalls } out), so the app's gate
// logic is identical on the hosted and bring-your-own-key routes.

export class UpstreamError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

// Provider calls are bounded by a hard timeout: a hung upstream connection
// used to hold the /v1/chat credit reservation forever (holds never expire,
// and the per-subject in-flight cap is 2), so two wedged calls could
// soft-brick a subject until a restart. An abort surfaces as an
// UpstreamError, whose hold chatEndpoint's finally block already releases.
const UPSTREAM_TIMEOUT_MS = 60_000;
const WIF_TIMEOUT_MS = 15_000;
const WIF_REFRESH_BUFFER_MS = 60_000;

let wifTokenCache = null;
let wifTokenInFlight = null;

export function resetOpenAiWifCache() {
  wifTokenCache = null;
  wifTokenInFlight = null;
}

function fetchUpstream(url, options, timeoutMs = UPSTREAM_TIMEOUT_MS) {
  return fetchWithTimeout(url, options, {
    timeoutMs: timeoutMs || UPSTREAM_TIMEOUT_MS,
    onTimeout: () => new UpstreamError('Upstream LLM call timed out', 504)
  });
}

async function fetchGoogleIdentityToken(wif) {
  const url = new URL(wif.metadataUrl);
  url.searchParams.set('audience', wif.audience);
  url.searchParams.set('format', 'full');
  const res = await fetchWithTimeout(url.toString(), {
    headers: { 'Metadata-Flavor': 'Google' }
  }, {
    timeoutMs: WIF_TIMEOUT_MS,
    onTimeout: () => new UpstreamError('GCP metadata identity token timed out', 504)
  });
  if (!res.ok) {
    throw new UpstreamError(`GCP metadata identity token ${res.status}`, 502);
  }
  const token = (await res.text()).trim();
  if (!token) {
    throw new UpstreamError('GCP metadata identity token was empty', 502);
  }
  return token;
}

async function exchangeOpenAiWifToken(wif, now = Date.now) {
  const subjectToken = await fetchGoogleIdentityToken(wif);
  const res = await fetchWithTimeout(wif.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt',
      subject_token: subjectToken,
      identity_provider_id: wif.identityProviderId,
      service_account_id: wif.serviceAccountId
    })
  }, {
    timeoutMs: WIF_TIMEOUT_MS,
    onTimeout: () => new UpstreamError('OpenAI workload identity exchange timed out', 504)
  });
  if (!res.ok) {
    let detail = '';
    try { detail = (await res.text()).slice(0, 300); } catch {}
    logEvent('wif_exchange_error', { status: res.status, detail });
    throw new UpstreamError(`OpenAI token exchange ${res.status}`, 502);
  }
  const data = await res.json();
  if (!data?.access_token) {
    throw new UpstreamError('OpenAI token exchange returned no access_token', 502);
  }
  const expiresInSec = Number(data.expires_in);
  const ttlMs = Number.isFinite(expiresInSec) && expiresInSec > 0 ? expiresInSec * 1000 : 3600_000;
  return { token: data.access_token, expiresAt: now() + ttlMs };
}

async function getOpenAiWifToken(wif, { forceRefresh = false, now = Date.now } = {}) {
  const cacheKey = `${wif.identityProviderId}|${wif.serviceAccountId}|${wif.audience}|${wif.metadataUrl}|${wif.tokenUrl}`;
  if (!forceRefresh && wifTokenCache && wifTokenCache.cacheKey === cacheKey && now() < wifTokenCache.expiresAt - WIF_REFRESH_BUFFER_MS) {
    return wifTokenCache.token;
  }
  if (forceRefresh && wifTokenCache && wifTokenCache.cacheKey === cacheKey) {
    wifTokenCache = null;
  }
  if (wifTokenInFlight && wifTokenInFlight.cacheKey === cacheKey) {
    return (await wifTokenInFlight.promise).token;
  }
  const promise = exchangeOpenAiWifToken(wif, now);
  wifTokenInFlight = { cacheKey, promise };
  try {
    const result = await promise;
    wifTokenCache = { cacheKey, ...result };
    return result.token;
  } finally {
    if (wifTokenInFlight?.promise === promise) wifTokenInFlight = null;
  }
}

export async function callCoachLLM({ system, messages, tools }, options = {}) {
  const provider = options.provider || config.llm.provider;
  switch (provider) {
    case 'anthropic':
      return callAnthropic({ system, messages, tools }, options);
    case 'openai':
      return callOpenAI({ system, messages, tools }, options);
    default:
      throw new UpstreamError(`Unsupported hosted provider: ${provider}`, 500);
  }
}

async function callAnthropic({ system, messages, tools }, options) {
  const body = {
    model: options.model || config.llm.model,
    max_tokens: options.maxTokens || config.llm.maxTokens,
    messages: messages.map(m => ({ role: m.role, content: m.content }))
  };
  // `system` arrives from app.js as a normalized block array ([{ text,
  // cache? }]); blocks flagged cache:true become Anthropic prompt-cache
  // breakpoints. A bare string (defensive back-compat) passes through
  // unchanged — Anthropic accepts both forms.
  if (Array.isArray(system)) {
    if (system.length) {
      body.system = system.map(b => ({
        type: 'text',
        text: b.text,
        ...(b.cache ? { cache_control: { type: 'ephemeral' } } : {})
      }));
    }
  } else if (system) {
    body.system = system;
  }
  if (tools && tools.length) {
    body.tools = tools.map(t => ({
      name: t.name,
      description: t.description,
      input_schema: t.schema
    }));
  }

  const res = await fetchUpstream('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': options.apiKey || config.llm.apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify(body)
  }, options.timeoutMs);
  if (!res.ok) {
    throw new UpstreamError(`Anthropic ${res.status}`, res.status === 429 ? 429 : 502);
  }
  const data = await res.json();
  let text = '';
  const toolCalls = [];
  for (const block of data.content || []) {
    if (block.type === 'text') text += block.text;
    else if (block.type === 'tool_use') toolCalls.push({ id: block.id, name: block.name, input: block.input });
  }
  return {
    text,
    toolCalls,
    usage: {
      inputTokens: data.usage?.input_tokens || 0,
      outputTokens: data.usage?.output_tokens || 0,
      // Both counts are EXCLUDED from input_tokens and billed at their own
      // rates — see priceMicros in app.js.
      cacheReadTokens: data.usage?.cache_read_input_tokens || 0,
      cacheWriteTokens: data.usage?.cache_creation_input_tokens || 0
    }
  };
}

async function callOpenAI({ system, messages, tools }, options) {
  const openaiMessages = [];
  // OpenAI has no client-visible cache blocks, so the block array joins into
  // the one system message. Its automatic prompt caching discounts cached
  // input upstream (on our bill); charging the user the full input rate for
  // it stays conservative-honest, so usage parsing is unchanged.
  const systemText = Array.isArray(system) ? system.map(b => b.text).join('\n') : (system || '');
  if (systemText) openaiMessages.push({ role: 'system', content: systemText });
  for (const m of messages) openaiMessages.push({ role: m.role, content: m.content });

  const body = {
    model: options.model || config.llm.model,
    // The same server-side output ceiling the Anthropic path sends as
    // max_tokens. Without it OpenAI generates up to the model's own limit, so
    // one call could cost many times the hold chatEndpoint reserved for it —
    // estimateCostMicros prices output at exactly this many tokens, and the
    // reservation's overdraft bound is only real if the provider enforces it.
    // max_completion_tokens rather than the legacy max_tokens: it is the field
    // reasoning models accept, and it counts reasoning tokens too, which are
    // billed as completion tokens and so belong under the same cap.
    max_completion_tokens: options.maxTokens || config.llm.maxTokens,
    messages: openaiMessages
  };
  if (tools && tools.length) {
    body.tools = tools.map(t => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.schema }
    }));
  }
  // GPT-5 and later refuse function tools on /chat/completions (400) at any
  // reasoning effort but 'none'. Set it on tool-less calls too: reasoning
  // tokens count against max_completion_tokens above, so a default-effort
  // reply can spend the whole cap thinking and come back empty — billed, with
  // nothing to show. Older models reject the field outright.
  if (/^gpt-([5-9]|\d{2})/.test(body.model)) body.reasoning_effort = 'none';

  const wif = options.wif || config.llm.wif;
  const useWif = !options.apiKey && (Boolean(options.wif?.identityProviderId && options.wif?.serviceAccountId) || hasOpenAiWif());
  const send = (bearer) => fetchUpstream('https://api.openai.com/v1/chat/completions', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${bearer}`
    },
    body: JSON.stringify(body)
  }, options.timeoutMs);

  let bearer = useWif
    ? await getOpenAiWifToken(wif, { now: options.now })
    : (options.apiKey || config.llm.apiKey);
  let res = await send(bearer);
  if (res.status === 401 && useWif) {
    bearer = await getOpenAiWifToken(wif, { forceRefresh: true, now: options.now });
    res = await send(bearer);
  }
  if (!res.ok) {
    throw new UpstreamError(`OpenAI ${res.status}`, res.status === 429 ? 429 : 502);
  }
  const data = await res.json();
  const message = data.choices?.[0]?.message || {};
  const toolCalls = (message.tool_calls || []).map(tc => {
    let input = {};
    try { input = JSON.parse(tc.function.arguments || '{}'); } catch (e) {}
    return { id: tc.id, name: tc.function.name, input };
  });
  return {
    text: message.content || '',
    toolCalls,
    usage: {
      inputTokens: data.usage?.prompt_tokens || 0,
      outputTokens: data.usage?.completion_tokens || 0
    }
  };
}
