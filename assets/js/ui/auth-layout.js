// Shared layout and helpers for the sign-in screens (index, register,
// forgot-password, reset-password). Every screen shows a prominent
// "Demo mode - not real authentication" notice while DATA_MODE is 'demo'.

import { isDemoMode } from '../core/config.js';
import { html, render, on, qs, uniqueId } from './dom.js';
import { icon } from './icons.js';
import { passwordStrength } from '../domain/validation.js';

export function demoAuthNotice() {
  if (!isDemoMode()) return '';
  return html`
    <div class="mb-6 rounded-xl border border-warning/30 bg-warning-soft p-4 text-warning-fg" role="note" data-demo-auth-notice>
      <p class="flex items-center gap-2 text-sm font-semibold">${icon('flask-conical', 'size-4')} Demo mode - not real sign-in</p>
      <p class="mt-1 text-xs leading-relaxed">
        Accounts are stored only in this browser and are <strong>not secure</strong>. Don't use a real password.
        Real accounts arrive when the database is connected in Phase 2.
      </p>
      ${globalThis.isSecureContext === false ? html`<p class="mt-2 text-xs leading-relaxed" data-insecure-notice>
        This address is not secure (not localhost or https), so passwords are protected only weakly here. Open the app on http://localhost instead.
      </p>` : ''}
    </div>
  `;
}

const FEATURES = [
  ['calendar-clock', 'Scheduling from real calls', 'The next call is planned from the day you actually spoke.'],
  ['phone-call', "Today's call list", 'See who to call, who is overdue and who is coming up.'],
  ['bell-ring', 'Reminders & follow-ups', 'Never forget a call back, birthday or important date.'],
];

/** Renders the two-column auth layout into <main id="main">. */
export function renderAuthLayout({ title, subtitle = '', body }) {
  const main = document.getElementById('main');
  main.className = 'grid min-h-dvh lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]';
  render(
    main,
    html`
      <section class="relative hidden overflow-hidden bg-linear-to-br from-indigo-600 via-violet-600 to-sky-500 p-12 text-white lg:flex lg:flex-col" aria-hidden="true">
        <!-- Illustration (local SVG), faded so it stays in the background; a soft dark
             overlay at the bottom keeps the text readable. -->
        <img src="assets/images/auth-visual.svg" alt="" class="pointer-events-none absolute inset-0 size-full object-cover opacity-60" />
        <div class="pointer-events-none absolute inset-0 bg-linear-to-t from-indigo-950/75 via-indigo-900/25 to-transparent"></div>
        <div class="relative flex items-center gap-3">
          <img src="assets/icons/icon.svg" alt="" class="size-10 rounded-xl ring-1 ring-white/30" />
          <span class="text-lg font-semibold tracking-tight">Connection Manager</span>
        </div>
        <div class="relative mt-auto max-w-md">
          <h2 class="text-4xl leading-tight font-semibold tracking-tight">Stay close to the people who matter.</h2>
          <p class="mt-4 text-base text-indigo-50">A calm, simple way to remember who to call - and when.</p>
          <ul class="mt-10 space-y-5">
            ${FEATURES.map(([ic, t, d]) => html`
              <li class="flex gap-4">
                <span class="grid size-10 shrink-0 place-items-center rounded-xl bg-white/15 ring-1 ring-white/25 backdrop-blur-sm">${icon(ic, 'size-5')}</span>
                <span><span class="block font-medium">${t}</span><span class="block text-sm text-indigo-50/90">${d}</span></span>
              </li>`)}
          </ul>
        </div>
        <p class="relative mt-12 text-xs text-indigo-100" data-auth-footnote>${isDemoMode() ? 'Phase 1 preview · data stays on this device' : 'Your data is saved to your account'}</p>
      </section>

      <section class="flex flex-col px-4 py-8 sm:px-8 lg:px-16">
        <!-- Phones and tablets: a compact banner with the same colours and illustration. -->
        <div class="relative mx-auto w-full max-w-md overflow-hidden rounded-2xl bg-linear-to-br from-indigo-600 via-violet-600 to-sky-500 p-5 text-white shadow-card lg:hidden" data-auth-banner>
          <img src="assets/images/auth-visual.svg" alt="" class="pointer-events-none absolute inset-0 size-full object-cover opacity-45" />
          <div class="pointer-events-none absolute inset-0 bg-linear-to-r from-indigo-950/55 to-transparent"></div>
          <div class="relative flex items-center gap-2.5">
            <img src="assets/icons/icon.svg" alt="" class="size-9 rounded-xl ring-1 ring-white/30" />
            <span class="font-semibold tracking-tight">Connection Manager</span>
          </div>
          <p class="relative mt-2 max-w-xs text-sm text-indigo-50">Stay close to the people who matter.</p>
        </div>
        <div class="mx-auto my-auto w-full max-w-md py-10">
          <h1 class="text-2xl font-semibold tracking-tight text-ink sm:text-[28px]">${title}</h1>
          ${subtitle ? html`<p class="mt-2 text-sm text-ink-muted">${subtitle}</p>` : ''}
          <div class="mt-6">
            ${demoAuthNotice()}
            <div data-auth-body>${body}</div>
          </div>
        </div>
      </section>
    `,
  );
  wirePasswordFields(main);
  document.documentElement.classList.remove('cm-loading');
  return qs('[data-auth-body]', main);
}

/** Inline alert box (errors / success) placed above a form. */
export function alertBox(message, type = 'error') {
  const tone = { error: 'border-danger/30 bg-danger-soft text-danger-fg', success: 'border-success/30 bg-success-soft text-success-fg', info: 'border-info/30 bg-info-soft text-info-fg' }[type];
  const ic = { error: 'circle-alert', success: 'circle-check', info: 'info' }[type];
  return html`<div class="mb-5 flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm ${tone}" role="${type === 'error' ? 'alert' : 'status'}">${icon(ic, 'mt-0.5 size-4')}<p>${message}</p></div>`;
}

export function showAlert(container, message, type = 'error') {
  const slot = qs('[data-alert]', container);
  render(slot, message ? alertBox(message, type) : '');
}

/** Email input with label. */
export function emailField({ name = 'email', label = 'Email address', value = '' } = {}) {
  const id = uniqueId('email');
  return html`
    <div data-field>
      <label class="label" for="${id}">${label}</label>
      <input class="input" id="${id}" name="${name}" type="email" inputmode="email" autocomplete="email" autocapitalize="off" spellcheck="false" value="${value}" />
    </div>
  `;
}

/** Password input with show/hide toggle and optional strength meter. */
export function passwordField({ name = 'password', label = 'Password', autocomplete = 'current-password', strength = false, hint = '' } = {}) {
  const id = uniqueId('pw');
  return html`
    <div data-field>
      <label class="label" for="${id}">${label}</label>
      <div class="relative">
        <input class="input pr-11" id="${id}" name="${name}" type="password" autocomplete="${autocomplete}" ${strength ? html`data-strength` : ''} />
        <button type="button" class="btn btn-ghost btn-sm btn-icon absolute top-1 right-1" data-toggle-password aria-controls="${id}" aria-label="Show password" aria-pressed="false">
          ${icon('eye', 'size-4')}
        </button>
      </div>
      ${strength
        ? html`<div class="mt-2 flex items-center gap-2" aria-live="polite">
            <div class="grid flex-1 grid-cols-4 gap-1" data-strength-bars>${[0, 1, 2, 3].map(() => html`<span class="h-1 rounded-full bg-surface-3"></span>`)}</div>
            <span class="w-20 text-right text-xs text-ink-subtle" data-strength-label></span>
          </div>`
        : ''}
      ${hint ? html`<p class="hint">${hint}</p>` : ''}
    </div>
  `;
}

const STRENGTH = [
  ['', ''],
  ['Weak', 'bg-danger'],
  ['Fair', 'bg-warning'],
  ['Good', 'bg-success'],
  ['Strong', 'bg-success'],
];

function wirePasswordFields(root) {
  on(root, 'click', '[data-toggle-password]', (e, btn) => {
    const input = document.getElementById(btn.getAttribute('aria-controls'));
    const show = input.type === 'password';
    input.type = show ? 'text' : 'password';
    btn.setAttribute('aria-pressed', String(show));
    btn.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    render(btn, icon(show ? 'eye-off' : 'eye', 'size-4'));
  });
  on(root, 'input', 'input[data-strength]', (e, input) => {
    const field = input.closest('[data-field]');
    const score = passwordStrength(input.value);
    const [label, color] = STRENGTH[score];
    field.querySelectorAll('[data-strength-bars] span').forEach((bar, i) => {
      bar.className = `h-1 rounded-full ${i < score ? color : 'bg-surface-3'}`;
    });
    field.querySelector('[data-strength-label]').textContent = label;
  });
}
