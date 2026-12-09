// Start-up for every protected page in /pages.
//
//   const { user, data } = await startApp();
//
// 1. Requires a signed-in user (otherwise redirects to sign-in and never resolves).
// 2. Creates the data service for that user.
// 3. Shows any one-time message left by the previous page.
// 4. Starts the reminder notifier (in-app summary, browser notifications, nav count).

import { authService, redirectToLogin, takeFlash } from '../services/auth-service.js';
import { createDataService } from '../services/data-service.js';
import { toast } from '../ui/toast.js';
import { startNotifier } from '../services/notification-service.js';

export async function startApp() {
  const user = await authService.getUser(); // asynchronous auth contract (P2)
  if (!user) {
    redirectToLogin();
    return new Promise(() => {}); // page stops here while the browser navigates
  }
  const data = createDataService(user);
  // The current day, for tests and debugging (updated when the date changes).
  const markToday = (t) => { document.documentElement.dataset.today = t; };
  data.settings.today().then(markToday).catch(() => {});
  data.subscribe((e) => { if (e.action === 'day-change') markToday(e.today); });
  const flash = takeFlash();
  if (flash) queueMicrotask(() => toast(flash.message, { type: flash.type }));
  // Reminders while the app is open (in-app summary + browser notifications).
  const onReminders = location.pathname.endsWith('/reminders.html');
  startNotifier({
    data,
    userId: user.id,
    onInApp: ({ title, body }) => toast(`${title}: ${body}`, {
      type: 'info',
      duration: 10000,
      action: onReminders ? null : { label: 'View', onClick: () => { location.href = 'reminders.html'; } },
    }),
  });
  return { user, data };
}
