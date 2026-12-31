// The "projects" screen. This file is all the gateway loads at start: the engine (engine.mjs) comes in on the
// first request, so a gateway nobody is looking at stays inside its memory budget. See README.md.
import fs from 'node:fs';
import path from 'node:path';

export const listHarnesses = async (options) => (await import('./harnesses.mjs')).listHarnesses(options);

export function createProjects(deps) {
  let loading;
  const engine = () => (loading ??= import('./engine.mjs').then((m) => m.createProjects(deps)));
  const call = (name) => async (...args) => (await engine())[name](...args);
  const api = Object.fromEntries(['accounts', 'withAccount', 'runs', 'list', 'options', 'harnesses', 'start', 'move', 'job', 'setSessionConfig', 'resumeArgs', 'flagsOf', 'folderOfProject', 'loginStatus', 'pinAccount', 'codexTurn', 'configOf', 'cleanup', 'settled'].map((n) => [n, call(n)]));

  /** Every message passes here, so the engine is not loaded unless some session ever had a model chosen. */
  const has = (...files) => files.some((f) => fs.existsSync(path.join(deps.dir, f)));
  api.send = async (message) => (has('projects/resume.json', 'projects/runs', 'logins.json', 'plugins.json') ? (await engine()).send(message) : false);
  api.busy = async (session) => (has('projects/runs', 'projects/resume.json', 'logins.json') ? (await engine()).busy(session) : false);
  api.accountOf = async (session) => (has('logins.json') ? (await engine()).accountOf(session) : undefined);

  /** For server.mjs: give it its own body reader and wait parser. */
  api.routes = (helpers) => {
    const route = (name) => async (...args) => (await engine()).routes(helpers)[name](...args);
    return Object.fromEntries(['GET /v1/accounts', 'GET /v1/logins', 'POST /v1/logins', 'GET /v1/logins/adopt', 'POST /v1/logins/adopt', 'GET /v1/android', 'POST /v1/android', 'POST /v1/share', 'GET /v1/harnesses', 'GET /v1/projects', 'GET /v1/files', 'GET /v1/file', 'GET /v1/projects/options', 'POST /v1/projects/start', 'POST /v1/chat/fork',
      'POST /v1/projects/move', 'POST /v1/projects/cleanup', 'GET /v1/jobs', 'POST /v1/session/config'].map((n) => [n, route(n)]));
  };
  return api;
}
