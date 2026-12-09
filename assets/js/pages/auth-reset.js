// Reset-password screen (opened from the simulated email link). DEMO MODE.
import { authService, setFlash, RESET_MESSAGES } from '../services/auth-service.js';
import { html, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { renderAuthLayout, passwordField, showAlert, alertBox } from '../ui/auth-layout.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';
import { PASSWORD_MIN } from '../domain/validation.js';

// The link that opened this page (in Demo Mode it carries ?token=…; in Phase 2 the
// emailed recovery link is handled by the auth adapter behind the same contract).
const link = location.href;
const check = await authService.checkResetLink(link);

if (!check.ok) {
  renderAuthLayout({
    title: 'Link not valid',
    body: html`
      ${alertBox(RESET_MESSAGES[check.reason])}
      <a href="forgot-password.html" class="btn btn-primary btn-lg btn-block">Request a new link</a>
      <p class="mt-8 text-center text-sm"><a href="index.html" class="inline-flex items-center gap-1 font-medium text-brand-fg hover:underline">${icon('arrow-left', 'size-4')} Back to sign in</a></p>
    `,
  });
} else {
  const body = renderAuthLayout({
    title: 'Choose a new password',
    subtitle: html`For <strong class="text-ink">${check.email}</strong>`,
    body: html`
      <div data-alert></div>
      <form class="grid gap-4" novalidate data-reset-form>
        ${passwordField({ label: 'New password', autocomplete: 'new-password', strength: true, hint: `At least ${PASSWORD_MIN} characters.` })}
        ${passwordField({ name: 'confirm_password', label: 'Confirm new password', autocomplete: 'new-password' })}
        <button type="submit" class="btn btn-primary btn-lg btn-block mt-2">Update password</button>
      </form>
    `,
  });

  const form = qs('[data-reset-form]', body);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    showAlert(body, '');
    const v = getFormValues(form);
    const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Updating…');
    try {
      await authService.completePasswordReset({ link, password: v.password, confirm_password: v.confirm_password });
      setFlash('Password updated. Sign in with your new password.');
      location.replace('index.html');
    } catch (err) {
      restore();
      if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
      else showAlert(body, err.message);
    }
  });
}
