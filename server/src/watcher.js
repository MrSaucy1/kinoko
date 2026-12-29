// Watches the library folders so new or removed files show up within about a
// minute. inotify does not see changes on every network share (NFS/SMB), so
// the periodic scan in index.js stays as the safety net. A share that is
// unmounted and mounted again is another folder under the same name, which the
// old watch does not see; checkRoots() notices that and starts over.
import fs from 'node:fs';
import { db, json } from './db.js';

/** Collapses a burst of calls into one, `wait` ms after the last. */
export function debounce(fn, wait) {
  let timer = null;
  const d = () => { clearTimeout(timer); timer = setTimeout(() => { timer = null; fn(); }, wait); timer.unref?.(); };
  d.cancel = () => { clearTimeout(timer); timer = null; };
  d.pending = () => timer !== null;
  return d;
}

const watchers = new Map();   // root -> FSWatcher
const ids = new Map();        // root -> which folder it was when last looked at (null: not there)
const idOf = async (root) => { try { const st = await fs.promises.stat(root); return `${st.dev}:${st.ino}`; } catch { return null; } };
export const watchState = { roots: [], failed: [] };

/** (Re)starts watching the current library roots. Safe to call any time libraries change. */
export function watchLibraries(onChange, { wait = 30_000 } = {}) {
  const trigger = debounce(onChange, wait);
  const roots = new Set();
  for (const lib of db.prepare('SELECT paths FROM libraries').all()) for (const r of json(lib.paths, [])) roots.add(r);
  for (const [root, w] of watchers) if (!roots.has(root)) { w.close(); watchers.delete(root); }
  for (const root of ids.keys()) if (!roots.has(root)) ids.delete(root);
  watchState.failed = [];
  for (const root of roots) {
    if (watchers.has(root)) continue;
    try {
      const w = fs.watch(root, { recursive: true, persistent: false }, (event, name) => {
        // Hidden and temporary files (downloads in progress, Synology metadata) are not worth a scan.
        if (name && /(^|\/)(\.|@eaDir)|\.(part|tmp|!qB|crdownload)$/i.test(String(name))) return;
        trigger();
      });
      w.on('error', () => { try { w.close(); } catch { /* gone */ } watchers.delete(root); });
      watchers.set(root, w);
    } catch { watchState.failed.push(root); }
  }
  watchState.roots = [...watchers.keys()];
  return trigger;
}

let checking = false;
/**
 * Looks whether every library folder is still the same one. One that came back or was replaced is
 * watched anew and reported through `onChange`. A share that hangs only holds up this check.
 */
export async function checkRoots(onChange, opts) {
  if (checking) return;
  checking = true;
  try {
    let changed = false, lost = false;
    for (const root of new Set(db.prepare('SELECT paths FROM libraries').all().flatMap((l) => json(l.paths, [])))) {
      const id = await idOf(root), was = ids.get(root);
      ids.set(root, id);
      if (id === null) { const w = watchers.get(root); if (w) { w.close(); watchers.delete(root); } continue; }
      if (was !== undefined && was !== id) { changed = true; const w = watchers.get(root); if (w) { w.close(); watchers.delete(root); } }
      if (!watchers.has(root)) lost = true;
    }
    if (changed || lost) { const trigger = watchLibraries(onChange, opts); if (changed) trigger(); }
  } finally { checking = false; }
}

export function stopWatching() { for (const w of watchers.values()) { try { w.close(); } catch { /* gone */ } } watchers.clear(); watchState.roots = []; }
