const { app, BrowserWindow, clipboard, desktopCapturer, ipcMain, nativeTheme, net, protocol, screen, session, shell } = require('electron');
const { writeFile } = require('node:fs/promises');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const WEB = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(__dirname, '..');
const HOME = 'app://fala/';
const preload = path.join(__dirname, 'preload.js');

// A proper origin of its own, so the microphone and saved settings work.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

let home = null;
let pill = null;

function secure(win) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith(HOME)) e.preventDefault();
  });
}

function openHome() {
  if (home) {
    if (home.isMinimized()) home.restore();
    home.show();
    home.focus();
    return;
  }
  home = new BrowserWindow({
    width: 480,
    height: 860,
    minWidth: 340,
    minHeight: 480,
    autoHideMenuBar: true,
    backgroundColor: '#166a70',
    icon: path.join(WEB, 'icons/icon-512.png'),
    webPreferences: { preload },
  });
  secure(home);
  home.loadURL(`${HOME}index.html`);
  home.on('closed', () => (home = null));
}

function openPill() {
  if (pill) return pill.show();
  const { workArea } = screen.getPrimaryDisplay();
  pill = new BrowserWindow({
    width: 340,
    height: 60,
    x: workArea.x + workArea.width - 340 - 24,
    y: workArea.y + 24,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    webPreferences: { preload, backgroundThrottling: false },
  });
  // Above full-screen apps too.
  pill.setAlwaysOnTop(true, 'screen-saver');
  secure(pill);
  pill.loadURL(`${HOME}pill.html`);
  pill.on('closed', () => (pill = null));
}

const fromUs = (e) => e.senderFrame?.url.startsWith(HOME);
const on = (name, run) => ipcMain.on(name, (e, ...args) => fromUs(e) && run(...args));

on('pill:open', () => {
  openPill();
  home?.minimize();
});
on('pill:close', () => pill?.close());
on('home:open', openHome);
on('look', (look) => {
  const source = ['light', 'dark'].includes(look) ? look : 'system';
  if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source;
});
on('copy', (text) => clipboard.writeText(String(text)));
// Where the pill sits, so its panel opens towards the middle of the screen.
const spot = (box) => {
  const { workArea } = screen.getDisplayMatching(box);
  return {
    workArea,
    right: box.x + box.width / 2 > workArea.x + workArea.width / 2,
    low: box.y + box.height / 2 > workArea.y + workArea.height / 2,
  };
};
let facing = '';
ipcMain.on('pill:where', (e) => {
  if (fromUs(e) && pill) {
    const { right, low } = spot(pill.getBounds());
    facing = `${right ? 'right' : 'left'} ${low ? 'low' : 'high'}`;
  }
  e.returnValue = facing;
});
on('pill:shape', (raw) => {
  const { w: width, h: height } = JSON.parse(raw);
  if (!pill || !(width > 0 && height > 0)) return;
  const now = pill.getBounds();
  const { workArea } = spot(now);
  const w = Math.min(Math.round(width), 600);
  const h = Math.min(Math.round(height), workArea.height);
  const clamp = (v, low, high) => Math.max(low, Math.min(v, high));
  const x = facing.includes('right') ? now.x + now.width - w : now.x;
  const y = facing.includes('low') ? now.y + now.height - h : now.y;
  pill.setBounds({
    width: w,
    height: h,
    x: clamp(x, workArea.x, workArea.x + workArea.width - w),
    y: clamp(y, workArea.y, workArea.y + workArea.height - h),
  });
});
ipcMain.handle('save', async (e, name, data) => {
  if (!fromUs(e)) return;
  const file = path.join(app.getPath('downloads'), path.basename(String(name)));
  await writeFile(file, Buffer.from(data, 'base64'));
  shell.showItemInFolder(file);
});

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', openHome);

app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const file = path.normalize(path.join(WEB, decodeURIComponent(new URL(request.url).pathname)));
    if (!file.startsWith(WEB + path.sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(file).href);
  });

  const ours = (url) => url?.startsWith(HOME);
  const allowed = ['media', 'display-capture', 'clipboard-sanitized-write', 'screen-wake-lock', 'speaker-selection'];
  session.defaultSession.setPermissionRequestHandler((contents, permission, done) =>
    done(ours(contents.getURL()) && allowed.includes(permission)));
  session.defaultSession.setPermissionCheckHandler((contents, permission, origin) =>
    ours(`${origin.replace(/\/$/, '')}/`) && allowed.includes(permission));
  // "loopback" is everything Windows is playing. The picture is never used.
  session.defaultSession.setDisplayMediaRequestHandler(async (request, done) => {
    const [display] = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } });
    done(display ? { video: display, audio: 'loopback' } : {});
  });
  openHome();
});

app.on('window-all-closed', () => app.quit());
