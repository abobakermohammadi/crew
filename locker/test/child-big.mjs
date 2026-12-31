// Stores and fetches one large file in its own process, so its peak memory can be read.
import { createLocker } from '../locker.mjs';

const o = JSON.parse(process.argv[2]);
const locker = createLocker({ ...o.locker, gapMs: 0 });
const { id } = await locker.put(o.from, { kind: 'video', name: 'big.mp4' });
await locker.get(id, { to: o.to });
console.log(JSON.stringify({ peakMb: process.resourceUsage().maxRSS / 1024 }));
