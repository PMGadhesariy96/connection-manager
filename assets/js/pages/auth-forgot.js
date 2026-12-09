// Forgot-password screen: the reset PIN only, in every mode (there is no reset by
// email). A right PIN opens the "choose a new password" page (with several accounts,
// after choosing one).
import { authService } from '../services/auth-service.js';
import { html, qs, render } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { renderAuthLayout, showAlert } from '../ui/auth-layout.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';

const backLink = html`<p class="mt-8 text-center text-sm text-ink-muted">
  <a href="index.html${location.search}" class="inline-flex items-center gap-1 font-medium text-brand-fg hover:underline">${icon('arrow-left', 'size-4')} Back to sign in</a>
</p>`;

const body = renderAuthLayout({
  title: 'Forgot your password?',
  subtitle: 'Enter the reset PIN to choose a new password.',
  body: html`
    <div data-alert></div>
    <div data-pin-step>
      <form class="grid gap-4" novalidate data-pin-reset-form>
        <div data-field>
          <label class="label" for="reset-pin">Reset PIN</label>
          <input class="input tracking-[0.3em]" id="reset-pin" name="pin" type="password" inputmode="numeric" pattern="[0-9]*" maxlength="8" autocomplete="off" autofocus />
          <p class="hint">Ask the person who manages this app for the PIN.</p>
        </div>
        <button type="submit" class="btn btn-primary btn-lg btn-block mt-2">${icon('lock', 'size-4')} Continue</button>
      </form>
    </div>
    ${backLink}
  `,
});
const step = qs('[data-pin-step]', body);
const form = qs('[data-pin-reset-form]', body);
let pin = '';

// Several accounts in this browser: choose whose password to reset.
const showAccounts = (accounts) => render(step, html`
  <p class="text-sm font-medium text-ink">Whose password do you want to reset?</p>
  <ul class="mt-3 grid gap-2" data-reset-accounts>
    ${accounts.map((a) => html`<li><button type="button" class="flex w-full items-center gap-3 rounded-xl border border-line px-3 py-2.5 text-left transition hover:border-line-strong hover:bg-surface-2" data-reset-account="${a.email}">
      ${icon('user', 'size-4 shrink-0 text-ink-subtle')}
      <span class="min-w-0 flex-1"><span class="block truncate text-sm font-medium text-ink">${a.full_name}</span><span class="block truncate text-xs text-ink-muted">${a.email}</span></span>
      ${icon('chevron-right', 'size-4 shrink-0 text-ink-subtle')}
    </button></li>`)}
  </ul>`);

async function go(email = '') {
  const { resetUrl, accounts } = await authService.resetWithPin({ pin, email });
  if (resetUrl) location.replace(resetUrl);
  else showAccounts(accounts);
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  clearFieldErrors(form);
  showAlert(body, '');
  pin = getFormValues(form).pin;
  const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Checking…');
  try {
    await go();
  } catch (err) {
    restore();
    form.elements.pin.value = '';
    if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
    else showAlert(body, err.message);
  }
});
step.addEventListener('click', async (e) => {
  const btn = e.target.closest('[data-reset-account]');
  if (!btn) return;
  showAlert(body, '');
  try {
    await go(btn.dataset.resetAccount);
  } catch (err) {
    showAlert(body, err.message);
  }
});
