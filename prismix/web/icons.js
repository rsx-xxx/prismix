// Gives every text button a symbol that says what it does: the label picks the icon (first match wins), icons.css draws it.
// Buttons made later (dialogs, lists) are picked up as they appear. A button can opt out with data-i="" or choose with data-i="name".
const RULES = [
  [/^split lead|backing voices|vocal/i, 'mic'],
  [/^split|^process|into stems/i, 'scissors'],
  [/upgrade|redo|reprocess/i, 'sparkles'],
  [/transcribe|check tab|recogni[sz]e|analy[sz]e|check .* against/i, 'wand'],
  [/check for updates|try again|search again|^refresh|^reload/i, 'refresh'],
  [/install update|^download|^get /i, 'download'],
  [/^upload|^import|^add file/i, 'upload'],
  [/folder/i, 'folder'],
  [/cloud/i, 'cloud'],
  [/sign out|disconnect|log out|leave/i, 'logout'],
  [/sign in|connect|^join|log in|make a code|set up/i, 'login'],
  [/show qr|qr/i, 'qr'],
  [/^show$|shortcuts/i, 'keyboard'],
  [/^stop$/i, 'stop'],
  [/^cancel|^close|^clear|^off$|^dismiss|^later/i, 'x'],
  [/^delete|^remove/i, 'trash'],
  [/^rename|^edit/i, 'pencil'],
  [/copy/i, 'copy'],
  [/^save|^apply|^allow|in sync|^done|^ok$/i, 'check'],
  [/^add|^create|^new/i, 'plus'],
  [/^search|^find/i, 'search'],
  [/export/i, 'file'],
  [/^record/i, 'record'],
  [/playlists?/i, 'list'],
  [/^band/i, 'users'],
  [/sources?/i, 'link'],
  [/cover/i, 'image'],
  [/^dock/i, 'dock'],
  [/^reset|^undo/i, 'undo'],
  [/^load more|^more/i, 'chevron-down'],
  [/^back|^←|^‹/i, 'arrow-left'],
  [/^open/i, 'external'],
  [/^piano$|^keys$/i, 'keys'],
  [/^tabs?$/i, 'tab'],
  [/^score$|^notation$/i, 'score'],
  [/github/i, 'github'],
  [/lock/i, 'lock'],
  [/^notes$/i, 'pin'],
  [/^pause$/i, 'pause'],
  [/^listen|^play/i, 'play'],
  [/^tuner$/i, 'sliders'],
  [/^select all|^on$/i, 'check'],
  [/^original audio|^all stems/i, 'download'],
  [/^re-?sync|^sync/i, 'refresh'],
  [/chords|music/i, 'music'],
  [/sound off/i, 'volume-x'],
];

const SKIP = '.icon-btn, [data-i], .tog, .chip, summary, kbd, [role="tab"], select, option';

function mark(btn) {
  if (!(btn instanceof HTMLElement) || btn.dataset.i !== undefined || btn.matches(SKIP) || btn.querySelector('svg, img')) return;
  const label = (btn.textContent || '').trim().replace(/[…]+$/, '');
  if (label.length < 2 || /^[×✕‹›+−–-]$/.test(label)) return;
  const rule = RULES.find(([re]) => re.test(label));
  if (rule) btn.dataset.i = rule[1];
}

const scan = (root) => {
  if (!(root instanceof Element)) return;
  if (root.matches('.btn, .btn-line')) mark(root);
  root.querySelectorAll('.btn, .btn-line').forEach(mark);
};

export function wireIcons(root = document.body) {
  scan(root);
  new MutationObserver((list) => {
    for (const m of list) {
      m.addedNodes.forEach(scan);
      if (m.type === 'characterData' || m.type === 'childList') scan(m.target.parentElement || m.target);
    }
  }).observe(root, { childList: true, subtree: true, characterData: true });
}
