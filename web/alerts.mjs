// Windows notifications for "needs you" and "finished" (as on the Mac: Notifications.swift). No request text
// leaves the app: only the chat's name.

/** What is new between two reads, at most one per chat; needing an answer beats having finished. */
export function news(before, after) {
  // The first read after a start is not news.
  if (!before?.agents?.length) return [];
  const waiting = (s) => new Set([...s.agents.filter((a) => !a.parentId && a.state === 'waiting').map((a) => a.id), ...(s.approvals || []).map((a) => a.agentId || a.id)]);
  const old = new Map(before.agents.map((a) => [a.id, a]));
  const asked = waiting(before),
    asking = waiting(after);
  return after.agents.flatMap((a) => {
    if (a.parentId || a.archived) return [];
    if (asking.has(a.id)) return asked.has(a.id) ? [] : [{ chat: a.id, title: a.title, kind: 'needs' }];
    return old.get(a.id)?.state === 'working' && a.state !== 'working' ? [{ chat: a.id, title: a.title, kind: 'finished' }] : [];
  });
}

export function tell(list, prefs, open, openChat) {
  if (globalThis.Notification?.permission !== 'granted') return;
  for (const n of list) {
    if (!prefs[n.kind === 'needs' ? 'tellNeeds' : 'tellDone'] || (!document.hidden && document.hasFocus() && open === n.chat)) continue;
    // The same tag replaces the chat's earlier note.
    const note = new Notification(n.title || 'Crew', { body: n.kind === 'needs' ? 'Needs your answer' : 'Finished', tag: 'crew.' + n.chat, icon: '/Crew.ico' });
    note.onclick = () => {
      window.focus();
      openChat(n.chat);
      note.close();
    };
  }
}
