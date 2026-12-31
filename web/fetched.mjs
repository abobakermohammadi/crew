// One thing read from the Mac: loading, the error in plain words with Try again, else the data.
import { div, small, button } from './ui.mjs';

export function fetched(load, redraw) {
  let data, error, running;
  const read = () => {
    if (running) return;
    error = null;
    running = load()
      .then((v) => (data = v), (e) => (error = e.message || 'That did not work.'))
      .finally(() => {
        running = null;
        redraw();
      });
  };
  return {
    set: (v) => ((data = v), (error = null), redraw()),
    again: read,
    forget: () => (data = error = undefined),
    /** `draw(data)` once it is here. */
    view(draw) {
      if (data === undefined && !error) read();
      return [
        error ? div('lost', small(error), button('Try again', () => (read(), redraw()), 'on')) : null,
        data !== undefined ? draw(data) : error ? null : small('Loading…'),
      ].flat(Infinity).filter(Boolean);
    },
  };
}
