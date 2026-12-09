// Registration screen. DEMO MODE - simulated authentication.
import { authService, goToApp, setFlash } from '../services/auth-service.js';
import { createDataService, dataCapabilities } from '../services/data-service.js';
import { html, qs, uniqueId, render } from '../ui/dom.js';
import { renderAuthLayout, emailField, passwordField, showAlert, alertBox } from '../ui/auth-layout.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';
import { PASSWORD_MIN } from '../domain/validation.js';

if (await authService.getUser()) {
  goToApp();
} else {
  const nameId = uniqueId('name');
  const body = renderAuthLayout({
    title: 'Create your account',
    subtitle: 'Start keeping in touch with the people who matter.',
    body: html`
      <div data-alert></div>
      <form class="grid gap-4" novalidate data-register-form>
        <div data-field>
          <label class="label" for="${nameId}">Full name</label>
          <input class="input" id="${nameId}" name="full_name" autocomplete="name" />
        </div>
        ${emailField()}
        ${passwordField({ autocomplete: 'new-password', strength: true, hint: `At least ${PASSWORD_MIN} characters.` })}
        ${passwordField({ name: 'confirm_password', label: 'Confirm password', autocomplete: 'new-password' })}
        ${dataCapabilities().sampleData ? html`<label class="flex items-start gap-2.5 rounded-xl border border-line bg-surface-2/60 p-3 text-sm text-ink">
          <input type="checkbox" class="checkbox mt-0.5" name="load_sample" checked />
          <span>Add sample contacts so I can explore the app<span class="block text-xs text-ink-subtle">You can delete them any time in Settings.</span></span>
        </label>` : ''}
        <button type="submit" class="btn btn-primary btn-lg btn-block mt-2">Create account</button>
      </form>
      <p class="mt-8 text-center text-sm text-ink-muted">
        Already have an account? <a href="index.html${location.search}" class="font-medium text-brand-fg hover:underline">Sign in</a>
      </p>
    `,
  });

  const form = qs('[data-register-form]', body);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    showAlert(body, '');
    const v = getFormValues(form);
    const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Creating account…');
    try {
      const { user, needsEmailConfirmation, email } = await authService.signUp(v);
      if (needsEmailConfirmation) {
        // Modes that confirm email first: nothing to open yet - explain the next step.
        render(body, html`
          ${alertBox(html`Account created. We sent a confirmation link to <strong>${email}</strong>.`, 'success')}
          <p class="text-sm text-ink-muted" data-confirm-email>Open the link in that email to activate your account, then sign in. Check your spam folder if it does not arrive within a few minutes.</p>
          <a href="index.html" class="btn btn-primary btn-lg btn-block mt-6">Go to sign in</a>`);
        return;
      }
      // Sample contacts exist only where the data mode offers them (Demo Mode).
      if (v.load_sample && dataCapabilities().sampleData) await createDataService(user).demo.seedIfEmpty({ displayName: user.full_name });
      setFlash(`Welcome, ${user.full_name.split(' ')[0]}! Your ${authService.capabilities.demoAccounts ? 'demo ' : ''}account is ready.`);
      goToApp();
    } catch (err) {
      restore();
      if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
      else showAlert(body, err.message);
    }
  });
}
