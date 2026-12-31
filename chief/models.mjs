// The one place for default model ids, prices and limits. The apps' model lists come from the CLIs (providers/harnesses.mjs).
// Ids and USD per million tokens from platform.claude.com/docs/en/about-claude/pricing, read 2026-12-29.
export const MODELS = {
  'claude-haiku-5-5': { input: 0.1, cacheWrite: 0.125, cacheRead: 0.01, output: 0.5 },
  'claude-sonnet-5-6': { input: 2, cacheWrite: 2.5, cacheRead: 0.1, output: 10 },
  'claude-opus-5-6': { input: 4, cacheWrite: 5, cacheRead: 0.2, output: 20 },
  'claude-opus-4-8': { input: 5, cacheWrite: 6.25, cacheRead: 0.5, output: 25 },
};
/** A model we cannot price is charged like the dearest one here, so the cap errs on the safe side. */
export const DEAREST = { input: 10, cacheWrite: 12.5, cacheRead: 1, output: 50 };

// What each harness uses when the owner picked nothing. null = the CLI's own default model.
export const TIERS = {
  small: { api: 'claude-haiku-5-5', claude: 'haiku', codex: null, antigravity: null, effort: 'low', maxTokens: 2000 },
  big: { api: 'claude-opus-5-6', claude: 'opus', codex: null, antigravity: null, effort: 'medium', maxTokens: 6000 },
};
export const ANTHROPIC = { url: 'https://api.anthropic.com/v1/messages', version: '2023-06-01', fallbackBeta: 'server-side-fallback-2026-07-01' };
// The order when one account is used up. 'api' is not here: the owner adds it to "order" themselves.
export const ORDER = ['claude', 'codex', 'antigravity'];

export const DEFAULTS = {
  packTokens: 6000,
  dailyTokens: 300_000,
  callTimeoutMs: 150_000,
  quietFrom: 23,
  quietTo: 9,
  maxNotesPerDay: 5,
  mediaBytes: 200 * 1024 * 1024,
};
