// Notices when the date changes while a page is left open (past midnight in
// the user's time zone) and tells every page through the data service, so
// "today", "overdue" and the reminder sections are never a day behind.
//
// Checks once a minute and whenever the tab becomes visible again (a laptop
// waking from sleep). Emits { collection: 'all', action: 'day-change', today }.

/**
 * @param {object} p
 * @param {() => Promise<string>} p.getToday  'YYYY-MM-DD' in the user's time zone
 * @param {(event) => void} p.onChange
 * @param {Document} [p.doc]
 * @returns {() => void} stop
 */
export function startDayWatcher({
  getToday, onChange, doc = globalThis.document, intervalMs = 60_000,
  setIntervalFn = globalThis.setInterval?.bind(globalThis), clearIntervalFn = globalThis.clearInterval?.bind(globalThis),
}) {
  let last = null;
  const ready = Promise.resolve().then(getToday).then((t) => { last = t; }).catch(() => {});

  async function check() {
    await ready;
    let today;
    try {
      today = await getToday();
    } catch {
      return; // e.g. damaged data - the page already shows that error
    }
    if (last !== null && today !== last) {
      last = today;
      onChange({ collection: 'all', action: 'day-change', today });
    } else if (last === null) last = today;
  }

  const timer = setIntervalFn?.(check, intervalMs);
  const onVisible = () => (doc?.hidden ? undefined : check());
  doc?.addEventListener?.('visibilitychange', onVisible);
  return () => {
    clearIntervalFn?.(timer);
    doc?.removeEventListener?.('visibilitychange', onVisible);
  };
}
