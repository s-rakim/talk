// The pill that floats over other apps on Android. It runs in its own small
// window; the native side feeds it sound and sizes the window to fit.
import { unlock } from './audio.js';
import { shortName } from './languages.js';
import { Interpreter, openSources } from './live.js';
import { native, phoneSources } from './native.js';
import { settings } from './store.js';

const $ = (id) => document.getElementById(id);
const pill = $('pill');
let session = null;
// system: what's playing on the device. mic: the room. both: each to its own side.
let kind = native.canHearApps() ? settings.source : 'mic';
let aloud = settings.aloud;
let quietSince = 0;

document.documentElement.classList.toggle('solid', !native.blurs());
document.documentElement.classList.toggle('desktop', !!native.desktop);

function say(text) {
  $('status').textContent = text;
}

function paint() {
  document.querySelector(`[name=source][value=${kind}]`).checked = true;
  pill.dataset.aloud = aloud;
  pill.classList.toggle('live', !!session);
  $('go').setAttribute('aria-label', session ? 'Stop translating' : 'Start translating');
  $('aloud').setAttribute('aria-label', aloud ? 'Stop speaking translations' : 'Speak translations');
  $('less').setAttribute('aria-label', pill.dataset.size === 'large' ? 'Shrink the pill' : 'Close the pill');
}

function resize(size) {
  pill.dataset.size = size;
  paint();
}
new ResizeObserver(() => native.size(pill.offsetWidth, pill.offsetHeight)).observe(pill);

function hint(text, act) {
  $('hint').hidden = !text;
  $('hint').textContent = text;
  $('hint').onclick = act;
}

function show(turns) {
  const box = $('captions');
  box.hidden = !turns.length;
  box.replaceChildren(...turns.slice(-6).map((turn) => {
    const row = document.createElement('div');
    const said = document.createElement('p');
    said.dir = 'auto';
    said.lang = turn.to;
    said.textContent = turn.t;
    row.append(said);
    if (turn.o) {
      const heard = document.createElement('p');
      heard.className = 'heard';
      heard.dir = 'auto';
      heard.textContent = turn.o;
      row.append(heard);
    }
    return row;
  }));
  box.scrollTop = box.scrollHeight;
}

async function start() {
  if (!settings.key) {
    resize('large');
    say('Connect Gemini first');
    hint('Open Fala to add your key', () => native.openApp());
    return;
  }
  resize('large');
  hint('');
  show([]);
  say('Connecting…');
  await unlock();
  const mineNow = shortName(settings.mine);
  const run = (session = new Interpreter({
    key: settings.key,
    mine: settings.mine,
    theirs: settings.theirs,
    oneWay: kind === 'system',
    aloud,
    onLevel: (v, from) => {
      if (from !== 'mic' || v > 0.05) pill.style.setProperty('--level', v.toFixed(2));
      if (v > 0.015) {
        quietSince = performance.now();
        if (!$('hint').hidden) hint('');
      } else if (kind === 'system' && session && performance.now() - quietSince > 8000) {
        hint('Not hearing anything? Some apps block this. Use the microphone', () => change('mic'));
      }
    },
    onTurns: (turns) => {
      say(`Into ${mineNow}`);
      show(turns);
    },
    onEnd: (turns, err) => {
      if (session !== run) return;
      session = null;
      pill.style.setProperty('--level', 0);
      say(err ? 'Stopped' : 'Translate');
      hint(err?.message ?? '', () => start());
      paint();
    },
  }));
  paint();
  try {
    await run.start(native.desktop ? await computerSources() : phoneSources(kind));
    quietSince = performance.now();
    if (session === run) say({ system: 'Hearing apps', mic: 'Hearing the mic', both: 'Hearing both' }[kind]);
  } catch (err) {
    say('Couldn’t connect');
    hint(err.message, () => start());
  }
}

async function computerSources() {
  try {
    return await openSources(kind);
  } catch (err) {
    if (kind === 'mic') throw err;
    console.warn('System sound', err.name, err.message);
    throw new Error('This computer isn’t sharing its sound. Pick the microphone instead.');
  }
}

// What to switch to once the phone has agreed to share its sound.
let wanted = 'system';

function change(to) {
  if (to !== 'mic' && !native.canHearApps()) {
    wanted = to;
    paint();
    if (native.askForApps) native.askForApps();
    else hint('This computer can only use the microphone', () => hint(''));
    return;
  }
  settings.source = kind = to;
  hint('');
  const running = !!session;
  session?.stop();
  paint();
  if (running) start();
}

$('go').onclick = () => (session ? session.stop() : start());
$('source').onchange = (e) => change(e.target.value);
$('system-name').textContent = native.desktop ? 'PC audio' : 'Phone audio';
$('aloud').onclick = () => {
  settings.aloud = aloud = !aloud;
  session?.setAloud(aloud);
  paint();
};
$('less').onclick = () => {
  if (pill.dataset.size === 'small') return native.close();
  session?.stop();
  hint('');
  show([]);
  say('Translate');
  resize('small');
};

// The phone calls this if it has to stop listening, or gains access to apps.
window.falaStopped = (why) => {
  session?.stop(new Error(why));
};
window.falaHearsApps = () => change(wanted);

paint();
