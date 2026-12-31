// Any Anthropic- or OpenAI-style endpoint, with the owner's own key. Off without a key AND a monthly cap.
// This is never used with a subscription: it has its own key and never sees a CLI's login.
import { ANTHROPIC, DEAREST, MODELS, TIERS } from '../models.mjs';
import { tokens } from '../util.mjs';
import { imageBlocks } from './images.mjs';
import { classify, ProviderError } from './limits.mjs';

export const price = (model, u, own) => {
  const p = own?.[model] || MODELS[model] || DEAREST;
  return (u.input * p.input + u.output * p.output + u.cacheRead * (p.cacheRead ?? p.input) + u.cacheWrite * (p.cacheWrite ?? p.input)) / 1e6;
};

/** The request and the stream events of the two common styles. */
const STYLES = {
  anthropic: (api, { model, effort, system, prompt, images, maxTokens }) => {
    const own = !api.url || api.url === ANTHROPIC.url;
    // fallbacks: if a safety check declines, the API retries on another model by itself.
    const fallbacks = own && /^claude-(opus|sonnet|fable)/.test(model);
    return {
      url: api.url || ANTHROPIC.url,
      headers: { 'x-api-key': api.key, 'anthropic-version': ANTHROPIC.version, ...(fallbacks ? { 'anthropic-beta': ANTHROPIC.fallbackBeta } : {}) },
      body: {
        model, max_tokens: maxTokens, stream: true,
        ...(own ? { output_config: { effort } } : {}),
        ...(fallbacks ? { fallbacks: 'default' } : {}),
        system: [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }],
        messages: [{ role: 'user', content: [...imageBlocks(images), { type: 'text', text: prompt }] }],
      },
      read(e, out) {
        if (e.type === 'message_start') {
          out.model = e.message.model || out.model;
          take(out.usage, e.message.usage);
        } else if (e.type === 'content_block_delta' && e.delta?.type === 'text_delta') out.text += e.delta.text;
        else if (e.type === 'message_delta') {
          take(out.usage, e.usage);
          out.refused ||= e.delta?.stop_reason === 'refusal';
        } else if (e.type === 'message_stop') out.over = true;
        else if (e.type === 'error') out.error = e.error?.message || e.error?.type;
      },
    };
  },
  openai: (api, { model, system, prompt, images, maxTokens }) => ({
    url: api.url,
    headers: { authorization: `Bearer ${api.key}` },
    body: {
      model, max_tokens: maxTokens, stream: true, stream_options: { include_usage: true },
      messages: [{ role: 'system', content: system }, {
        role: 'user',
        content: images?.length ? [...imageBlocks(images).map((b) => ({ type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } })), { type: 'text', text: prompt }] : prompt,
      }],
    },
    read(e, out) {
      if (e === '[DONE]') return void (out.over = true);
      out.model = e.model || out.model;
      out.text += e.choices?.[0]?.delta?.content || '';
      if (e.choices?.[0]?.finish_reason === 'content_filter') out.refused = true;
      if (e.usage) {
        const cached = e.usage.prompt_tokens_details?.cached_tokens || 0;
        Object.assign(out.usage, { input: e.usage.prompt_tokens - cached, cacheRead: cached, output: e.usage.completion_tokens });
      }
      if (e.error) out.error = e.error.message;
    },
  }),
};
function take(usage, u = {}) {
  for (const [from, to] of [['input_tokens', 'input'], ['output_tokens', 'output'], ['cache_read_input_tokens', 'cacheRead'], ['cache_creation_input_tokens', 'cacheWrite']])
    if (Number.isFinite(u[from])) usage[to] = u[from];
}

export function createApi({ config, ledger, fetchImpl = fetch, now = Date.now }) {
  return {
    name: 'api',
    label: 'the API',
    enabled: () => !!config.api && config.monthlyCapUsd > 0,
    async ask({ system, prompt, images, tier = 'small', model, effort, onText, signal }) {
      if (!this.enabled()) throw new ProviderError('off', 'The API is off: it needs a key and a monthly cap.');
      const t = TIERS[tier], api = config.api;
      model ||= (tier === 'big' && api.bigModel) || api.model || t.api;
      const style = STYLES[api.style](api, { model, effort: effort || t.effort, system, prompt, images, maxTokens: t.maxTokens });
      // The worst this call could cost. It must fit under the cap before anything is sent.
      const guess = { input: 0, cacheRead: 0, cacheWrite: tokens(system) + tokens(prompt) + 1600 * (images?.length || 0), output: t.maxTokens };
      const worst = price(model, guess, api.prices);
      if (ledger.monthUsd() + worst > config.monthlyCapUsd) throw new ProviderError('cap', `The API cap of $${config.monthlyCapUsd} for this month is reached.`);
      const release = ledger.reserve(worst);
      const out = { text: '', model, usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, over: false, refused: false, error: null };
      let sent = false;
      try {
        const res = await fetchImpl(style.url, {
          method: 'POST',
          signal: AbortSignal.any([AbortSignal.timeout(config.callTimeoutMs), ...(signal ? [signal] : [])]),
          headers: { 'content-type': 'application/json', ...style.headers },
          body: JSON.stringify(style.body),
          redirect: 'error',
        });
        if (!res.ok) {
          const body = await res.json().catch(() => ({}));
          throw classify(body.error?.message || `HTTP ${res.status}`, { status: res.status, retryAfter: res.headers.get('retry-after'), now: now() });
        }
        sent = true;
        let rest = '';
        const decoder = new TextDecoder();
        for await (const chunk of res.body) {
          const lines = (rest + decoder.decode(chunk, { stream: true })).split('\n');
          rest = lines.pop();
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            let e = raw;
            if (raw !== '[DONE]') {
              try {
                e = JSON.parse(raw);
              } catch {
                continue;
              }
            }
            const before = out.text.length;
            style.read(e, out);
            if (out.error) throw classify(out.error, { now: now() });
            if (out.text.length > before) onText?.(out.text);
          }
        }
        if (!out.over) throw new ProviderError('busy', 'The API answer broke off.');
      } catch (e) {
        if (e instanceof ProviderError) throw e;
        throw classify(signal?.aborted ? 'Stopped' : `fetch failed (${e.name})`, { now: now() });
      } finally {
        release();
        // Charged even when it broke off: the tokens were spent. With no final count, assume the worst.
        if (sent) ledger.spent(price(model, out.over && out.usage.output ? out.usage : guess, api.prices));
      }
      if (out.refused) throw new ProviderError('refused', 'The model declined to answer that.');
      return { text: out.text, model: out.model, usage: out.usage };
    },
  };
}
