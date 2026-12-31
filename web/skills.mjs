// Skills page in Settings: shows skills on this computer per tool (Claude, Codex, OpenCode, Antigravity),
// lets the owner preview the full text and destinations before adding from the catalog, and removes only
// unchanged skills that Crew added. A skill's text is always shown as plain foreign text.
import { el, div, small, row, gap, button, modal, notice, alone } from './ui.mjs';
import { fetched } from './fetched.mjs';

export function skills({ get, post, redraw, demo, demoState }) {
  let query = '';
  let loadingId = null;
  let busyKey = null;

  const page = fetched(
    async () => (demo ? demoState.data : get('skills')),
    redraw,
  );

  const openPreview = async (item) => {
    if (loadingId) return;
    loadingId = item.id;
    redraw();
    try {
      const preview = demo ? demoState.preview(item) : await get('skills/preview', { id: item.id });
      showPreviewModal(preview);
    } catch (e) {
      notice(e.message || 'Could not load that skill.');
    } finally {
      loadingId = null;
      redraw();
    }
  };

  const showPreviewModal = (preview) => {
    const selected = new Set(
      preview.destinations
        .filter((dest) => !dest.exists)
        .map((dest) => dest.id),
    );
    let adding = false;
    let dlg;

    const addBtn = button('Add skill', async () => {
      if (adding || !selected.size) return;
      adding = true;
      addBtn.disabled = true;
      addBtn.textContent = 'Adding…';
      try {
        const shown = preview.files.map((f) => ({ path: f.path, sha256: f.sha256 }));
        const tools = [...selected];
        const next = demo
          ? demoState.add(preview, tools)
          : await post('skills', { action: 'add', id: preview.id, tools, shown });
        page.set(next);
        dlg.close();
        notice(`Added ${preview.title || preview.name}.`);
      } catch (e) {
        notice(e.message || 'Could not add that skill.');
        adding = false;
        addBtn.disabled = !selected.size;
        addBtn.textContent = 'Add skill';
      }
    }, 'pill');

    const syncBtn = () => {
      addBtn.disabled = adding || selected.size === 0;
    };
    syncBtn();

    const destRows = div(
      'skillDests',
      preview.destinations.map((dest) => {
        const box = el('input');
        box.type = 'checkbox';
        box.checked = selected.has(dest.id);
        box.disabled = dest.exists;
        box.onchange = () => {
          if (box.checked) selected.add(dest.id);
          else selected.delete(dest.id);
          syncBtn();
        };
        return el(
          'label',
          'skillDest row',
          box,
          el('strong', '', dest.name),
          el('span', 'muted address grow', dest.target),
          dest.exists ? small('Already there') : null,
        );
      }),
    );

    const fileNodes = preview.files.map((f) =>
      div(
        'skillFile',
        row(
          el('strong', 'address', f.path),
          gap(),
          f.script ? el('span', 'warnText', 'Script') : null,
          small(`${f.size} B`),
        ),
        el('pre', 'skillText', f.text),
      ),
    );

    dlg = modal(
      `Add ${preview.title || preview.name}`,
      div(
        'skillPreviewBody',
        el('p', 'muted', preview.summary),
        el('div', 'muted address', `${preview.author} · ${preview.license} · ${preview.repository} (${preview.commit.slice(0, 7)})`),
        el('h4', '', 'Where it goes'),
        destRows,
        el('h4', '', 'Full text of this skill'),
        ...fileNodes,
        row(gap(), button('Cancel', () => dlg.close(), 'muted'), addBtn),
      ),
    );
    dlg.classList.add('skillPreview');
  };

  const removeSkill = async (tool, skill) => {
    const key = `${tool.id}:${skill.name}`;
    if (busyKey === key) return;
    if (!confirm(`Remove ${skill.name} from ${tool.name}?`)) return;
    busyKey = key;
    redraw();
    try {
      const next = demo
        ? demoState.remove(skill.name, tool.id)
        : await post('skills', { action: 'remove', id: skill.id, tool: tool.id });
      page.set(next);
      notice(`Removed ${skill.name} from ${tool.name}.`);
    } catch (e) {
      notice(e.message || 'Could not remove that skill.');
    } finally {
      busyKey = null;
      redraw();
    }
  };

  return () => {
    if (!demo && !alone) {
      return [
        el('p', 'muted', 'Manage skills in Crew on the computer where your tools run.'),
      ];
    }

    const search = el('input', 'search filter');
    search.value = query;
    search.placeholder = 'Filter skills';
    search.setAttribute('aria-label', search.placeholder);
    search.oninput = () => {
      query = search.value;
      redraw(true);
    };

    const q = query.trim().toLowerCase();
    const match = (...parts) => !q || parts.join(' ').toLowerCase().includes(q);

    const body = page.view((data) => {
      const tools = data.tools || [];
      const catalog = (data.catalog || []).filter((c) => match(c.name, c.title, c.summary, c.author, c.repository));
      const links = (data.links || []).filter((l) => match(l.name, l.summary, l.author));

      const toolSections = tools.map((t) => {
        const list = (t.skills || []).filter((s) => match(s.name, s.summary, t.name));
        if (q && !list.length) return null;
        return div(
          'skillTool',
          row(el('strong', '', t.name), gap(), small(t.folder)),
          list.length
            ? list.map((s) =>
                div(
                  'card skillCard',
                  row(
                    div(
                      'grow',
                      el('strong', 'clip', s.name),
                      s.summary ? el('div', 'muted', s.summary) : null,
                      s.addedByCrew ? small('Added by Crew') : null,
                    ),
                    s.removable
                      ? button(
                          busyKey === `${t.id}:${s.name}` ? 'Removing…' : 'Remove',
                          () => removeSkill(t, s),
                          'muted',
                        )
                      : null,
                  ),
                ),
              )
            : small('No skills in this tool yet.'),
        );
      });

      const catalogCards = catalog.map((c) => {
        const allIn = (c.installedTools || []).length >= tools.length && tools.length > 0;
        const inNames = tools
          .filter((t) => (c.installedTools || []).includes(t.id))
          .map((t) => t.name);
        return div(
          'card skillCard',
          row(
            div(
              'grow',
              el('strong', '', c.title || c.name),
              el('div', 'muted', c.summary),
              el('div', 'muted address', `${c.author} · ${c.license} · ${c.repository}`),
              inNames.length ? small(`In ${inNames.join(', ')}`) : null,
            ),
            allIn
              ? small('Added everywhere')
              : button(
                  loadingId === c.id ? 'Loading…' : 'Add',
                  () => openPreview(c),
                  'on',
                ),
          ),
        );
      });

      const linkRows = links.length
        ? [
            el('h4', '', 'More from Anthropic (links only)'),
            small('Crew opens these on GitHub and does not download them.'),
            ...links.map((l) =>
              div(
                'card skillCard',
                row(
                  div('grow', el('strong', '', l.name), el('div', 'muted', l.summary)),
                  button('Open on GitHub', () => window.open(l.url, '_blank', 'noopener'), 'muted'),
                ),
              ),
            ),
          ]
        : [];

      return [
        el('h4', '', 'On this computer'),
        ...toolSections,
        el('h4', '', 'Good skills to add'),
        ...(catalogCards.length ? catalogCards : [small('No catalog skills match your filter.')]),
        ...linkRows,
      ];
    });

    return [search, ...body];
  };
}
