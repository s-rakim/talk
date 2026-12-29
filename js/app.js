import { audioType, canPlayNow, decode, forUpload, packVoice, StreamPlayer, unlock } from './audio.js';
import { checkKey, FalaError, speak, SPEECH_RATE, translateNote } from './gemini.js';
import { Glass } from './glass.js';
import { joinSentences, LANGUAGES, matchLanguage, same, shortName } from './languages.js';
import { closeSources, Interpreter, openSources, retell } from './live.js';
import { native } from './native.js';
import { base64ToBytes, bytesToBase64, encodeWav, peaksOf, toFloat } from './pcm.js';
import { Reply } from './reply.js';
import { clearNotes, deleteNote, fixedVoice, loadNotes, saveNote, settings } from './store.js';

const $ = (id) => document.getElementById(id);
const VOICES = ['Orus', 'Puck', 'Charon', 'Fenrir', 'Kore', 'Leda', 'Aoede', 'Zephyr'];
const said = (note) => joinSentences(note.pairs.map((p) => p.t), note.to);
const heard = (note) => joinSentences(note.pairs.map((p) => p.o), note.lang);
const route = (from, to) => `${shortName(from)} to ${shortName(to)}`;
const clock = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const icon = (name) => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><use href="#i-${name}"/></svg>`;

let glass = null;
try {
  glass = new Glass($('promenade'));
} catch (err) {
  console.warn(err);
  document.documentElement.classList.add('no-webgl');
}
const setLevel = (v) => {
  glass?.setLevel(v);
  document.body.style.setProperty('--level', v.toFixed(3));
};

function setMode(mode) {
  document.body.dataset.mode = mode;
  glass?.wake(700);
}

/* Toast */

let toastTimer;
function toast(text, action, onAction) {
  const el = $('toast');
  el.textContent = text;
  if (action) {
    const b = document.createElement('button');
    b.textContent = action;
    b.onclick = () => {
      el.classList.remove('on');
      onAction();
    };
    el.append(b);
  }
  el.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('on'), action ? 7000 : 4500);
}

/* Notes */

const views = new Map();
const notes = new Map();
const persist = (note) => saveNote(note).catch((err) => console.warn('Not saved', err));

function refreshEmpty() {
  $('empty').hidden = notes.size > 0 || document.body.dataset.mode === 'live';
}

// Cards dissolve before they slide under the glass controls.
function fadeEdges() {
  const top = document.querySelector('.bar').getBoundingClientRect().bottom - 10;
  const end = document.querySelector('.dock').getBoundingClientRect().top + 6;
  for (const card of document.querySelectorAll('main .card')) {
    const r = card.getBoundingClientRect();
    const over = Math.max(0, top - r.top);
    const under = Math.max(0, r.bottom - end);
    card.classList.toggle('fading', over + under > 0 && r.height > 0);
    if (!(over + under)) continue;
    card.style.setProperty('--cut-top', `${over}px`);
    card.style.setProperty('--soft-top', `${Math.min(34, over)}px`);
    card.style.setProperty('--cut-end', `${under}px`);
    card.style.setProperty('--soft-end', `${Math.min(34, under)}px`);
  }
}
$('scroll').addEventListener('scroll', fadeEdges, { passive: true });
addEventListener('resize', fadeEdges);
new ResizeObserver(fadeEdges).observe($('thread'));
new ResizeObserver(fadeEdges).observe($('live'));

function atBottom() {
  const s = $('scroll');
  return s.scrollHeight - s.scrollTop - s.clientHeight < 160;
}
function toBottom() {
  const s = $('scroll');
  s.scrollTop = s.scrollHeight;
}

class NoteView {
  constructor(note) {
    this.note = note;
    this.side = 'voice';
    const el = (this.el = document.createElement('article'));
    el.className = 'card note';
    el.innerHTML = `
      <div class="meta"><span class="way"></span><time></time></div>
      <p class="said" dir="auto" hidden></p>
      <div class="turns" hidden></div>
      <p class="status" role="status" hidden></p>
      <div class="player" hidden>
        <button class="play"></button>
        <div class="wave"><svg preserveAspectRatio="none" aria-hidden="true"></svg><input type="range" min="0" max="1" step="0.001" value="0" aria-label="Position"></div>
        <span class="clock"></span>
        <div class="sides">
          <fieldset class="seg" style="border:0;margin:0"><legend hidden>Which recording</legend></fieldset>
          <button class="speed" aria-label="Playback speed">1×</button>
        </div>
      </div>
      <details hidden><summary></summary><p dir="auto"></p><dl class="slang"></dl></details>
      <div class="tools" hidden></div>`;
    const q = (s) => el.querySelector(s);
    Object.assign(this, {
      way: q('.way'), said: q('.said'), turns: q('.turns'), status: q('.status'), player: q('.player'), play: q('.play'),
      wave: q('.wave svg'), seek: q('.wave input'), clock: q('.clock'), seg: q('.seg'), speed: q('.speed'),
      details: q('details'), tools: q('.tools'),
    });
    const time = q('time');
    const at = new Date(note.at);
    time.dateTime = at.toISOString();
    time.textContent = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

    this.play.onclick = () => player.toggle(this);
    this.speed.onclick = () => {
      this.speed.textContent = `${player.nextSpeed()}×`;
    };
    this.seek.oninput = () => player.seek(this, Number(this.seek.value));
    this.seg.onchange = (e) => {
      this.side = e.target.value;
      player.stop();
      this.paintPlayer();
    };
    this.paint();
  }

  get track() {
    return this.side === 'voice' ? this.note.voice : this.note.original;
  }

  paint() {
    const { note } = this;
    this.el.classList.toggle('mine', !!note.mine);
    this.way.textContent =
      note.kind === 'live' ? 'Live conversation'
      : note.lang ? route(note.lang, note.to) : 'Voice note';

    const text = said(note);
    if (note.kind === 'live') {
      this.turns.hidden = false;
      this.turns.replaceChildren(...note.pairs.map(turnElement));
    } else {
      this.said.hidden = !text;
      this.said.lang = note.to ?? '';
      if (this.said.textContent !== text) this.said.textContent = text;
    }

    const status = note.error || note.step || note.remark || '';
    this.status.hidden = !status;
    this.status.textContent = status;
    this.status.className = `status ${note.error ? 'bad' : note.step ? 'busy' : ''}`;

    const spoken = heard(note);
    this.details.hidden = note.kind === 'live' || !spoken || !note.done;
    if (!this.details.hidden) {
      this.details.querySelector('summary').textContent = `${shortName(note.lang)} transcript`;
      const p = this.details.querySelector('p');
      p.textContent = spoken;
      p.lang = note.lang;
      this.details.querySelector('dl').replaceChildren(...note.slang.map(({ term, means }) => {
        const row = document.createElement('div');
        const dt = document.createElement('dt');
        const dd = document.createElement('dd');
        dt.textContent = `${term}: `;
        dd.textContent = means;
        row.append(dt, dd);
        return row;
      }));
    }
    this.paintPlayer();
    this.paintTools();
  }

  paintPlayer() {
    const { note } = this;
    this.player.hidden = note.kind === 'live' || !(note.done || note.streaming);
    if (this.player.hidden) return;

    const both = note.original?.peaks && note.lang;
    this.seg.hidden = !both;
    if (both && this.seg.dataset.lang !== note.lang) {
      this.seg.dataset.lang = note.lang;
      this.seg.querySelectorAll('label').forEach((l) => l.remove());
      for (const [side, lang] of [['voice', note.to], ['original', note.lang]]) {
        const label = document.createElement('label');
        label.innerHTML = `<input type="radio" name="side-${note.id}" value="${side}"><span>${shortName(lang)}</span>`;
        label.firstChild.checked = side === this.side;
        this.seg.append(label);
      }
    }

    const on = player.view === this && player.playing;
    if (this.play.dataset.on !== String(on)) {
      this.play.dataset.on = on;
      this.play.innerHTML = icon(on ? 'pause' : 'play');
    }
    this.play.setAttribute('aria-label', on ? 'Pause' : 'Play');
    this.speed.textContent = `${player.speed}×`;

    const track = this.track;
    const peaks = track?.peaks ?? new Array(56).fill(0.12);
    if (this.drawn !== peaks) {
      this.drawn = peaks;
      this.wave.setAttribute('viewBox', `0 0 ${peaks.length * 4} 34`);
      this.wave.innerHTML = peaks.map((v, i) => {
        const h = Math.max(3, v * 34);
        return `<rect x="${i * 4 + 0.75}" y="${(34 - h) / 2}" width="2.5" height="${h}" rx="1.25"/>`;
      }).join('');
      this.lit = -1;
    }
    this.progress(player.view === this ? player.fraction : 0);
  }

  progress(fraction) {
    const bars = this.wave.children;
    const lit = Math.round(fraction * bars.length);
    if (lit !== this.lit) {
      for (let i = 0; i < bars.length; i++) bars[i].classList.toggle('on', i < lit);
      this.lit = lit;
    }
    this.seek.disabled = !this.track;
    this.seek.value = fraction;
    const length = this.track?.duration;
    this.seek.setAttribute('aria-valuetext', length ? `${clock(fraction * length)} of ${clock(length)}` : 'Not ready');
    this.clock.textContent = length ? clock(fraction ? fraction * length : length) : '';
  }

  paintTools() {
    const { note } = this;
    const key = [note.done, note.error, note.mine, !!note.voice, !!note.step].join();
    if (this.toolKey === key) return;
    this.toolKey = key;
    this.tools.hidden = !(note.done || note.error);
    const add = (cls, ico, label, run, disabled = false) => {
      const b = document.createElement('button');
      b.className = `tool ${cls}`;
      b.innerHTML = icon(ico);
      if (cls === 'last') b.setAttribute('aria-label', label);
      else b.append(label);
      b.disabled = disabled;
      b.onclick = run;
      return b;
    };
    const list = [];
    if (note.error && note.original) list.push(add('', 'live', 'Try again', () => (note.done ? voiceFor(note) : work(note))));
    if (note.done && note.mine) list.push(add('main', 'send', 'Send', () => sendVoice(note), !note.voice));
    if (note.done) list.push(add('', 'copy', 'Copy', () => copy(note)));
    list.push(add('last', 'trash', 'Delete note', () => removeNote(note)));
    this.tools.replaceChildren(...list);
  }
}

function turnElement(turn) {
  const el = document.createElement('div');
  el.className = 'turn';
  const who = document.createElement('small');
  who.textContent = route(turn.from, turn.to);
  const said = document.createElement('p');
  said.dir = 'auto';
  said.lang = turn.to;
  said.textContent = turn.t;
  el.append(who, said);
  if (turn.o) {
    const heard = document.createElement('p');
    heard.className = 'heard';
    heard.dir = 'auto';
    heard.lang = turn.from;
    heard.textContent = turn.o;
    el.append(heard);
  }
  return el;
}

function show(note) {
  notes.set(note.id, note);
  const view = new NoteView(note);
  views.set(note.id, view);
  const after = [...notes.values()].filter((n) => n.at > note.at).sort((a, b) => a.at - b.at)[0];
  $('thread').insertBefore(view.el, after ? views.get(after.id).el : null);
  refreshEmpty();
  return view;
}

function repaint(note) {
  const stick = atBottom();
  views.get(note.id)?.paint();
  if (stick) toBottom();
}

function removeNote(note) {
  if (player.view?.note === note) player.stop();
  note.abort?.abort();
  notes.delete(note.id);
  views.get(note.id)?.el.remove();
  views.delete(note.id);
  deleteNote(note.id);
  refreshEmpty();
  toast('Note deleted', 'Undo', () => {
    show(note);
    persist(clean(note));
  });
}

async function copy(note) {
  const text = note.kind === 'live'
    ? note.pairs.map((p) => `${p.o}\n${p.t}`).join('\n\n')
    : said(note);
  if (native) native.copy(text);
  else await navigator.clipboard.writeText(text);
  toast('Text copied');
}

async function sendVoice(note) {
  const name = `fala-${new Date(note.at).toISOString().slice(0, 16).replace(/[T:]/g, '-')}.mp3`;
  if (native) {
    await native.share(name, bytesToBase64(new Uint8Array(await note.voice.blob.arrayBuffer())));
    if (native.desktop) toast('Saved to Downloads. Drag it into the chat.');
    return;
  }
  const file = new File([note.voice.blob], name, { type: 'audio/mpeg' });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(note.voice.blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  toast('Voice note saved to your downloads');
}

/* Playback: one thing at a time, across the whole app */

const player = {
  view: null,
  stream: null,
  speed: 1,
  audio: $('out'),

  get playing() {
    return !!this.stream || this.talking || (!!this.view && !this.audio.paused);
  },
  get fraction() {
    if (this.stream || this.talking || !this.audio.duration) return 0;
    return Math.min(1, this.audio.currentTime / this.length());
  },
  length() {
    const d = this.audio.duration;
    return Number.isFinite(d) ? d : this.view?.track?.duration ?? 1;
  },

  load(view) {
    this.stop();
    this.view = view;
    this.url = URL.createObjectURL(view.track.blob);
    this.audio.src = this.url;
  },

  async toggle(view) {
    await unlock();
    if (this.view === view && this.playing) {
      if (this.stream || this.talking) this.stop();
      else this.audio.pause();
      return;
    }
    if (!view.track) {
      if (view.side === 'voice') voiceFor(view.note, true);
      return;
    }
    if (this.view !== view || !this.url) this.load(view);
    if (this.audio.ended) this.audio.currentTime = 0;
    this.audio.playbackRate = this.speed;
    try {
      await this.audio.play();
    } catch (err) {
      if (err.name === 'NotSupportedError') toast('This browser can’t play the original format. The translation still works.');
    }
  },

  seek(view, fraction) {
    if (!view.track) return;
    if (this.view !== view || !this.url) this.load(view);
    const go = () => {
      this.audio.currentTime = fraction * this.length();
      view.progress(fraction);
    };
    if (this.audio.readyState) go();
    else this.audio.addEventListener('loadedmetadata', go, { once: true });
  },

  nextSpeed() {
    this.speed = { 1: 1.5, 1.5: 2, 2: 1 }[this.speed];
    this.audio.playbackRate = this.speed;
    return this.speed;
  },

  // Plays a translation while it is still being made.
  follow(view, stream) {
    this.stop();
    this.view = view;
    this.stream = stream;
    view.paintPlayer();
  },
  release(stream) {
    if (this.stream !== stream) return;
    const { view } = this;
    this.stream = this.view = null;
    view.paintPlayer();
  },

  // Last resort when Gemini's voices are unavailable: the device reads it out.
  readAloud(view, text, lang) {
    this.stop();
    const say = new SpeechSynthesisUtterance(text);
    say.lang = lang;
    this.view = view;
    this.talking = true;
    say.onend = say.onerror = () => {
      if (!this.talking || this.view !== view) return;
      this.talking = false;
      this.view = null;
      view.paintPlayer();
    };
    speechSynthesis.speak(say);
    view.paintPlayer();
  },

  stop() {
    const { view } = this;
    this.stream?.mute();
    this.stream = null;
    if (this.talking) speechSynthesis.cancel();
    this.talking = false;
    this.audio.pause();
    if (this.url) URL.revokeObjectURL(this.url);
    this.url = null;
    this.audio.removeAttribute('src');
    this.view = null;
    setLevel(0);
    view?.paintPlayer();
  },
};

function followAudio() {
  const { view, audio } = player;
  if (!view || audio.paused) return;
  view.progress(player.fraction);
  const peaks = view.track?.peaks;
  if (peaks) setLevel(peaks[Math.min(peaks.length - 1, Math.floor(player.fraction * peaks.length))] * 0.7);
  requestAnimationFrame(followAudio);
}
player.audio.onplay = () => {
  player.view?.paintPlayer();
  followAudio();
};
player.audio.onpause = player.audio.onended = () => {
  setLevel(0);
  player.view?.paintPlayer();
};

/* Translating a note */

// What gets stored: everything except work in progress.
function clean({ id, at, kind, mine, lang, to, pairs, slang, done, original, voice, remark, error }) {
  return { id, at, kind, mine, lang, to, pairs, slang, done, original, voice, remark, error };
}

let queue = Promise.resolve();
const waiting = [];

function addFiles(files, recorded = false) {
  const good = files.filter((f) => audioType(f));
  if (good.length < files.length) toast('Fala only reads audio. Pick a voice note, like an .opus, .m4a or .mp3 file.');
  if (!good.length) return;
  if (!settings.key) {
    waiting.push(...good);
    openSettings('Add your key and Fala will translate the note straight away.');
    return;
  }
  for (const file of good) {
    const note = {
      id: crypto.randomUUID(), at: Date.now(), kind: 'note', lang: null, pairs: [], slang: [],
      original: { blob: new Blob([file], { type: file.type || audioType(file) }), type: audioType(file) },
      step: 'Listening to the note…', recorded,
    };
    show(note);
    toBottom();
    queue = queue.then(() => work(note));
  }
}

async function work(note) {
  if (!notes.has(note.id)) return;
  note.abort = new AbortController();
  Object.assign(note, { error: '', step: 'Listening to the note…', pairs: [], slang: [], written: false });
  repaint(note);
  const { mine, theirs } = settings;
  const direct = (lang) => (same(lang, mine) ? { mine: true, lang: mine, to: theirs } : { mine: false, lang, to: mine });
  try {
    const { original } = note;
    const decoded = await decode(original.blob).catch(() => null);
    if (decoded) Object.assign(original, { duration: decoded.duration, peaks: decoded.peaks });
    const { bytes, mime } = await forUpload(original.blob, original.type, decoded);

    // A note from someone else starts talking right away, while its text is
    // still being written.
    if (decoded && !note.recorded && settings.autoplay && settings.voiceIn === 'own' && canPlayNow() && !player.playing) {
      note.early = tellNow(note, decoded, mine);
    }

    const reading = translateNote({
      key: settings.key, bytes, mime, mine, theirs, signal: note.abort.signal,
      onUpdate: (partial) => {
        if (partial.lang && same(partial.lang, mine)) dropEarly(note);
        if (!partial.lang || !partial.pairs.some((p) => p.t)) return;
        note.written = true;
        Object.assign(note, { ...direct(partial.lang), pairs: partial.pairs, step: '' });
        repaint(note);
      },
    });
    const result = await reading.catch(async (err) => {
      // The live voice comes with words of its own, so it can manage alone.
      const live = ['quota', 'busy', 'failed'].includes(err.code) && await note.early?.told;
      if (!live?.said) throw err;
      return { lang: live.lang ?? theirs, pairs: [{ o: live.heard, t: live.said }], slang: [] };
    });
    if (result.lang === 'none') throw new FalaError('silent', 'No one’s speaking in this recording. Try another one.');
    Object.assign(note, result, direct(result.lang), { step: '', done: true });
    repaint(note);
    persist(clean(note));
    if (!note.mine) answerIn(note.lang);

    // Notes you receive are read out. Replies are only prepared, ready to send.
    // Not awaited, so the next note in line gets its text without waiting.
    if (note.mine) voiceFor(note);
    else if (note.early || (settings.autoplay && canPlayNow() && !player.playing)) voiceFor(note, canPlayNow(), decoded);
  } catch (err) {
    dropEarly(note);
    if (err.name === 'AbortError') return;
    if (!(err instanceof FalaError)) console.error(err);
    Object.assign(note, { step: '', error: err instanceof FalaError ? err.message : 'Fala couldn’t read this recording. Try sending it again.' });
    repaint(note);
    persist(clean(note));
    if (err.code === 'key') openSettings('', err.message);
  }
}

// "own" only works live, so a studio voice stands in when that's unavailable.
const studio = (voice, spare) => (voice === 'own' ? spare : voice);

const toPcm = (samples) => Int16Array.from(samples, (s) => Math.max(-1, Math.min(1, s)) * 0x7fff);

function newStream(view, aloud) {
  const stream = new StreamPlayer({ rate: SPEECH_RATE, sound: aloud, onLevel: setLevel, onEnd: () => player.release(stream) });
  if (aloud) player.follow(view, stream);
  return stream;
}

function tellNow(note, decoded, target) {
  const stop = new AbortController();
  const { signal } = stop;
  note.abort.signal.addEventListener('abort', () => stop.abort());
  const stream = newStream(views.get(note.id), true);
  // Its words are shown until the proper text arrives.
  const onText = ({ heard, said, lang }) => {
    if (signal.aborted || note.written || !lang || same(lang, target)) return;
    Object.assign(note, { mine: false, lang, to: target, pairs: [{ o: heard, t: said }], step: '' });
    repaint(note);
  };
  const told = retell({ key: settings.key, samples: toPcm(decoded.samples), target, signal, onText, onChunk: (c) => stream.push(c) })
    .catch((err) => {
      if (!signal.aborted) console.warn('Own voice unavailable', err);
      return null;
    });
  return { stream, stop, told };
}

function dropEarly(note) {
  const { early } = note;
  if (!early) return;
  note.early = null;
  early.stop.abort();
  early.stream.mute();
  player.release(early.stream);
}

async function voiceFor(note, aloud = false, decoded = null) {
  if (note.voice || note.streaming) return;
  const view = views.get(note.id);
  const lang = note.to;
  const text = said(note);
  const signal = note.abort?.signal;
  const { early } = note;
  note.early = null;
  const own = (note.mine ? settings.voiceOut : settings.voiceIn) === 'own';
  Object.assign(note, { streaming: true, error: '', remark: '', step: aloud ? '' : 'Making the voice note…' });
  let stream = early?.stream ?? newStream(view, aloud);
  repaint(note);
  const onChunk = (samples) => stream.push(samples);

  try {
    let told = await early?.told;
    if (!early && own) {
      const { samples } = decoded ?? await decode(note.original.blob);
      told = await retell({ key: settings.key, samples: toPcm(samples), target: lang, onChunk, signal }).catch((err) => {
        console.warn('Own voice unavailable', err);
        return null;
      });
    }
    signal?.throwIfAborted();
    if (!told) {
      if (stream.chunks.length) {
        stream.mute();
        player.release(stream);
        stream = newStream(view, aloud);
      }
      if (own) note.remark = note.mine ? 'In Fala’s voice. Yours didn’t come through this time.' : 'In Fala’s voice. Theirs didn’t come through this time.';
      await speak({ key: settings.key, text, lang, voice: note.mine ? studio(settings.voiceOut, 'Puck') : studio(settings.voiceIn, 'Orus'), onChunk, signal });
    }
    stream.end();
    note.voice = await packVoice(stream.samples(), SPEECH_RATE);
  } catch (err) {
    stream.mute();
    player.release(stream);
    if (err.name === 'AbortError') return;
    console.warn('No voice', err);
    if (!note.mine) {
      const canRead = window.speechSynthesis?.getVoices().some((v) => same(v.lang.replace('_', '-'), lang));
      if (aloud && canRead) {
        player.readAloud(view, text, lang);
        toast('Gemini’s voices aren’t available, so your device is reading this one.');
      } else if (aloud) toast('Gemini’s voices aren’t available right now. The text is ready.');
    } else {
      note.error = `The text is ready but the voice note isn’t. ${err.message}`;
    }
  } finally {
    Object.assign(note, { streaming: false, step: '' });
    if (notes.has(note.id)) {
      repaint(note);
      persist(clean(note));
    }
  }
}

/* Recording */

let reply = null;
let recTimer;

function micTrouble(err) {
  console.warn('Microphone', err.name, err.message);
  toast(
    err.name === 'NotAllowedError' ? 'Fala can’t hear you. Allow the microphone for this site in your browser settings.'
    : err.name === 'NotFoundError' ? 'No microphone found. Plug one in and try again.'
    : 'Recording didn’t start. Close other apps that use the microphone and try again.',
  );
}

async function startRecording() {
  if (!settings.key) return openSettings('Add your key first, then record your message.');
  player.stop();
  await unlock();
  let sources;
  try {
    sources = await openSources('mic');
  } catch (err) {
    return micTrouble(err);
  }
  const own = settings.voiceOut === 'own';
  reply = new Reply({ key: settings.key, theirs: own && settings.theirs, sources, onLevel: setLevel });
  $('rec-time').textContent = '0:00';
  recTimer = setInterval(() => ($('rec-time').textContent = clock(reply.seconds)), 250);
  setMode('recording');
  $('rec-done').focus({ preventScroll: true });
  await reply.start();
}

async function endRecording(keep) {
  clearInterval(recTimer);
  setMode('idle');
  $('talk').focus({ preventScroll: true });
  const mine = reply;
  reply = null;
  if (!keep) return mine.cancel();
  if (mine.seconds < 0.6) {
    mine.cancel();
    return toast('That was too short to translate. Try a longer message.');
  }

  const note = {
    id: crypto.randomUUID(), at: Date.now(), kind: 'note', mine: true, lang: settings.mine, to: settings.theirs,
    pairs: [], slang: [], step: 'Finishing your voice note…', recorded: true,
  };
  show(note);
  toBottom();
  const { recording, heard, said, voice } = await mine.finish();
  const blob = new Blob([encodeWav(recording, 16000)], { type: 'audio/wav' });
  note.original = { blob, type: 'audio/wav', duration: recording.length / 16000, peaks: peaksOf(toFloat(recording)) };
  if (!voice) {
    // Someone may have spoken the other language, or the live voice was down.
    Object.assign(note, { mine: false, lang: null, to: null });
    queue = queue.then(() => work(note));
    return;
  }
  Object.assign(note, { pairs: [{ o: heard, t: said }], voice: await packVoice(voice), step: '', done: true });
  repaint(note);
  persist(clean(note));
}

/* Live */

let live = null;
let lock = null;
const canCaptureTab = !native && !!navigator.mediaDevices?.getDisplayMedia && matchMedia('(pointer: fine)').matches;

function askLive() {
  if (!settings.key) return openSettings('Add your key first, then go live.');
  if (native) return native.floatPill();
  if (canCaptureTab) return $('source').showModal();
  startLive('mic');
}

async function startLive(kind) {
  player.stop();
  await unlock();
  let sources;
  try {
    sources = await openSources(kind);
  } catch (err) {
    if (kind === 'mic') micTrouble(err);
    else if (err.name !== 'NotAllowedError') toast(err.message);
    return;
  }

  setMode('live');
  $('thread').hidden = true;
  $('live').hidden = false;
  refreshEmpty();
  $('captions').replaceChildren();
  $('live-status').textContent = 'Connecting…';
  paintAloud();

  const began = Date.now();
  $('live-time').textContent = '0:00';
  const timer = setInterval(() => ($('live-time').textContent = clock((Date.now() - began) / 1000)), 500);
  const box = document.createElement('div');
  box.className = 'turns';
  $('captions').append(box);

  const session = (live = new Interpreter({
    key: settings.key,
    mine: settings.mine,
    theirs: settings.theirs,
    aloud: settings.aloud,
    voiceIn: fixedVoice('voiceIn'),
    voiceOut: fixedVoice('voiceOut'),
    onLevel: setLevel,
    onTurns: (turns) => {
      if (turns.length) $('live-status').hidden = true;
      const stick = atBottom();
      turns.forEach((turn, i) => {
        const fresh = turnElement(turn);
        if (!box.children[i]) box.append(fresh);
        else if (box.children[i].textContent !== fresh.textContent) box.children[i].replaceWith(fresh);
      });
      if (stick) toBottom();
    },
    onEnd: (turns, err) => {
      clearInterval(timer);
      lock?.release().catch(() => {});
      lock = null;
      live = null;
      setLevel(0);
      setMode('idle');
      $('live').hidden = true;
      $('live-status').hidden = false;
      $('thread').hidden = false;
      if (turns.length) {
        const note = { id: crypto.randomUUID(), at: Date.now(), kind: 'live', lang: null, pairs: turns, slang: [], done: true };
        show(note);
        persist(note);
        toBottom();
      }
      refreshEmpty();
      if (err) toast(err.message);
    },
  }));
  lock = await navigator.wakeLock?.request('screen').catch(() => null);
  try {
    await session.start(sources);
    if (live === session) $('live-status').textContent = `Listening for ${shortName(settings.mine)} and ${shortName(settings.theirs)}.`;
  } catch (err) {
    console.warn('Live', err.name, err.message);
    closeSources(sources);
    toast(err.message);
  }
}

function paintAloud() {
  const b = $('live-aloud');
  b.setAttribute('aria-pressed', settings.aloud);
  b.querySelector('use').setAttribute('href', settings.aloud ? '#i-loud' : '#i-quiet');
}

/* Languages */

function setLanguages({ mine = settings.mine, theirs = settings.theirs }) {
  // Picking the language the other side already has swaps the two.
  if (same(mine, theirs)) {
    if (mine === settings.mine) mine = settings.theirs;
    else theirs = settings.mine;
  }
  settings.mine = mine;
  settings.theirs = theirs;
  paintLanguages();
}

function paintLanguages() {
  $('mine').value = settings.mine;
  $('theirs').value = settings.theirs;
  $('mine-short').textContent = shortName(settings.mine);
  $('theirs-short').textContent = shortName(settings.theirs);
  $('open-languages').setAttribute('aria-label', `Languages: ${shortName(settings.mine)} and ${shortName(settings.theirs)}`);
  paintEmpty();
  glass?.wake();
}

// A note from someone new usually means the next reply is for them.
function answerIn(lang) {
  const theirs = matchLanguage(lang);
  const before = settings.theirs;
  if (!theirs || same(theirs, before) || same(theirs, settings.mine)) return;
  setLanguages({ theirs });
  toast(`Your replies now go out in ${shortName(theirs)}.`, `Keep ${shortName(before)}`, () => setLanguages({ theirs: before }));
}

/* Settings */

function openSettings(why = '', error = '') {
  $('key').value = settings.key;
  $('key-error').textContent = error;
  for (const id of ['voiceIn', 'voiceOut']) $(id).value = settings[id];
  $('autoplay').checked = settings.autoplay;
  for (const name of ['look', 'waves']) document.querySelector(`[name=${name}][value=${settings[name]}]`).checked = true;
  if (!$('settings').open) $('settings').showModal();
  if (why) toast(why);
  if (!settings.key || error) $('key').focus();
}

async function saveSettings(e) {
  e.preventDefault();
  const key = $('key').value.trim();
  const button = $('save');
  $('key-error').textContent = '';
  if (!key) {
    $('key-error').textContent = 'Paste a Gemini key to start translating.';
    return $('key').focus();
  }
  if (key !== settings.key) {
    button.disabled = true;
    button.textContent = 'Checking key…';
    try {
      await checkKey(key);
    } catch (err) {
      $('key-error').textContent = err.code === 'key' ? 'Google didn’t accept that key. Copy it again from AI Studio.' : err.message;
      return $('key').focus();
    } finally {
      button.disabled = false;
      button.textContent = 'Save settings';
    }
  }
  settings.key = key;
  for (const id of ['voiceIn', 'voiceOut']) settings[id] = $(id).value;
  settings.autoplay = $('autoplay').checked;
  $('settings').close();
  paintEmpty();
  if (waiting.length) addFiles(waiting.splice(0));
  else toast('Settings saved');
}

function paintEmpty() {
  const ios = /iPhone|iPad/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const android = /Android/.test(navigator.userAgent);
  const mine = shortName(settings.mine);
  const theirs = shortName(settings.theirs);
  $('empty-title').textContent = native ? `Play a voice note. Get it in ${mine}.` : `Hear it in ${mine}. Answer in ${theirs}.`;
  $('empty-how').textContent = native
    ? 'Fala floats over WhatsApp and listens while your notes play. Read the translation as it comes in, or have it spoken to you. Nothing to download.'
    : ios
      ? 'In WhatsApp, hold the voice note, tap Forward, then the share icon, and save it to Files. Then add it here.'
      : android
        ? 'The Android app floats over WhatsApp and translates notes as they play. Or install this page, then share a note to Fala.'
        : `Tap Go live and pick the WhatsApp Web tab to translate notes as they play. To reply, record in ${mine} and send the ${theirs} version back.`;
  $('empty-go').textContent = !settings.key ? 'Connect Gemini' : native ? 'Float the pill' : canCaptureTab ? 'Go live' : 'Choose a voice note';
}

/* Wiring */

const pick = () => $('file').click();
$('add').onclick = () => {
  unlock();
  pick();
};
$('file').onchange = (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  unlock();
  addFiles(files);
};
$('empty-go').onclick = () => {
  if (!settings.key) openSettings();
  else if (native || canCaptureTab) askLive();
  else $('add').click();
};
$('talk').onclick = startRecording;
$('rec-done').onclick = () => endRecording(true);
$('rec-cancel').onclick = () => endRecording(false);
$('go-live').onclick = askLive;
$('live-stop').onclick = () => live?.stop();
$('live-aloud').onclick = () => {
  settings.aloud = !settings.aloud;
  live?.setAloud(settings.aloud);
  paintAloud();
};
// Looks change as you tap them, no need to save.
for (const radio of document.querySelectorAll('[name=look], [name=waves]')) {
  radio.onchange = () => {
    settings[radio.name] = radio.value;
    window.applyTheme();
  };
}
$('open-settings').onclick = () => openSettings();
$('settings-form').onsubmit = saveSettings;
for (const [id, own] of [['voiceIn', 'Their own voice'], ['voiceOut', 'My own voice']]) {
  $(id).append(new Option(own, 'own'), ...VOICES.map((v) => new Option(v, v)));
}
for (const id of ['mine', 'theirs']) {
  $(id).append(...LANGUAGES.map(({ code, name }) => new Option(name, code)));
  $(id).onchange = () => setLanguages({ [id]: $(id).value });
}
$('swap').onclick = () => setLanguages({ mine: settings.theirs });
$('open-languages').onclick = () => $('languages').showModal();
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
for (const d of document.querySelectorAll('dialog')) {
  d.addEventListener('click', (e) => {
    if (e.target === d && e.detail) d.close();
  });
}
for (const b of document.querySelectorAll('[data-source]')) {
  b.onclick = () => {
    $('source').close();
    startLive(b.dataset.source);
  };
}
document.querySelector('[data-source=both]').hidden = !canCaptureTab;
if (native) $('go-live').innerHTML = `${icon('float')}Float`;
$('clear').onclick = () => $('confirm-clear').showModal();
$('clear-yes').onclick = async () => {
  player.stop();
  await clearNotes();
  for (const note of notes.values()) note.abort?.abort();
  notes.clear();
  views.clear();
  $('thread').replaceChildren();
  $('confirm-clear').close();
  $('settings').close();
  refreshEmpty();
  toast('All notes deleted');
};

let drags = 0;
const drag = (on) => document.body.classList.toggle('dropping', on);
addEventListener('dragenter', (e) => e.dataTransfer?.types.includes('Files') && drag(!!++drags));
addEventListener('dragleave', () => drags && !--drags && drag(false));
addEventListener('dragover', (e) => e.preventDefault());
addEventListener('drop', (e) => {
  e.preventDefault();
  drags = 0;
  drag(false);
  unlock();
  addFiles([...e.dataTransfer.files]);
});
addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files ?? [])];
  if (files.length) addFiles(files);
});

async function takeShared() {
  if (!new URLSearchParams(location.search).has('shared')) return;
  history.replaceState(null, '', './');
  const cache = await caches.open('fala-shared');
  const files = [];
  for (const req of await cache.keys()) {
    const res = await cache.match(req);
    files.push(new File([await res.blob()], decodeURIComponent(res.headers.get('x-name')), { type: res.headers.get('content-type') }));
    await cache.delete(req);
  }
  if (files.length) addFiles(files);
}

paintLanguages();
for (const note of await loadNotes().catch(() => [])) show({ ...note, error: note.done ? '' : note.error || 'This one was interrupted.' });
refreshEmpty();
toBottom();
document.fonts.ready.then(() => glass?.wake());
if (native) {
  window.falaShared = (name, type, data) => addFiles([new File([base64ToBytes(data)], name, { type })]);
  window.falaToast = toast;
  native.ready();
} else if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch((err) => console.warn(err));
takeShared();
