// How much a session may do on its own, in each CLI's own flags. Only modes the tool really has.
const HEADLESS = 'In the background nothing can ask you, so those steps are skipped.';
const say = (id, name, says, flags) => ({ id, name, says, flags });

export const MODES = {
  claude: [
    say('plan', 'Plan first', 'Reads and makes a plan. Changes nothing until you press Build it.', ['--permission-mode', 'plan']),
    say('ask', 'Ask me', `Asks before it changes or runs anything. ${HEADLESS}`, ['--permission-mode', 'manual']),
    say('edits', 'Edits are fine', 'Changes files without asking; still asks before other things.', ['--permission-mode', 'acceptEdits']),
    say('full', 'Bypass permissions', 'Does anything without asking, including running commands.', ['--permission-mode', 'bypassPermissions']),
  ],
  codex: [
    say('ask', 'Ask me', 'May read but not change anything.', ['-c', 'sandbox_mode="read-only"']),
    say('edits', 'Edits are fine', 'Changes files in the project; no network.', ['-c', 'sandbox_mode="workspace-write"']),
    say('full', 'Bypass permissions', 'Does anything on this computer, with the network.', ['-c', 'sandbox_mode="danger-full-access"']),
  ],
  antigravity: [
    say('ask', 'Ask me', `Asks before it changes or runs anything. ${HEADLESS}`, ['--sandbox']),
    say('edits', 'Edits are fine', 'Changes files without asking.', ['--mode', 'accept-edits', '--sandbox']),
    say('full', 'Bypass permissions', 'Approves every tool request itself.', ['--dangerously-skip-permissions']),
  ],
  opencode: [
    say('ask', 'Ask me', `Follows your OpenCode permission settings. ${HEADLESS}`, []),
    say('full', 'Bypass permissions', 'Approves whatever your settings do not forbid.', ['--auto']),
  ],
};

export const publicModes = (harness) => (MODES[harness] || []).map(({ flags, ...m }) => m);
/** The mode used when none is chosen: never full access. */
export const defaultMode = (harness) => (harness === 'opencode' ? 'ask' : 'edits');
export const modeFlags = (harness, mode) => {
  const list = MODES[harness] || [];
  return (list.find((m) => m.id === mode) || list.find((m) => m.id === defaultMode(harness)))?.flags || [];
};
