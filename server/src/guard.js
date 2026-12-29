// Work that nobody waits for (timers, events of a child process, loose
// promises) has no request to report an error to. Without a catch such an
// error ends the whole server, so it all goes through here.

/** Wraps `fn` so that an error, thrown or rejected, is logged instead of thrown on. */
export function guarded(name, fn) {
  return (...args) => {
    const fail = (e) => console.error(`[${name}]`, e?.message || e);
    try { const r = fn(...args); return typeof r?.then === 'function' ? r.catch(fail) : r; } catch (e) { fail(e); return undefined; }
  };
}
export const every = (ms, name, fn) => setInterval(guarded(name, fn), ms).unref();
export const after = (ms, name, fn) => setTimeout(guarded(name, fn), ms).unref();
