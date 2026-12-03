/* Quota display. The figure comes from tado° (ratelimit header) through the main process with every
   IPC result; nothing here touches the network. Costs are estimated in the main process from memory. */
const KIND_NAMES = { connexion: 'connexion', pieces: 'pièces', historique: 'historique', commandes: 'commandes', autres: 'autres' };
const RESERVE_KEY = 'tadomngr.quotaReserve';
let quotaState = null;

Object.assign(messages, {
  QUOTA_EXHAUSTED: 'Quota tado° épuisé : aucune requête ne sera envoyée avant sa recharge.',
  QUOTA_INSUFFICIENT: 'Quota tado° insuffisant pour cette action aujourd’hui.',
  QUOTA_RESERVE_DECLINED: 'Lecture annulée pour préserver la réserve des commandes.',
  INVALID_RESERVE: 'Réserve invalide (entre 0 et 50).',
  RATE_LIMITED: 'Quota tado° atteint : aucune requête ne sera envoyée avant sa recharge.',
});

const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;
function wait(ms) {
  const minutes = Math.max(1, Math.round(ms / 60000));
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${String(minutes % 60).padStart(2, '0')}`;
}

function renderQuota(q = quotaState) {
  if (!q) return;
  quotaState = q;
  const box = $('quota');
  // No tado° quota in local mode: nothing reaches the cloud.
  box.hidden = $('toolbar').hidden || localMode;
  const now = Date.now();
  let text, level = 'ok', ratio = null;
  if (q.blockedUntil && q.blockedUntil > now) {
    text = `Quota tado° épuisé · rechargé vers ${new Date(q.blockedUntil).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })} (dans ${wait(q.blockedUntil - now)})`;
    level = 'out'; ratio = 0;
  } else if (q.remaining !== null) {
    text = `Quota tado° : ${plural(q.remaining, 'requête')} restante${q.remaining > 1 ? 's' : ''} aujourd’hui`
      + (q.limit ? ` sur ${q.limit}` : '') + (q.estimated ? ' (estimation)' : '');
    if (q.limit) ratio = q.remaining / q.limit;
    level = q.remaining <= q.reserve ? 'low' : 'ok';
  } else {
    text = 'Quota tado° : inconnu tant que tado° ne l’a pas indiqué';
  }
  $('quota-text').textContent = text;
  $('quota').dataset.level = level;
  $('quota-meter').hidden = ratio === null;
  if (ratio !== null) $('quota-fill').style.width = Math.round(Math.min(1, Math.max(0, ratio)) * 100) + '%';
  const parts = Object.entries(q.counts).filter(([, n]) => n > 0).map(([k, n]) => `${KIND_NAMES[k]} ${n}`);
  $('quota-local').textContent = `Tado° Manager depuis le démarrage : ${plural(q.total, 'requête')} API`
    + (parts.length ? ` (${parts.join(', ')})` : '') + ` · ${plural(q.auth, 'échange')} de connexion`;
  if (document.activeElement !== $('quota-reserve')) $('quota-reserve').value = String(q.reserve);
}

// Shows what the next "Actualiser" / "Charger" will cost, from memory, without any request.
async function updateCosts() {
  if (!activeHome) return;
  const label = c => c.requests === 0 ? 'gratuit (en mémoire)' : `${c.atLeast ? 'au moins ' : '≈ '}${plural(c.requests, 'requête')}`;
  try {
    const refreshCost = await call('estimate', 'snapshot', [activeHome.id, activeHome.generation]);
    $('refresh-cost').textContent = label(refreshCost);
    if (!$('history').hidden && $('day').value) {
      const historyCost = await call('estimate', 'history', [activeHome.id, activeHome.generation, $('day').value]);
      $('history-cost').textContent = 'Charger ce jour : ' + label(historyCost)
        + ' · jours passés gardés en mémoire jusqu’à la déconnexion';
    }
  } catch { /* estimates are informative only */ }
}

$('quota-reserve').addEventListener('change', async () => {
  const value = Number($('quota-reserve').value);
  try {
    await call('setReserve', value);
    localStorage.setItem(RESERVE_KEY, String(value));
  } catch (error) { say(messages[error.message] || messages.INVALID_RESERVE, true); }
});
$('day').addEventListener('change', updateCosts);
// Restore the reserve chosen earlier (a preference, not account data), then keep the countdown fresh.
(async () => {
  const saved = Number(localStorage.getItem(RESERVE_KEY));
  if (localStorage.getItem(RESERVE_KEY) !== null && Number.isInteger(saved)) {
    try { await call('setReserve', saved); } catch { localStorage.removeItem(RESERVE_KEY); }
  }
  try { renderQuota(await call('quota')); } catch { /* not critical */ }
})();
setInterval(() => renderQuota(), 30000);
