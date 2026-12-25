// What a song is called on screen: YouTube titles carry the artist, "Official Video" and the like; the player shows the song and who plays it.

import { isUpload } from './cover.js';

const NOISE = 'official|officiall?y|lyrics?|lyric video|audio|video|clip|visuali[sz]er|karaoke|subtitles|4k|hd|hq|mv|m/v|клип|премьера|официальн\\S*|неофициальн\\S*|видео|аудио|текст|караоке|субтитр\\S*';
const BRACKET = new RegExp(`\\s*[([{][^)\\]}]*(?<![\\p{L}\\p{N}])(?:${NOISE})(?![\\p{L}\\p{N}])[^)\\]}]*[)\\]}]\\.?`, 'giu');
const TAIL = new RegExp(`[\\s,·]+(?:official\\s+(?:music\\s+|lyric\\s+)?(?:video|audio)|lyric\\s+video|hd|hq|4k|(?:hd\\s+)?remastered)\\s*$`, 'iu');
const DASH = /\s+[-–—]\s+/;
const key = (s) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');

/** 'Artist - Song (Official Video)' by a channel -> { title: 'Song', artist: 'Artist' }. */
export function songName(raw, channel = '') {
  const by = (channel || '').replace(/\s+[-–—]\s+Topic$/i, '').replace(/VEVO$/, '').trim();
  let t = (raw || '').normalize('NFC').split(/\s+\|\s*|\s*\|\s+/)[0].replace(BRACKET, ' ');
  for (let k = 0; k < 2; k++) t = t.replace(TAIL, '');
  t = t.replace(/\s+/g, ' ').trim();
  const unquote = (s) => s.replace(/^["“«](.*)["”»]$/u, '$1').trim();
  const parts = t.split(DASH);
  let title = t, artist = by;
  if (parts.length > 1 && parts[0] && parts[1]) {
    const rest = parts.slice(1).join(' – ');
    const other = key(parts[1].replace(/[([].*$/, ''));
    if (by && key(parts[0]) !== key(by) && other === key(by)) title = parts[0]; // 'Song - Artist (… Cover)'
    else [artist, title] = [parts[0], rest];
  }
  title = unquote(title);
  return { title: title || (raw || '').trim(), artist };
}

/** The same for a song of the library: an uploaded file keeps the name the user gave it. */
export const nameOf = (id, meta) => (isUpload(id) ? { title: meta.title, artist: meta.channel || '' } : songName(meta.title, meta.channel));

/** Window title while a song is open. */
export const windowTitle = ({ title, artist }) => `${title}${artist ? ` – ${artist}` : ''} · Prismix`;
