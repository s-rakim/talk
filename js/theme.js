// Loaded before anything is drawn, so the page never flashes the wrong theme.
(() => {
  const root = document.documentElement;
  const system = matchMedia('(prefers-color-scheme: dark)');
  const read = (name, allowed) => {
    try {
      const value = JSON.parse(localStorage.getItem(`fala.${name}`));
      return allowed.includes(value) ? value : allowed[0];
    } catch {
      return allowed[0];
    }
  };
  const apply = () => {
    const look = read('look', ['auto', 'light', 'dark']);
    const dark = look === 'dark' || (look === 'auto' && system.matches);
    root.classList.toggle('dark', dark);
    root.dataset.waves = read('waves', ['green', 'blue', 'lilac']);
    const bar = { green: '#166a6f', blue: '#215da7', lilac: '#907cc7' }[root.dataset.waves];
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0e1a20' : bar);
    window.FalaNative?.look?.(look, dark);
    dispatchEvent(new Event('themechange'));
  };
  window.applyTheme = apply;
  system.addEventListener('change', apply);
  // Keeps the pill and the main window in step.
  addEventListener('storage', apply);
  apply();
})();
