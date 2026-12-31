// Send it anything: captions first, then speech, then a few frames. Everything is deleted afterwards.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { cut, findTool, oneLine } from '../util.mjs';
import { checkUrl, fetchPublic, guardProxy } from './net.mjs';

const size = (dir) => fs.readdirSync(dir).reduce((n, f) => {
  try {
    return n + fs.statSync(path.join(dir, f)).size;
  } catch {
    return n;
  }
}, 0);

function run(command, args, { dir, cap, timeoutMs = 180_000, env }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { cwd: dir, env, stdio: ['ignore', 'pipe', 'ignore'], shell: false });
    let out = '';
    const fail = (message) => (child.kill('SIGKILL'), reject(new Error(message)));
    const timer = setTimeout(() => fail('That took too long.'), timeoutMs);
    const watch = setInterval(() => size(dir) > cap && fail('That is over the size limit.'), 300);
    const end = () => (clearTimeout(timer), clearInterval(watch));
    child.stdout.on('data', (d) => out.length < 4e6 && (out += d));
    child.on('error', (e) => (end(), reject(e)));
    child.on('close', (code) => {
      end();
      code === 0 ? resolve(out) : reject(new Error('I could not fetch that.'));
    });
  });
}

/** Subtitle files to plain lines, without timestamps or the repeats auto captions have. */
export function captionText(vtt) {
  const out = [];
  for (const raw of vtt.split('\n')) {
    const line = raw.replace(/<[^>]*>/g, '').trim();
    if (!line || /^(WEBVTT|Kind:|Language:|NOTE\b|\d+$)|-->/.test(line)) continue;
    if (line !== out.at(-1)) out.push(line);
  }
  return out.join(' ');
}

export function createMedia({ config, transcribe, tools, request, lookup }) {
  const find = (name) => (tools ? tools[name] || null : findTool(name, config.env));
  const env = () => ({ PATH: config.env.PATH, HOME: config.env.HOME, TMPDIR: config.env.TMPDIR });
  // Local files only, and only real media containers: a playlist file could name other files.
  const INPUT = ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'file,pipe'];

  async function frames(video, dir, seconds) {
    const ffmpeg = find('ffmpeg');
    if (!ffmpeg) return [];
    const every = Math.max(1, Math.floor((seconds || 60) / 6));
    await run(ffmpeg, [...INPUT, '-i', video, '-vf', `fps=1/${every},scale=640:-2`, '-frames:v', '6', path.join(dir, 'frame-%d.jpg')],
      { dir, cap: config.mediaBytes, env: env() }).catch(() => {});
    return fs.readdirSync(dir).filter((f) => /^frame-\d\.jpg$/.test(f)).sort().map((f) => path.join(dir, f));
  }

  async function speech(video, dir, step) {
    if (!transcribe) return '';
    let audio = video;
    const ffmpeg = find('ffmpeg');
    if (ffmpeg) {
      const out = path.join(dir, 'audio.m4a');
      await run(ffmpeg, [...INPUT, '-i', video, '-vn', '-t', '600', '-c:a', 'aac', out], { dir, cap: config.mediaBytes, env: env() })
        .then(() => (audio = out), () => {});
    }
    const text = await transcribe(audio).catch(() => '');
    if (text) step('Listened to it');
    return text;
  }

  async function link(url, dir, step) {
    const ytdlp = find('yt-dlp');
    if (!ytdlp) return page(url, step);
    const proxy = await guardProxy(lookup ? { lookup } : {});
    const base = ['--ignore-config', '--no-exec', '--no-playlist', '--no-cache-dir', '--no-warnings', '--no-progress', '--downloader', 'native', '--hls-prefer-native',
      '--proxy', proxy.url, '--max-filesize', String(config.mediaBytes), '-o', 'item.%(ext)s'];
    const opts = { dir, cap: config.mediaBytes, env: env() };
    try {
      let info;
      try {
        info = JSON.parse(await run(ytdlp, [...base, '--dump-single-json', '--skip-download', '--write-subs', '--write-auto-subs', '--sub-langs', 'en.*', '--sub-format', 'vtt', '--no-simulate', '--', url], opts));
      } catch {
        return await page(url, step);
      }
      const seconds = Math.round(info.duration || 0);
      const about = oneLine(`${info.title || ''} (by ${info.uploader || 'unknown'}). ${cut(info.description || '', 800)}`);
      const sub = fs.readdirSync(dir).find((f) => f.endsWith('.vtt'));
      let words = sub ? captionText(fs.readFileSync(path.join(dir, sub), 'utf8')) : '';
      let pictures = [];
      if (seconds && seconds <= 1800) {
        await run(ytdlp, [...base, '-f', 'b[height<=480]/w[height>=240]/w', '--', url], opts).catch(() => {});
        const video = fs.readdirSync(dir).find((f) => /^item\.(mp4|webm|mkv|mov|m4a)$/.test(f));
        if (video) {
          if (!words) words = await speech(path.join(dir, video), dir, step);
          pictures = await frames(path.join(dir, video), dir, seconds);
        }
      }
      const time = seconds ? ` (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')})` : '';
      step(pictures.length || words ? `Watched your video${time}` : `Read the video's description${time}`);
      return { source: 'video', text: `Title and description: ${about}\n\nWhat is said: ${words || '(nothing could be read)'}`, images: pictures };
    } finally {
      await proxy.close();
    }
  }

  async function page(url, step) {
    const html = await fetchPublic(url, { request, ...(lookup ? { lookup } : {}) });
    const text = oneLine(html.replace(/<(script|style|noscript|svg)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<[^>]+>/g, ' '));
    step('Read the page');
    return { source: 'web page', text: cut(text, 12000), images: [] };
  }

  return {
    /** {url} or {file, type: 'video'|'audio'|'image'} -> use({source, text, images}). The work folder is removed after `use`. */
    async with({ url, file, type }, step, use) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chief-media-'));
      try {
        if (url) return await use(await link(checkUrl(url).href, dir, step));
        if (fs.statSync(file).size > config.mediaBytes) throw new Error('That is over the size limit.');
        const ext = path.extname(file).toLowerCase().replace(/[^.a-z0-9]/g, '');
        if (/^\.(m3u8?|mpd|txt|ffconcat|concat|sdp|pls)$/.test(ext)) throw new Error('That is not a media file.');
        const local = path.join(dir, `item${ext}`);
        fs.copyFileSync(file, local);
        if (type === 'image') return await use({ source: 'photo', text: '(a photo)', images: [local] });
        const words = await speech(local, dir, step);
        const pictures = type === 'video' ? await frames(local, dir) : [];
        if (pictures.length) step('Looked at a few frames');
        return await use({ source: type === 'audio' ? 'voice note' : 'video', text: words || '(nothing could be read)', images: pictures });
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    },
  };
}
