// The pill that floats over other apps. The Android and Windows apps show this
// page in a small window of its own, feed it sound and size the window to fit.
import { audioContext, packVoice, unlock } from './audio.js';
import { speak, translateNote } from './gemini.js';
import { joinSentences, shortName } from './languages.js';
import { Interpreter, listenTo, loudness, openSources, retell } from './live.js';
import { native, phoneSources, PhoneVoice } from './native.js';
import { bytesToBase64, concatInt16, encodeWav } from './pcm.js';
import { Reply } from './reply.js';
import { fixedVoice, settings } from './store.js';

const $ = (id) => document.getElementById(id);
const { body } = document;
const choose = (name, value) => (document.querySelector(`[name=${name}][value=${value}]`).checked = true);

let on = false; // between Start and Stop
let session = null; // connected to Gemini right now
let kind = native.canHearApps() ? settings.source : 'mic';
let mode = settings.pillMode;

document.documentElement.classList.toggle('solid', !native.blurs());
document.documentElement.classList.toggle('desktop', !!native.desktop);
$('system-name').textContent = native.desktop ? 'PC audio' : 'Phone audio';
$('take-over-name').textContent = native.desktop ? 'Turn other apps down when listening' : 'Mute the original when listening';

/* Window */

const rect = (el) => (el.hidden ? null : [el.offsetLeft, el.offsetTop, el.offsetWidth, el.offsetHeight]);
function fit() {
  native.shape(JSON.stringify({ w: body.offsetWidth, h: body.offsetHeight, pill: rect($('pill')), panel: rect($('panel')) }));
}
const watcher = new ResizeObserver(fit);
for (const el of [$('pill'), $('panel'), body]) watcher.observe(el);

// Which way there's room to grow, asked just before growing.
function face() {
  const where = native.where();
  body.classList.toggle('up', where.includes('low'));
  body.classList.toggle('right', where.includes('right'));
}

let idle;
function size(to) {
  if (body.dataset.size !== to) {
    face();
    body.dataset.size = to;
  }
  restless();
}
// While it's waiting for sound it shrinks out of the way.
function restless() {
  clearTimeout(idle);
  idle = setTimeout(() => on && $('panel').hidden && size('orb'), 5000);
}

function view(name) {
  const panel = $('panel');
  if (!name) panel.hidden = true;
  else {
    if (panel.hidden) face();
    panel.dataset.view = name;
    panel.hidden = false;
    size('open');
  }
  fit();
}

function message(text, label, act) {
  $('message').textContent = text;
  $('act').hidden = !label;
  $('act').textContent = label ?? '';
  $('act').onclick = act;
  view('message');
}

function paint() {
  body.classList.toggle('on', on);
  $('go').querySelector('span').textContent = on ? 'Stop' : 'Start';
  choose('mode', mode);
  choose('source', kind);
}
const level = (v) => body.style.setProperty('--level', v.toFixed(2));

/* Captions */

// Adds only what's new, so words can fade in without the rest flickering.
function flow(el, text) {
  const shown = el.dataset.text ?? '';
  if (text === shown) return;
  if (!text.startsWith(shown)) el.replaceChildren();
  const fresh = document.createElement('i');
  fresh.textContent = text.startsWith(shown) ? text.slice(shown.length) : text;
  el.append(fresh);
  el.dataset.text = text;
}

let turnsShown = [];
function show(turns) {
  if (mode !== 'read' || !turns.length) return;
  const box = $('captions');
  turns.forEach((turn, i) => {
    let row = turnsShown[i];
    if (!row) {
      row = turnsShown[i] = document.createElement('div');
      const said = document.createElement('p');
      const heard = document.createElement('p');
      heard.className = 'heard';
      for (const [p, lang] of [[said, turn.to], [heard, turn.from]]) {
        p.dir = 'auto';
        p.lang = lang;
      }
      row.append(said, heard);
      box.append(row);
    }
    flow(row.firstChild, turn.t);
    flow(row.lastChild, turn.o);
  });
  if ($('panel').hidden || $('panel').dataset.view !== 'captions') view('captions');
  box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' });
}
function forget() {
  turnsShown = [];
  $('captions').replaceChildren();
}

/* The speaker */

// While translations are being spoken, other apps go quiet so only Fala is
// heard. Android can mute them. Windows can only turn them down, which it does by
// itself for anything that counts as a call.
let holding = false;
async function speaker(take) {
  const want = take && settings.takeOver && mode === 'listen' && kind !== 'mic' && !viaMic;
  if (want === holding) return;
  if (native.desktop) {
    await audioContext().setSinkId?.(want ? 'communications' : '').catch((err) => console.warn('Speaker', err.message));
    holding = want;
  } else if (native.takeSpeaker) {
    holding = native.takeSpeaker(want);
    if (want && !holding) message('With these headphones you’ll hear the original as well.');
  }
}

/* Listening */

const QUIET = 0.003;
let deaf = null; // stops hearing the device
let relay = null; // where its sound goes while connected
let lastLoud = -1e9;
let flushed = true;
let before = []; // the half second before sound was noticed
let viaMic = false; // the app that's playing keeps its sound private

async function start() {
  if (!settings.key) return message('Fala needs your Gemini key before it can translate.', 'Open Fala', () => native.openApp());
  if (kind !== 'mic' && !native.canHearApps()) {
    if (native.askForApps) return native.askForApps();
    kind = 'mic';
  }
  await unlock();
  on = true;
  forget();
  paint();
  await speaker(true);
  if (kind !== 'system') {
    message('Listening…');
    return connect(native.desktop ? await sourcesHere() : phoneSources(kind));
  }
  try {
    const { system } = native.desktop ? await sourcesHere() : phoneSources('system');
    if (!system) return;
    deaf = await listenTo(system, (slice) => hear(slice, loudness(slice) > QUIET), stop);
    message(mode === 'read' ? 'Play a voice note. The translation shows up here.' : 'Play a voice note and you’ll hear it translated.');
    setTimeout(() => on && $('panel').dataset.view === 'message' && !session && view(null), 4000);
  } catch (err) {
    stop();
    message(err.message);
  }
}

async function sourcesHere() {
  try {
    return await openSources(kind);
  } catch (err) {
    console.warn('Sound', err.name, err.message);
    stop();
    message(
      kind === 'mic' ? 'Fala can’t use the microphone. Allow it in Windows settings, under Privacy.' : 'This computer isn’t sharing its sound.',
      kind === 'mic' ? null : 'Use the microphone',
      () => pickSource('mic').then(start),
    );
    return {};
  }
}

// Waits for sound and only then connects. The connection is kept for a while
// afterwards so the next note in a row starts without any delay.
function hear(slice, loud) {
  const now = performance.now();
  if (loud) lastLoud = now;
  const since = now - lastLoud;
  if (since < 1500) {
    if (!session) {
      if (mode === 'listen') view(null);
      connect({ system: { listen: (cb) => (relay = cb), stop: () => (relay = null) } }).catch(() => {});
      before.forEach((s) => relay?.(s));
      before = [];
    }
    relay?.(slice);
    flushed = false;
    return;
  }
  before.push(slice);
  if (before.length > 12) before.shift();
  if (!flushed) {
    flushed = true;
    level(0);
    session?.flush();
  }
  if (since > 90000) session?.stop();
}

async function connect(sources) {
  if (!sources.system && !sources.mic) return;
  const run = (session = new Interpreter({
    key: settings.key,
    mine: settings.mine,
    theirs: settings.theirs,
    oneWay: !sources.mic,
    aloud: mode === 'listen',
    voiceIn: fixedVoice('voiceIn'),
    voiceOut: fixedVoice('voiceOut'),
    takeover: holding && !native.desktop,
    makeVoice: holding && !native.desktop ? () => new PhoneVoice() : undefined,
    onLevel: level,
    onTurns: show,
    onEnd: (turns, err) => {
      if (session !== run) return;
      session = null;
      level(0);
      const waiting = on && kind === 'system';
      if (waiting && (!err || performance.now() - lastLoud > 5000)) return;
      stop();
      if (err) message(err.message, 'Try again', start);
    },
  }));
  forget();
  try {
    await run.start(sources);
    if (kind !== 'system' && session === run) message(`Listening for ${shortName(settings.mine)} and ${shortName(settings.theirs)}.`);
  } catch (err) {
    stop();
    message(err.message, 'Try again', start);
  }
}

function stop() {
  on = false;
  deaf?.();
  deaf = null;
  relay = null;
  lastLoud = -1e9;
  if (viaMic) native.hush('mic');
  viaMic = false;
  const open = session;
  session = null;
  open?.stop();
  speaker(false);
  level(0);
  paint();
}

// Some apps don't let others hear them. If the phone says something is playing
// and there's only silence, the microphone takes over while it plays.
let missed = 0;
setInterval(() => {
  if (!on || kind !== 'system' || !native.playing) return;
  // An idle audio context counts as something playing, so it rests in between.
  if (session?.speaking) return;
  if (audioContext().state === 'running') return audioContext().suspend();
  const playing = native.playing();
  if (viaMic) {
    viaMic.playing = playing;
    return;
  }
  missed = playing && performance.now() - lastLoud > 1000 ? missed + 1 : 0;
  if (missed < 3) return;
  missed = 0;
  viaMic = { playing: true };
  // The microphone can only hear what the speaker plays.
  speaker(false);
  const { mic } = phoneSources('mic');
  mic.listen((slice) => viaMic && hear(slice, viaMic.playing));
  message('This app keeps its sound private, so Fala is using the microphone. Turn the volume up.');
}, 300);

/* Replies */

let reply = null;

async function record() {
  if (!settings.key) return start();
  if (on) stop();
  await unlock();
  const sources = native.desktop ? await openSources('mic').catch(() => null) : phoneSources('mic');
  if (!sources) return message('Fala can’t use the microphone. Allow it in Windows settings, under Privacy.');
  const own = settings.voiceOut === 'own';
  const mine = (reply = new Reply({
    key: settings.key,
    theirs: own && settings.theirs,
    sources,
    onLevel: level,
    onText: (text) => {
      $('reply-text').textContent = text;
      $('reply-text').scrollTop = 1e6;
    },
  }));
  $('reply-text').textContent = `Speak ${shortName(settings.mine)} now…`;
  $('reply-lang').textContent = shortName(settings.theirs);
  $('reply-done').disabled = false;
  view('reply');
  await mine.start();
}

async function send(pcm) {
  const { blob } = await packVoice(pcm);
  const name = `fala-${new Date().toISOString().slice(0, 16).replace(/[T:]/g, '-')}.mp3`;
  await native.share(name, bytesToBase64(new Uint8Array(await blob.arrayBuffer())));
  if (native.desktop) message('Saved to Downloads. Drag it into the chat.');
  else view(null);
}

async function finishReply() {
  const mine = reply;
  if (!mine) return;
  reply = null;
  $('reply-done').disabled = true;
  try {
    const { recording, voice } = await mine.finish();
    if (voice) return await send(voice);

    message('Making your voice note…');
    const own = settings.voiceOut === 'own';
    if (own) {
      // Another go from the recording before settling for a voice that isn't yours.
      const parts = [];
      const told = await retell({ key: settings.key, samples: recording, target: settings.theirs, onChunk: (c) => parts.push(c) })
        .then(() => true, (err) => console.warn('Own voice', err.message));
      if (told) return await send(concatInt16(parts));
    }
    const note = await translateNote({
      key: settings.key, bytes: encodeWav(recording, 16000), mime: 'audio/wav', mine: settings.mine, theirs: settings.theirs,
    });
    if (note.lang === 'none') throw new Error('No one’s speaking in this recording. Try again.');
    const parts = [];
    await speak({
      key: settings.key,
      text: joinSentences(note.pairs.map((p) => p.t), settings.theirs),
      lang: settings.theirs,
      voice: own ? 'Puck' : settings.voiceOut,
      onChunk: (c) => parts.push(c),
    });
    const made = concatInt16(parts);
    if (!own) return await send(made);
    // Never passed off as yours without you knowing.
    message('Your own voice didn’t come through this time. Send this in Fala’s voice, or tap the microphone to record again.', 'Send in Fala’s voice', () => send(made));
  } catch (err) {
    message(err.message, 'Record again', record);
  }
}

/* Buttons */

$('orb').onclick = () => {
  size('open');
  if (!on) view('options');
};
$('go').onclick = () => {
  restless();
  if (!on) return start();
  stop();
  if ($('panel').hidden || $('panel').dataset.view === 'message') view('options');
};
$('mode').onchange = (e) => {
  settings.pillMode = mode = e.target.value;
  if (on && kind !== 'mic') {
    // Where the voice plays is settled when connecting, so begin again.
    stop();
    start();
    return;
  }
  session?.setAloud(mode === 'listen');
  if (mode === 'read' && session) show(session.log.pairs());
  else if (on) view(null);
  restless();
};

async function pickSource(to) {
  settings.source = kind = to;
  paint();
}
$('take-over').checked = settings.takeOver;
$('take-over').onchange = (e) => (settings.takeOver = e.target.checked);
$('source').onchange = (e) => pickSource(e.target.value);
$('reply').onclick = record;
$('reply-cancel').onclick = () => {
  reply?.cancel();
  reply = null;
  view('options');
};
$('reply-done').onclick = finishReply;
$('less').onclick = () => {
  view(null);
  size('orb');
};
$('open-app').onclick = () => native.openApp();
$('close').onclick = () => {
  stop();
  native.close();
};

// The phone calls these when it has to stop listening, or gains access to apps.
window.falaStopped = (why) => {
  if (!on || viaMic) return;
  stop();
  message(why, 'Start again', start);
};
window.falaHearsApps = () => start();

paint();
view('options');
