// Browser-notification status and controls, with clear permission handling.
// Shared by the Reminders page and Settings.

import { html, render, on } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { toast } from '../ui/toast.js';
import {
  notificationCapabilityNow, requestNotificationPermission, showBrowserNotification, clearNotificationFailure,
} from '../services/notification-service.js';

const LIMIT_NOTE = 'Notifications appear only while Connection Manager is open in a browser tab. Reminders when the app is closed need a server and are planned for after Phase 2.';

function view(state, enabled, platform) {
  switch (state) {
    case 'needs-app':
      return platform === 'ios'
        ? {
          tone: 'neutral', icon: 'smartphone', title: 'Not available in this browser on iPhone and iPad',
          text: 'On iPhone and iPad, browser notifications only work for web apps added to the Home Screen. Installing Connection Manager is planned for a later step, so for now you get in-app reminders, the daily summary and the Reminders count while the app is open.',
          actions: '',
        }
        : {
          tone: 'neutral', icon: 'smartphone', title: 'Not available in this browser on Android yet',
          text: 'On Android, Chrome only shows notifications for web apps that are installed on the phone. Installing Connection Manager is planned for a later step, so for now you get in-app reminders, the daily summary and the Reminders count while the app is open.',
          actions: '',
        };
    case 'failed':
      return {
        tone: 'warning', icon: 'bell', title: 'Your browser could not show a notification',
        text: 'Browser notifications are treated as off so the app never claims they work. In-app reminders still work. This can happen when the browser or the operating system blocks notifications.',
        actions: html`<button type="button" class="btn btn-secondary btn-sm" data-notify-action="retry">${icon('refresh-cw', 'size-4')} Try again</button>`,
      };
    case 'unsupported':
      return { tone: 'neutral', icon: 'bell', title: 'Not available in this browser', text: 'This browser cannot show notifications. In-app reminders still work.', actions: '' };
    case 'insecure':
      return { tone: 'neutral', icon: 'lock', title: 'Not available on this address', text: 'Browsers only allow notifications on secure pages. Open the app at http://localhost to use them.', actions: '' };
    case 'denied':
      return {
        tone: 'warning', icon: 'bell', title: 'Blocked by your browser',
        text: html`To allow them: click the icon to the left of the address bar, open <strong>Site settings</strong>, set <strong>Notifications</strong> to <strong>Allow</strong>, then reload this page.`,
        actions: html`<button type="button" class="btn btn-secondary btn-sm" data-notify-action="recheck">${icon('refresh-cw', 'size-4')} I've changed it</button>`,
      };
    case 'granted':
      return enabled
        ? {
          tone: 'success', icon: 'bell-ring', title: 'Browser notifications are on',
          text: 'You will be notified about due reminders and get a daily summary at your reminder time.',
          actions: html`<button type="button" class="btn btn-secondary btn-sm" data-notify-action="test">${icon('bell', 'size-4')} Send test notification</button>
            <button type="button" class="btn btn-ghost btn-sm" data-notify-action="disable">Turn off</button>`,
        }
        : {
          tone: 'neutral', icon: 'bell', title: 'Browser notifications are off',
          text: 'Your browser allows them, but they are turned off in Connection Manager.',
          actions: html`<button type="button" class="btn btn-primary btn-sm" data-notify-action="enable">${icon('bell-ring', 'size-4')} Turn on</button>`,
        };
    default: // 'default' - not asked yet
      return {
        tone: 'brand', icon: 'bell', title: 'Get browser notifications',
        text: 'Be reminded about follow-ups, birthdays and calls due today. Your browser will ask for permission.',
        actions: html`<button type="button" class="btn btn-primary btn-sm" data-notify-action="enable">${icon('bell-ring', 'size-4')} Turn on notifications</button>`,
      };
  }
}

const TONES = {
  success: 'bg-success-soft text-success-fg',
  warning: 'bg-warning-soft text-warning-fg',
  brand: 'bg-brand-soft text-brand-fg',
  neutral: 'bg-surface-3 text-ink-muted',
};

/**
 * Renders into `container` and keeps itself up to date.
 * @param {object} p { container, data, compact }
 */
export function mountNotificationPanel({ container, data, compact = false }) {
  let settings = null;

  async function draw() {
    try {
      settings = await data.settings.get();
    } catch (err) {
      render(container, html`<p class="text-sm text-danger-fg" role="alert">${err.message}</p>`);
      return;
    }
    const { state, platform } = notificationCapabilityNow();
    const v = view(state, settings.notifications_enabled, platform);
    render(container, html`
      <div class="flex flex-col gap-3 sm:flex-row sm:items-start" data-notify-state="${state}" data-notify-enabled="${String(Boolean(settings.notifications_enabled))}">
        <span class="grid size-10 shrink-0 place-items-center rounded-xl ${TONES[v.tone]}" aria-hidden="true">${icon(v.icon, 'size-5')}</span>
        <div class="min-w-0 flex-1">
          <p class="font-medium text-ink" data-notify-title>${v.title}</p>
          <p class="mt-0.5 text-sm text-ink-muted">${v.text}</p>
          ${compact ? '' : html`<p class="mt-2 text-xs text-ink-subtle">${LIMIT_NOTE}</p>`}
        </div>
        ${v.actions ? html`<div class="flex shrink-0 flex-wrap gap-2">${v.actions}</div>` : ''}
      </div>
      ${compact ? html`<p class="mt-3 text-xs text-ink-subtle">${LIMIT_NOTE}</p>` : ''}
    `);
  }

  on(container, 'click', '[data-notify-action]', async (_e, btn) => {
    const action = btn.dataset.notifyAction;
    try {
      if (action === 'enable') {
        const state = await requestNotificationPermission();
        if (state === 'granted') {
          await data.settings.update({ notifications_enabled: true });
          toast('Browser notifications turned on.');
        } else if (state === 'denied') {
          toast('Notifications were blocked. You can allow them in your browser\'s site settings.', { type: 'warning' });
        } else if (state !== 'default') {
          toast('Notifications are not available here.', { type: 'info' });
        }
      } else if (action === 'disable') {
        await data.settings.update({ notifications_enabled: false });
        toast('Browser notifications turned off.', { type: 'info' });
      } else if (action === 'test') {
        try {
          await showBrowserNotification({ title: 'Test notification', body: 'Notifications from Connection Manager are working.', tag: 'cm-test', url: 'pages/reminders.html' });
          toast('Test notification sent.');
        } catch {
          toast('Your browser could not show the notification. See the explanation in the notification settings.', { type: 'warning' });
        }
      } else if (action === 'retry') {
        clearNotificationFailure();
        try {
          await showBrowserNotification({ title: 'Test notification', body: 'Notifications from Connection Manager are working.', tag: 'cm-test', url: 'pages/reminders.html' });
          toast('Test notification sent.');
        } catch {
          toast('Your browser still could not show a notification.', { type: 'warning' });
        }
      }
    } catch (err) {
      toast(err.message, { type: 'error' });
    }
    await draw();
  });

  draw();
  const unsubscribe = data.subscribe(() => draw());
  document.addEventListener('notify:changed', draw);
  return { redraw: draw, unsubscribe: () => { unsubscribe(); document.removeEventListener('notify:changed', draw); } };
}
