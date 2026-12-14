// Cover images that never show the browser's empty-image glyph: the box is a quiet placeholder, the picture fades in once decoded,
// a failed load is retried once, then falls back to YouTube's thumbnail. Above-the-fold covers load eagerly; the rest lazily.

const UPLOAD = /^u-[0-9a-f]{9}$/;
export const isUpload = (id) => UPLOAD.test(id);
export const ytThumb = (id) => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

/** Point `img` at the song's cover. `local` overrides the saved-file URL (e.g. one carrying a pairing key); `eager` skips lazy loading. */
export function paintCover(img, id, { eager = false, local = `/media/${id}/thumb.jpg` } = {}) {
  img.classList.add('cv');
  img.classList.remove('ok', 'none');
  img.decoding = 'async';
  img.loading = eager ? 'eager' : 'lazy';
  if (eager) img.fetchPriority = 'high';
  let tries = 0;
  const shown = () => img.classList.add('ok');
  img.onload = shown;
  img.onerror = () => {
    tries += 1;
    if (tries === 1 && !isUpload(id)) img.src = ytThumb(id);
    else if (tries === 1) setTimeout(() => { img.src = `${local}${local.includes('?') ? '&' : '?'}r=1`; }, 800); // an upload has no YouTube twin: one more try
    else img.classList.add('none');
  };
  img.src = local;
  if (img.complete && img.naturalWidth) shown();
  return img;
}

/** A playlist's cover: its own picture (imported with it, or set by hand) when it has one, else the first song's cover. */
export function paintPlaylistCover(img, pl, { eager = false } = {}) {
  const first = pl.items[0];
  if (!pl.cover) return first ? paintCover(img, first.id, { eager }) : img;
  img.classList.add('cv');
  img.classList.remove('ok', 'none');
  img.decoding = 'async';
  img.loading = eager ? 'eager' : 'lazy';
  img.onload = () => img.classList.add('ok');
  img.onerror = () => { if (first) paintCover(img, first.id, { eager }); else img.classList.add('none'); }; // a dead link falls back to a song's cover
  img.src = pl.cover;
  if (img.complete && img.naturalWidth) img.classList.add('ok');
  return img;
}

/** A picked image file as a small JPEG data URL (at most 480 px on the long side), so it stays light to sync everywhere. */
export async function coverFromFile(file) {
  if (!file || !file.type.startsWith('image/')) throw new Error('Pick an image file');
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(bmp.width * k));
  c.height = Math.max(1, Math.round(bmp.height * k));
  c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
  bmp.close?.();
  const url = c.toDataURL('image/jpeg', 0.85);
  if (url.length > 200000) throw new Error('That picture is too detailed to keep; try another');
  return url;
}
