// Length-prefixed helper transport, shared with Windows.
export function pack(type, payload) {
  const head = Buffer.alloc(5);
  head.writeUInt32BE(payload.length + 1, 0);
  head[4] = type;
  return Buffer.concat([head, payload]);
}

export function unpacker(max, onFrame, onBad) {
  let chunks = [];
  let size = 0;
  let need = 0;
  return (data) => {
    chunks.push(data);
    size += data.length;
    for (;;) {
      if (!need) {
        if (size < 4) return;
        if (chunks[0].length < 4) chunks = [Buffer.concat(chunks)];
        need = chunks[0].readUInt32BE(0);
        if (need < 1 || need > max) return onBad();
      }
      if (size < need + 4) return;
      const all = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks);
      const rest = all.subarray(need + 4);
      const type = all[4];
      const body = all.subarray(5, need + 4);
      chunks = rest.length ? [rest] : [];
      size = rest.length;
      need = 0;
      onFrame(type, body);
    }
  };
}
