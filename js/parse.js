// The model answers in tagged lines (see PROMPT in gemini.js) so the
// translation can be shown while it is still being written.

export function parseNote(raw) {
  const out = { lang: null, pairs: [], slang: [] };
  if (/^L\|none\b/m.test(raw)) return { ...out, lang: 'none' };
  for (const line of raw.split('\n')) {
    const tag = line.slice(0, 2);
    const body = line.slice(2).trim();
    if (tag === 'L|') {
      if (/^[a-z]{2,3}(-[a-z]+)?$/i.test(body)) out.lang = body;
    } else if (tag === 'O|') {
      if (body) out.pairs.push({ o: body, t: '' });
    } else if (tag === 'T|') {
      const last = out.pairs.at(-1);
      if (last && !last.t) last.t = body;
      else if (body) out.pairs.push({ o: '', t: body });
    } else if (tag === 'N|') {
      const cut = body.indexOf('|');
      if (cut > 0 && cut < body.length - 1) {
        out.slang.push({ term: body.slice(0, cut).trim(), means: body.slice(cut + 1).trim() });
      }
    }
  }
  return out;
}

// Splits a byte stream of server-sent events into parsed JSON payloads.
export async function* readEvents(body) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      buffer += done ? '\n' : value;
      let cut;
      while ((cut = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, cut).trim();
        buffer = buffer.slice(cut + 1);
        if (line.startsWith('data:')) {
          const data = line.slice(5).trim();
          if (data && data !== '[DONE]') yield JSON.parse(data);
        }
      }
      if (done) return;
    }
  } finally {
    reader.cancel().catch(() => {});
  }
}
