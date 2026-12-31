// The owner's Antigravity plan through `agy`. Each call carries agy's own preamble (about 28k tokens measured).
// It has no "no tools" switch, so it gets deny rules, plan mode and the
// sandbox, AND it is never given outside text (see `strict` and `bare` in providers/index.mjs).
import { classify } from './limits.mjs';
import { runLines } from './run.mjs';

const DENY = ['command(*)', 'read_file(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'mcp(*)', 'unsandboxed(*)'];
export function agyArgs(model, effort) {
  return ['--input-format', 'stream-json', '--output-format', 'stream-json', '--mode', 'plan', '--sandbox',
    '--settings', JSON.stringify({ permissions: { allow: [], deny: DENY }, allowNonWorkspaceAccess: false }),
    ...(model ? ['--model', model] : []), ...(effort ? ['--effort', effort] : []), '--print-timeout', '150s', '--print='];
}

export function createAgy({ config, spawnImpl, now = Date.now }) {
  return {
    name: 'antigravity',
    label: 'Antigravity',
    strict: false,
    async ask({ system, prompt, model, effort, onText, signal }) {
      let result = null;
      const { err, code } = await runLines({
        command: config.agyPath, args: agyArgs(model, effort), env: config.env, timeoutMs: config.callTimeoutMs, signal, spawnImpl,
        input: JSON.stringify({ event: 'user', message: { role: 'user', content: `${system}\n\n---\n\n${prompt}` } }) + '\n',
        onLine(e) {
          if (e.event === 'result') result = e.result;
        },
      });
      if (!result?.response || /^error$/i.test(result.status || '')) throw classify(result?.error || err || `agy ended with ${code}`, { now: now() });
      onText?.(result.response);
      const u = result.usage || {};
      return {
        text: result.response.trim(),
        model: model || 'antigravity default',
        usage: { input: u.input_tokens || 0, output: (u.output_tokens || 0) + (u.thinking_tokens || 0), cacheRead: u.cache_read_tokens || 0, cacheWrite: 0 },
      };
    },
  };
}
