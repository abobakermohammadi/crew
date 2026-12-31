import { spawn } from 'node:child_process';
export const browserSpawn = (_session, command, args, options) => spawn(command, args, options.cwd ? { ...options, env: { ...(options.env ?? process.env), PWD: options.cwd } } : options);
