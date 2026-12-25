// Keep the live display visible and updating while the modal absorbs stray touches.
export function touchLock(button) {
  const shield = document.createElement('dialog');
  shield.id = 'touch-shield';
  shield.setAttribute('aria-label', 'Touch controls locked');
  const wrap = document.createElement('div');
  wrap.className = 'tl-wrap';
  const unlock = document.createElement('button');
  unlock.type = 'button';
  unlock.setAttribute('aria-label', 'Hold to unlock');
  unlock.title = 'Hold to unlock';
  unlock.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2"/><path class="tl-shackle" d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>';
  const bar = document.createElement('div');
  bar.className = 'tl-bar';
  bar.innerHTML = '<i></i>';
  wrap.append(unlock, bar);
  shield.append(wrap);
  document.body.append(shield);
  let timer;
  function cancel() {
    clearTimeout(timer);
    wrap.classList.remove('holding');
  }
  function hold() {
    cancel();
    void bar.offsetWidth; // restart the 1.5s fill if held again right away
    wrap.classList.add('holding');
    timer = setTimeout(() => { cancel(); shield.close(); }, 1500);
  }
  button.onclick = () => {
    button.closest('dialog')?.close();
    shield.showModal();
  };
  shield.oncancel = (e) => e.preventDefault();
  unlock.onpointerdown = (e) => { if (e.isPrimary && e.button === 0) hold(); };
  unlock.onpointerup = unlock.onpointercancel = unlock.onpointerleave = cancel;
  unlock.oncontextmenu = (e) => e.preventDefault();
  unlock.onblur = cancel;
  window.addEventListener('blur', cancel);
  window.addEventListener('keydown', (e) => {
    if (!shield.open) return;
    e.stopImmediatePropagation();
    e.preventDefault();
    if (!e.repeat && ['Enter', ' '].includes(e.key)) hold();
  }, true);
  window.addEventListener('keyup', (e) => {
    if (shield.open && ['Enter', ' '].includes(e.key)) { cancel(); e.stopImmediatePropagation(); }
  }, true);
  return () => shield.open;
}
