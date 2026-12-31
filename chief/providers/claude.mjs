// The owner's Claude plan through the `claude` command, with no tools, settings, hooks or MCP servers.
// Flags follow the owner's Lee (labs/lee/engine/ask-claude.ts).
import { TIERS } from '../models.mjs';
import { imageBlocks } from './images.mjs';
import { classify, ProviderError } from './limits.mjs';
import { runLines } from './run.mjs';

export function claudeArgs(system, tier, { model, effort } = {}) {
  return ['-p', '--model', model || TIERS[tier].claude, '--effort', effort || TIERS[tier].effort, '--tools', '', '--strict-mcp-config',
    '--setting-sources', '', '--safe-mode', '--disable-slash-commands', '--no-session-persistence', '--permission-mode', 'dontAsk',
    '--system-prompt', system, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages'];
}

export function createClaude({ config, spawnImpl, now = Date.now }) {
  return {
    name: 'claude',
    label: 'Claude',
    async ask({ system, prompt, images, tier = 'small', model, effort, onText, signal }) {
      const content = [...imageBlocks(images), { type: 'text', text: prompt }];
      let result = null, streamed = '', rejected = null, warning = null;
      const { err } = await runLines({
        command: config.claudePath, args: claudeArgs(system, tier, { model, effort }), env: config.env, timeoutMs: config.callTimeoutMs, signal, spawnImpl,
        input: JSON.stringify({ type: 'user', message: { role: 'user', content } }) + '\n',
        onLine(e) {
          if (e.type === 'stream_event' && e.event?.delta?.type === 'text_delta') {
            streamed += e.event.delta.text;
            onText?.(streamed);
          } else if (e.type === 'rate_limit_event' && e.rate_limit_info) {
            const i = e.rate_limit_info;
            const until = i.resetsAt ? i.resetsAt * 1000 : undefined;
            if (i.status === 'rejected') rejected = { until, type: i.rateLimitType };
            else if (i.status === 'allowed_warning') warning = { until, type: i.rateLimitType, used: i.utilization };
            // A window at 90% or more counts as "about to run out" even while still allowed.
            for (const [type, w] of Object.entries(i.unifiedWindows || {})) if (w.utilization >= 0.9) warning = { type, until: w.resetsAt * 1000, used: w.utilization };
          } else if (e.type === 'result') result = e;
        },
      });
      const ok = result && !result.is_error && result.subtype === 'success' && typeof result.result === 'string';
      if (!ok) {
        const said = [result?.result, ...(result?.errors || []), err].filter((s) => typeof s === 'string' && s).join(' ');
        if (rejected) throw new ProviderError('limit', said || 'Claude limit reached', rejected.until);
        throw classify(said, { status: result?.api_error_status, now: now() });
      }
      const u = result.usage || {};
      return {
        text: result.result,
        model: Object.keys(result.modelUsage || {})[0] || TIERS[tier].claude,
        usage: { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0 },
        warning,
      };
    },
  };
}
