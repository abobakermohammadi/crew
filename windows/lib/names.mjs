// What to call things: the project a worktree belongs to, and a model.
import fs from 'node:fs';
import path from 'node:path';

/** Model id -> the name the harness lists give it, as far as they have been read. */
export const modelNames = new Map();

export function formatModel(id) {
  const s = String(id).replace(/^.*\//, '').replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  const claude = /^claude-([a-z]+)-(\d+)(?:-(\d+))?/.exec(s);
  if (claude) return `${claude[1][0].toUpperCase()}${claude[1].slice(1)} ${claude[2]}${claude[3] ? `.${claude[3]}` : ''}`;
  const gpt = /^gpt-([\d.]+)(?:-(.+))?/.exec(s);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${gpt[2].split('-').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')}` : ''}`;
  // Claude Code's own aliases.
  if (/^(opus|sonnet|haiku|fable)$/.test(s)) return s[0].toUpperCase() + s.slice(1);
  return s.slice(0, 40);
}

/** The name the harness list has for it, else the id made readable. */
export const modelName = (id) => modelNames.get(id) || formatModel(id);

/**
 * (cwd, project) -> the project a folder Crew made a worktree in belongs to, else undefined.
 * Known from where Crew puts worktrees (<repo>_<hash>/<branch>) and from its record of the ones made
 * elsewhere. `project` is matched against their folder names, for a chat that gives no folder.
 */
export function createProjectNames({ home, dir }) {
  const root = path.join(home, '.crew', 'worktrees') + path.sep;
  const record = dir && path.join(dir, 'projects', 'worktrees.json');
  // Rooms' own work copies (<room>/wt/r1-t1): never a project of their own.
  const rooms = dir && path.join(dir, 'rooms') + path.sep;
  const owners = new Map(); // worktree folder -> repo name
  let byLeaf = new Map();
  let read = 0;

  function owner(tree) {
    let name = owners.get(tree);
    if (name) return name;
    try {
      // "gitdir: <repo>/.git/worktrees/<name>" names the repo exactly.
      name = /^gitdir:\s*(.+)\/\.git\/worktrees\//.exec(fs.readFileSync(path.join(tree, '.git'), 'utf8'))?.[1];
      name &&= path.basename(name);
    } catch {}
    if (!name && tree.startsWith(root)) name = /^(.+)-[0-9a-f]{8}$/.exec(tree.slice(root.length).split(path.sep)[0])?.[1];
    if (name) owners.set(tree, name);
    return name;
  }

  let trees = [];
  function refresh() {
    let mtime = 0;
    try {
      mtime = fs.statSync(record).mtimeMs;
    } catch {}
    if (mtime === read) return;
    read = mtime;
    try {
      trees = Object.keys(JSON.parse(fs.readFileSync(record, 'utf8')));
    } catch {
      trees = [];
    }
    byLeaf = new Map(trees.map((t) => [path.basename(t), t]));
  }

  return (cwd, project) => {
    refresh();
    if (typeof cwd === 'string' && cwd) {
      if (rooms && cwd.startsWith(rooms)) {
        const [id, kind, leaf] = cwd.slice(rooms.length).split(path.sep);
        return (kind === 'wt' && leaf && owner([rooms + id, kind, leaf].join(path.sep))) || 'Rooms';
      }
      if (cwd.startsWith(root)) {
        const [repo, leaf] = cwd.slice(root.length).split(path.sep);
        return repo && leaf ? owner(root + repo + path.sep + leaf) : 'no folder';
      }
      const tree = trees.find((t) => cwd === t || cwd.startsWith(t + path.sep));
      return tree && owner(tree);
    }
    const tree = byLeaf.get(project);
    if (tree) return owner(tree);
    return /^r\d+-t\d+(\.broken-\d+)?$/.test(project) ? 'Rooms' : undefined;
  };
}
