// Prismix on the home screen of a phone without the app: its own icon, no address bar. Android browsers can offer it with a button;
// Safari has no such call, so the steps are shown instead.

/** 'ios' | 'android' | '' (a computer, or already opened from the home screen). */
export function installKind(nav = navigator, standalone = matchMedia('(display-mode: standalone)').matches) {
  if (standalone || nav.standalone) return '';
  if (/iPhone|iPad|iPod/.test(nav.userAgent) || (/Mac/.test(nav.userAgent) && nav.maxTouchPoints > 1)) return 'ios'; // an iPad calls itself a Mac
  return /Android/.test(nav.userAgent) ? 'android' : '';
}

const STEPS = {
  ios: 'Tap Share at the edge of the screen, then "Add to Home Screen". Prismix opens from its own icon, full screen. It asks for your name and part once more there.',
  android: 'Open the browser menu (⋮), then "Add to Home screen" or "Install app".',
};

export function watchInstall({ row, button, how, hint }) {
  const kind = installKind();
  if (!kind) return;
  let offer = null; // the browser's own install prompt, when it gives one
  addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); offer = e; });
  addEventListener('appinstalled', () => { row.hidden = how.hidden = hint.hidden = true; });
  row.hidden = false;
  how.textContent = STEPS[kind];
  button.onclick = () => {
    if (offer) { offer.prompt(); offer = null; return; }
    how.hidden = !how.hidden;
  };
  if (kind === 'ios') { hint.textContent = 'Use it often? Tap Share, then "Add to Home Screen": Prismix gets its own icon.'; hint.hidden = false; }
}
