// Draws the promenade behind the app and the liquid glass that floats over it.
//
// CSS can only bend a backdrop in Chromium, so the glass is rendered here
// instead. Any element with [data-glass] gets a pane that follows its box, and
// panes that come close run together like drops of water.

const MAX = 8;

const VERT = `#version 300 es
in vec2 p;
void main() { gl_Position = vec4(p, 0., 1.); }`;

// Copacabana's promenade: black and white stone laid in long waves.
const PAVEMENT = `#version 300 es
precision highp float;
uniform vec2 size;
uniform float scale, phase, swell;
uniform vec3 stone0, bands[3];
out vec4 color;

vec2 hash(vec2 p) {
  p = vec2(dot(p, vec2(127.1, 311.7)), dot(p, vec2(269.5, 183.3)));
  return fract(sin(p) * 43758.5453);
}

void main() {
  vec2 px = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / scale;

  // Small uneven cobbles. Each one takes a single stone colour, which gives the
  // wave edges their hand-laid look.
  vec2 cell = px / 7.5, id = floor(cell), f = fract(cell);
  vec2 stone = id;
  float near = 9., second = 9.;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(x, y), o = hash(id + g) * .7 + .15;
    float d = length(g + o - f);
    if (d < near) { second = near; near = d; stone = id + g + o; }
    else if (d < second) second = d;
  }
  vec2 at = stone * 7.5;

  float w = 6.28318 / 340.;
  float bend = sin(at.x * w + phase) * (34. + swell * 30.)
             + sin(at.x * w * 2. - phase * 1.7) * swell * 12.;
  // One coloured wave, one pale one, with the colours taking turns.
  float row = (at.y + bend) / 168.;
  int turn = int(mod(floor(row), 3.));
  vec3 c = fract(row) < .5 ? bands[turn] : stone0;

  float grain = hash(stone).x - .5;
  c += grain * .055;
  c *= mix(.9, 1., smoothstep(.02, .16, second - near));
  color = vec4(c, 1.);
}`;

const GLASS = `#version 300 es
precision highp float;
uniform sampler2D scene;
uniform vec2 size;
uniform float scale;
uniform vec4 box[${MAX}];
uniform vec2 shape[${MAX}];
uniform int count;
uniform vec3 tint;
uniform float tintAmount, rim, shade;
out vec4 color;

float pane(vec2 p, vec4 b, float r) {
  vec2 q = abs(p - b.xy - b.zw * .5) - b.zw * .5 + r;
  return length(max(q, 0.)) + min(max(q.x, q.y), 0.) - r;
}
float melt(float a, float b, float k) {
  float h = max(k - abs(a - b), 0.) / k;
  return min(a, b) - h * h * k * .25;
}
float field(vec2 p) {
  float d = 1e4;
  for (int i = 0; i < count; i++) d = melt(d, pane(p, box[i], shape[i].x), 22.);
  return d;
}
vec3 look(vec2 p, float lod) {
  vec2 uv = vec2(p.x, size.y / scale - p.y) * scale / size;
  return textureLod(scene, clamp(uv, .001, .999), lod).rgb;
}

// Mipmaps alone look blocky, so a ring of soft samples smooths them out.
vec3 frost(vec2 p, float amount) {
  vec3 sum = look(p, amount * 3.);
  for (float i = 1.; i < 13.; i++) {
    float a = i * 2.39996;
    sum += look(p + vec2(cos(a), sin(a)) * sqrt(i / 12.) * amount * 26., amount * 3.);
  }
  return sum / 13.;
}

void main() {
  vec2 p = vec2(gl_FragCoord.x, size.y - gl_FragCoord.y) / scale;
  float d = field(p);
  vec3 bare = look(p, 0.);

  float drop = field(p - vec2(0., 7.));
  bare *= 1. - shade * exp(-max(drop, 0.) / 13.) * step(0., d + 1.);
  if (d > 1.) { color = vec4(bare, 1.); return; }

  vec2 e = vec2(1., 0.);
  vec2 n = normalize(vec2(field(p + e.xy) - field(p - e.xy), field(p + e.yx) - field(p - e.yx)) + 1e-5);

  // Thick rounded edge, flat middle: the edge acts as the lens.
  float edge = clamp(1. + d / 16., 0., 1.);
  float bend = edge * edge * edge * 42.;
  vec3 rim3 = vec3(look(p - n * bend * 1.1, .7).r, look(p - n * bend, .7).g, look(p - n * bend * .9, .7).b);
  vec3 through = mix(frost(p, 1.), rim3, smoothstep(.1, .75, edge));

  float cover = tintAmount * mix(1., .34, smoothstep(.15, 1., edge));
  vec3 c = mix(through, tint, cover);

  float facing = dot(n, normalize(vec2(-.55, -.83)));
  float line = smoothstep(-2.2, -.7, d);
  c += rim * line * (.25 + .75 * pow(abs(facing), 1.6));
  c += rim * .22 * edge * edge * max(facing, 0.);
  c -= .10 * edge * edge * max(-facing, 0.);

  color = vec4(mix(c, bare, smoothstep(-.5, .8, d)), 1.);
}`;

const THEMES = {
  light: {
    stone: [0.925, 0.914, 0.875],
    green: [0.086, 0.412, 0.435], blue: [0.13, 0.365, 0.655], lilac: [0.565, 0.485, 0.78],
    tint: [0.965, 0.975, 0.965], tintAmount: 0.7, rim: 0.55, shade: 0.3,
  },
  dark: {
    stone: [0.055, 0.125, 0.137],
    green: [0.122, 0.361, 0.376], blue: [0.125, 0.285, 0.52], lilac: [0.365, 0.305, 0.555],
    tint: [0.055, 0.118, 0.129], tintAmount: 0.62, rim: 0.34, shade: 0.5,
  },
};

const MIX = ['green', 'blue', 'lilac'];

export class Glass {
  constructor(canvas, colour) {
    this.canvas = canvas;
    this.bands = bandsFor(colour);
    const gl = (this.gl = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'low-power' }));
    if (!gl) throw new Error('No WebGL2');

    this.pavement = program(gl, PAVEMENT);
    this.glass = program(gl, GLASS);
    const quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

    this.texture = gl.createTexture();
    this.target = gl.createFramebuffer();
    this.panes = new Map();
    this.quality = 1;
    this.slow = 0;
    this.level = 0;
    this.swell = 0;
    this.phase = 0.6;
    this.until = 0;

    this.dark = matchMedia('(prefers-color-scheme: dark)');
    this.calm = matchMedia('(prefers-reduced-motion: reduce)');
    this.dark.addEventListener('change', () => this.wake());
    canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault();
      document.documentElement.classList.add('no-webgl');
    });
    new ResizeObserver(() => this.resize()).observe(canvas);
    document.addEventListener('visibilitychange', () => this.wake());
    this.resize();
  }

  resize() {
    const { gl, canvas } = this;
    this.scale = Math.min(devicePixelRatio || 1, 2) * this.quality;
    const w = Math.max(1, Math.round(canvas.clientWidth * this.scale));
    const h = Math.max(1, Math.round(canvas.clientHeight * this.scale));
    canvas.width = w;
    canvas.height = h;
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
    this.stale = true;
    this.draw();
    this.wake(120);
  }

  setColour(colour) {
    this.bands = bandsFor(colour);
    this.wake();
  }

  // The waves only move while there is sound. The rest of the time nothing is
  // redrawn, which keeps phones cool.
  setLevel(level) {
    this.level = level;
    if (level > 0.01) this.wake();
  }

  wake(ms = 500) {
    this.until = Math.max(this.until, performance.now() + (this.still ? 0 : ms));
    this.stale = true;
    if (!this.frame && !document.hidden) this.frame = requestAnimationFrame((t) => this.tick(t));
  }

  // Trades sharpness for speed on weak graphics, and parks the waves if even
  // that is too much.
  pace(gap) {
    this.slow = gap > 45 ? this.slow + 1 : Math.max(0, this.slow - 1);
    if (this.slow < 4) return;
    this.slow = 0;
    if (this.quality > 0.5) {
      this.quality -= 0.25;
      this.resize();
    } else this.still = true;
  }

  tick(now) {
    this.frame = 0;
    const gap = now - (this.last ?? now);
    const step = Math.min(0.05, gap / 1000);
    this.last = now;
    this.pace(gap);
    if (!this.calm.matches && !this.still) {
      const pull = this.level > this.swell ? 9 : 2.2;
      this.swell += (this.level - this.swell) * Math.min(1, step * pull);
      this.phase += step * this.swell * 3.2;
    }
    this.draw(step);
    if (document.hidden) return;
    if (now < this.until || this.swell > 0.004) this.frame = requestAnimationFrame((t) => this.tick(t));
    else this.last = undefined;
  }

  // The page snaps between layouts; the glass flows after it. A pane that shows
  // up splits off from the middle one, and a pane that leaves pours back in.
  follow(step) {
    const goals = new Map();
    for (const el of document.querySelectorAll('[data-glass]')) {
      const r = el.getBoundingClientRect();
      if (r.width < 2) continue;
      goals.set(el.dataset.glass, [r.left, r.top, r.width, r.height, parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0]);
    }
    const middle = goals.get('mid');
    const ease = step === null || this.calm.matches ? 1 : 1 - Math.exp(-step * 15);
    let moving = false;
    for (const name of new Set([...goals.keys(), ...this.panes.keys()])) {
      const goal = goals.get(name) ?? middle;
      if (!goal) { this.panes.delete(name); continue; }
      const from = this.panes.get(name) ?? (ease < 1 && this.panes.get('mid')) ?? goal;
      const pane = (from || goal).map((v, i) => v + (goal[i] - v) * ease);
      if (pane.some((v, i) => Math.abs(v - goal[i]) > 0.3)) {
        moving = true;
        this.panes.set(name, pane);
      } else if (goals.has(name)) this.panes.set(name, goal);
      else this.panes.delete(name);
    }
    return moving;
  }

  draw(step = null) {
    const { gl } = this;
    if (this.follow(this.still ? null : step)) this.until = Math.max(this.until, performance.now() + 100);
    const theme = THEMES[this.dark.matches ? 'dark' : 'light'];
    const size = [this.canvas.width, this.canvas.height];
    gl.viewport(0, 0, ...size);

    if (this.stale || this.swell > 0.004) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, this.target);
      gl.useProgram(this.pavement.id);
      const u = this.pavement.at;
      gl.uniform2f(u('size'), ...size);
      gl.uniform1f(u('scale'), this.scale);
      gl.uniform1f(u('phase'), this.phase);
      gl.uniform1f(u('swell'), this.swell);
      gl.uniform3f(u('stone0'), ...theme.stone);
      gl.uniform3fv(u('bands'), this.bands.flatMap((name) => theme[name]));
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.generateMipmap(gl.TEXTURE_2D);
      this.stale = false;
    }

    const boxes = new Float32Array(MAX * 4);
    const shapes = new Float32Array(MAX * 2);
    const panes = [...this.panes.values()].slice(0, MAX);
    const count = panes.length;
    panes.forEach((pane, i) => {
      boxes.set(pane.slice(0, 4), i * 4);
      shapes[i * 2] = Math.min(pane[4], pane[2] / 2, pane[3] / 2);
    });

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.useProgram(this.glass.id);
    const u = this.glass.at;
    gl.uniform2f(u('size'), ...size);
    gl.uniform1f(u('scale'), this.scale);
    gl.uniform4fv(u('box'), boxes);
    gl.uniform2fv(u('shape'), shapes);
    gl.uniform1i(u('count'), count);
    gl.uniform3f(u('tint'), ...theme.tint);
    gl.uniform1f(u('tintAmount'), theme.tintAmount);
    gl.uniform1f(u('rim'), theme.rim);
    gl.uniform1f(u('shade'), theme.shade);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

const bandsFor = (colour) => (MIX.includes(colour) ? [colour, colour, colour] : MIX);

function program(gl, frag) {
  const id = gl.createProgram();
  for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, frag]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, src);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader));
    gl.attachShader(id, shader);
  }
  gl.bindAttribLocation(id, 0, 'p');
  gl.linkProgram(id);
  const cache = {};
  return { id, at: (name) => (cache[name] ??= gl.getUniformLocation(id, name)) };
}
