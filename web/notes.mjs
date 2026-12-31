// Notes on a picture: click a place, write what is wrong there, and it goes with the message as a marked
// picture and numbered lines.
import { el, div, small, row, gap, button, modal } from './ui.mjs';

export const noteText = (pins) => pins.map((p, i) => i + 1 + '. ' + p.text.trim()).filter((l) => !/^\d+\. $/.test(l)).join('\n');

/** `done(pngBase64, text)`. */
export function notes(source, name, done) {
  const pins = [],
    strokes = [];
  let pen = false,
    line = null;
  const canvas = el('canvas', 'noteCanvas');
  const list = div('noteList');
  const image = new Image();
  image.alt = name;
  const paint = () => {
    const g = canvas.getContext('2d');
    g.drawImage(image, 0, 0, canvas.width, canvas.height);
    const r = Math.max(12, canvas.width / 60);
    g.strokeStyle = '#e86624';
    g.lineWidth = Math.max(3, canvas.width / 250);
    g.lineCap = g.lineJoin = 'round';
    for (const s of strokes) {
      g.beginPath();
      s.forEach((p, i) => (i ? g.lineTo(p.x, p.y) : g.moveTo(p.x, p.y)));
      g.stroke();
    }
    pins.forEach((p, i) => {
      g.fillStyle = '#e86624';
      g.beginPath();
      g.arc(p.x, p.y, r, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = '#fff';
      g.font = 'bold ' + Math.round(r * 1.2) + 'px sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(String(i + 1), p.x, p.y);
    });
  };
  const lines = () =>
    list.replaceChildren(
      ...pins.map((p, i) => {
        const input = el('input', 'search');
        input.value = p.text;
        input.placeholder = 'Note ' + (i + 1);
        input.setAttribute('aria-label', input.placeholder);
        input.oninput = () => (p.text = input.value);
        return row(small(String(i + 1)), input, button('×', () => (pins.splice(i, 1), lines(), paint()), '', 'Remove note'));
      }),
    );
  const dialog = modal(
    'Notes on ' + name,
    row(
      small('Click the picture where the note belongs.'),
      gap(),
      button('Draw', (e) => {
        pen = !pen;
        e.currentTarget.classList.toggle('on', pen);
        e.currentTarget.setAttribute('aria-pressed', pen);
      }),
      button('Undo line', () => (strokes.pop(), paint())),
    ),
    div('noteArea', canvas),
    list,
    row(
      gap(),
      button('Add to message', () => {
        done(canvas.toDataURL('image/png').split(',')[1], noteText(pins));
        dialog.close();
      }, 'pill'),
    ),
  );
  dialog.classList.add('noteDialog');
  image.onload = () => {
    const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight));
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
    paint();
  };
  image.onerror = () => list.replaceChildren(small('The picture could not be read. Close and try again.'));
  image.src = source;
  const at = (e) => {
    const box = canvas.getBoundingClientRect();
    return { x: ((e.clientX - box.left) / box.width) * canvas.width, y: ((e.clientY - box.top) / box.height) * canvas.height };
  };
  canvas.onpointerdown = (e) => {
    if (!pen || strokes.length >= 100) return;
    canvas.setPointerCapture(e.pointerId);
    strokes.push((line = [at(e)]));
  };
  canvas.onpointermove = (e) => {
    if (line) (line.push(at(e)), paint());
  };
  canvas.onpointerup = canvas.onpointercancel = () => (line = null);
  canvas.onclick = (e) => {
    if (pen || pins.length >= 20) return;
    pins.push({ ...at(e), text: '' });
    lines();
    paint();
    list.lastElementChild.querySelector('input').focus();
  };
}
