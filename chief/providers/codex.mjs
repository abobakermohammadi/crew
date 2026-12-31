// The owner's Codex plan through `codex exec`. The user config is ignored on purpose: it allows everything.
import { TIERS } from '../models.mjs';
import { classify } from './limits.mjs';
import { runLines } from './run.mjs';

const OFF = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'computer_use', 'image_generation', 'hooks', 'multi_agent', 'memories', 'tool_suggest', 'view_image'];

export function codexArgs(model, images = [], effort = 'low') {
  return ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules', '--sandbox', 'read-only',
    ...OFF.flatMap((f) => ['--disable', f]), '-c', 'web_search="disabled"', '-c', `model_reasoning_effort="${String(effort).replace(/[^a-z]/g, '')}"`,
    ...(model ? ['--model', model] : []), ...images.map((f) => `--image=${f}`), '-'];
}

export function createCodex({ config, spawnImpl, now = Date.now }) {
  return {
    name: 'codex',
    label: 'Codex',
    async ask({ system, prompt, images, tier = 'small', model, effort, onText, signal }) {
      let text = '', usage = null, failure = '';
      const { err, code } = await runLines({
        command: config.codexPath, args: codexArgs(model, images, effort || TIERS[tier].effort), env: config.env, timeoutMs: config.callTimeoutMs, signal, spawnImpl,
        input: `${system}\n\n---\n\n${prompt}`,
        onLine(e) {
          if (e.type === 'item.completed' && e.item?.type === 'agent_message') {
            text = e.item.text || '';
            onText?.(text);
          }
          else if (e.type === 'turn.completed') usage = e.usage || {};
          else if (e.type === 'turn.failed') failure = e.error?.message || failure;
          else if (e.type === 'error') failure ||= e.message || '';
        },
      });
      // A finished turn with words is an answer, even if something was retried on the way.
      if (!usage || !text) throw classify(failure || err || `codex ended with ${code}`, { now: now() });
      const cached = usage.cached_input_tokens || 0;
      return {
        text,
        model: model || 'codex default',
        usage: { input: Math.max(0, (usage.input_tokens || 0) - cached), output: usage.output_tokens || 0, cacheRead: cached, cacheWrite: 0 },
      };
    },
  };
}
