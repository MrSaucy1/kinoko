// How somebody likes the player: subtitle looks, skipping, statistics. Kept per account, so it is the same on
// every browser they sign in on. Stored in the settings table; `since` ties it to the account, not to its number.
import { db, settings, HttpError } from './db.js';
import { requireUser } from './auth.js';

const CHOICES = {
  subSize: ['small', 'normal', 'large', 'huge'],
  subBackground: ['none', 'shadow', 'box'],
  subColor: ['white', 'yellow'],
  subPosition: ['low', 'high'],
};
const DEFAULTS = { subSize: 'normal', subBackground: 'box', subColor: 'white', subPosition: 'low', forcedSubs: true, autoNext: true, stats: false };

const keyOf = (user) => `player_prefs_${Number(user.id)}`;
const since = (user) => db.prepare('SELECT created_at FROM users WHERE id = ?').get(user.id)?.created_at || 0;
export function prefsOf(user) {
  const kept = settings.get(keyOf(user), null);
  return { ...DEFAULTS, ...(kept && kept.since === since(user) ? kept.prefs : {}) };
}

export default async function routes(app) {
  app.get('/api/player/prefs', { preHandler: requireUser }, async (req) => prefsOf(req.user));
  app.put('/api/player/prefs', { preHandler: requireUser }, async (req) => {
    const next = prefsOf(req.user);
    for (const [k, v] of Object.entries(req.body && typeof req.body === 'object' ? req.body : {})) {
      if (!Object.hasOwn(DEFAULTS, k)) continue;
      if (Object.hasOwn(CHOICES, k) ? !CHOICES[k].includes(v) : typeof v !== 'boolean') throw new HttpError(400, 'Deze keuze bestaat niet.');
      next[k] = v;
    }
    settings.set(keyOf(req.user), { since: since(req.user), prefs: next });
    return next;
  });
}
