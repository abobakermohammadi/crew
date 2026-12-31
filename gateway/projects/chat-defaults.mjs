// Public agent IDs can change while the session keeps its saved account.
export function choicesByAgent(chats, sessions, harnessOf) {
  const choices = {};
  for (const session of sessions) {
    const tool = harnessOf(session.tool);
    if (!['claude', 'codex'].includes(tool)) continue;
    const key = session.sessionId || session.agentId;
    const choice = chats[tool + ':' + key] ?? chats[key];
    if (typeof choice === 'string') choices[tool + ':' + session.agentId] = choice;
  }
  return choices;
}
