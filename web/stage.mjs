export const tint = h => h === 'claude' ? '#D97757' :
  ['antigravity', 'gemini', 'google'].includes(h) ? '#5B9BF0' : '#F2F0EB';

export function updateTasks(previous, changes) {
  const tasks = new Map(previous);
  for (const task of changes ?? []) tasks.set(task.id, task.member);
  return tasks;
}

export function links(cards, tasks, members) {
  const crew = new Set(members.filter(m => m.role !== 'owner').map(m => m.id));
  return cards.filter(c => ['now', 'check'].includes(c.column)).flatMap(c =>
    [...new Set((c.taskIds ?? []).map(id => tasks.get(id)))]
      .filter(id => crew.has(id)).map(id => [id, c.id]));
}

export function speech(messages, members, now) {
  return messages.findLast(m => m.kind !== 'system' && m.at <= now && now - m.at < 6000 &&
    members.some(x => x.role !== 'owner' && x.id === m.from));
}

let observer, frame, timer;
export function capture(main) {
  observer?.disconnect();
  cancelAnimationFrame(frame);
  clearTimeout(timer);
  const pane = main.querySelector('.board');
  if (!pane) return;
  return { top: pane.scrollTop, left: pane.scrollLeft,
    cards: new Map([...pane.querySelectorAll('[data-wish]')].map(c => [c.dataset.wish, c.getBoundingClientRect()])) };
}

export function mount(pane, before, pairs, said) {
  if (!pane) return;
  pane.scrollTop = before?.top || 0;
  pane.scrollLeft = before?.left || 0;
  const stage = pane.querySelector('.stage');
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  stage.prepend(svg);
  const crew = new Map([...stage.querySelectorAll('[data-person]')].map(m => [m.dataset.person, m]));
  const cards = new Map([...stage.querySelectorAll('[data-wish]')].map(c => [c.dataset.wish, c]));
  const bubble = stage.querySelector('.said');
  if (bubble) timer = setTimeout(() => bubble.remove(), Math.max(0, said.at + 6000 - Date.now()));
  const lines = pairs.map(([member, card]) => {
    const from = crew.get(member);
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('stroke', from.style.color);
    svg.append(path);
    return { path, from, to: cards.get(card) };
  });
  const scale = stage.getBoundingClientRect().width / stage.offsetWidth || 1;
  const moving = [];
  if (before && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
    for (const [key, card] of cards) {
      const first = before.cards.get(key);
      if (!first) continue;
      const last = card.getBoundingClientRect();
      const x = (first.left - last.left) / scale, y = (first.top - last.top) / scale;
      if (x || y) moving.push(card.animate([{ transform: `translate(${x}px,${y}px)` }, { transform: 'none' }],
        { duration: 500, easing: 'ease-in-out' }));
    }
  }
  function draw() {
    const box = stage.getBoundingClientRect();
    svg.setAttribute('viewBox', `0 0 ${box.width} ${box.height}`);
    for (const {path, from, to} of lines) {
      const a = from.getBoundingClientRect(), b = to.getBoundingClientRect();
      const x = a.left + a.width / 2 - box.left, y = a.bottom - box.top;
      const u = b.left + b.width / 2 - box.left, v = b.top - box.top;
      const mid = (y + v) / 2;
      path.setAttribute('d', `M${x} ${y} C${x} ${mid} ${u} ${mid} ${u} ${v}`);
    }
  }
  observer = new ResizeObserver(draw);
  observer.observe(stage);
  function tick() {
    draw();
    if (moving.some(a => a.playState === 'running')) frame = requestAnimationFrame(tick);
  }
  tick();
}
