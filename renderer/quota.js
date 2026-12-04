/* Quota display. The figure comes from tado° (ratelimit header) through the main process with every
   IPC result; nothing here touches the network. Costs are estimated in the main process from memory. */
const KINDS = ['connexion', 'pieces', 'historique', 'commandes', 'autres'];
const RESERVE_KEY = 'tadomngr.quotaReserve';
let quotaState = null;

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
    text = t('quota.out', { time: new Date(q.blockedUntil).toLocaleTimeString(locale(), { hour: '2-digit', minute: '2-digit' }), wait: wait(q.blockedUntil - now) });
    level = 'out'; ratio = 0;
  } else if (q.remaining !== null) {
    text = t('quota.left', { n: q.remaining, limit: q.limit, estimated: q.estimated });
    if (q.limit) ratio = q.remaining / q.limit;
    level = q.remaining <= q.reserve ? 'low' : 'ok';
  } else {
    text = t('quota.unknown');
  }
  $('quota-text').textContent = text;
  $('quota').dataset.level = level;
  $('quota-meter').hidden = ratio === null;
  if (ratio !== null) $('quota-fill').style.width = Math.round(Math.min(1, Math.max(0, ratio)) * 100) + '%';
  const parts = Object.entries(q.counts).filter(([, n]) => n > 0).map(([k, n]) => `${KINDS.includes(k) ? t('kind.' + k) : k} ${n}`);
  $('quota-local').textContent = t('quota.session', { total: q.total, parts: parts.join(', '), auth: q.auth });
  if (document.activeElement !== $('quota-reserve')) $('quota-reserve').value = String(q.reserve);
}

// Shows what the next "Refresh" / "Load" will cost, from memory, without any request.
async function updateCosts() {
  if (!activeHome) return;
  const label = c => c.requests === 0 ? t('quota.free') : t('quota.cost', { atLeast: c.atLeast, n: c.requests });
  try {
    const refreshCost = await call('estimate', 'snapshot', [activeHome.id, activeHome.generation]);
    $('refresh-cost').textContent = label(refreshCost);
    if (!$('history').hidden && $('day').value) {
      const historyCost = await call('estimate', 'history', [activeHome.id, activeHome.generation, $('day').value]);
      $('history-cost').textContent = t('quota.historyCost', { cost: label(historyCost) });
    }
  } catch { /* estimates are informative only */ }
}

$('quota-reserve').addEventListener('change', async () => {
  const value = Number($('quota-reserve').value);
  try {
    await call('setReserve', value);
    localStorage.setItem(RESERVE_KEY, String(value));
  } catch (error) { say(message(error.message) || message('INVALID_RESERVE'), true); }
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
