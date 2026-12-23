// Keep the live display visible and updating while the modal absorbs stray touches.
export function touchLock(button) {
  const shield = document.createElement('dialog');
  shield.id = 'touch-shield';
  shield.setAttribute('aria-label', 'Touch controls locked');
  const unlock = document.createElement('button');
  unlock.type = 'button';
  unlock.textContent = 'Hold to unlock';
  shield.append(unlock);
  document.body.append(shield);
  let timer;
  function cancel() {
    clearTimeout(timer);
    unlock.classList.remove('holding');
  }
  function hold() {
    cancel();
    unlock.classList.add('holding');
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
