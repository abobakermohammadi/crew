import fs from 'node:fs';
import path from 'node:path';

const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
export const imageBlocks = (files = []) => files.map((f) => ({
  type: 'image',
  source: { type: 'base64', media_type: TYPES[path.extname(f).toLowerCase()] || 'image/jpeg', data: fs.readFileSync(f).toString('base64') },
}));
