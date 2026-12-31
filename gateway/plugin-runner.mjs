// The same room runner and account selection. Only the spawn of an eligible
// agent receives flags. Never change a sandbox profile or a test command.
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { createRunner } from '../rooms/runner.mjs';
import { defaultResolver } from './projects/cli.mjs';

export function pluginRunner(config, projects, plugins) {
  const {dir,env} = config;
  const resolve = defaultResolver(config);
  const current = new AsyncLocalStorage();
  const runner = createRunner({
    dir:path.join(dir,'rooms'), env, withAccount:(id,start) => projects.withAccount(id,start),
    claudePath:resolve('claude')?.cmd || 'claude', codexPath:resolve('codex')?.cmd || 'codex', agyPath:resolve('agy')?.cmd || 'agy',
    spawnImpl(command,args,opts) {
      const input = current.getStore();
      return spawn(command,input ? plugins()?.room(input,args) ?? args : args,opts);
    },
  });
  return {...runner,run:input => current.run(input,() => runner.run(input))};
}
