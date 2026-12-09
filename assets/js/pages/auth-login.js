// Sign-in screen (index.html). DEMO MODE - simulated authentication.
import { authService, goToApp, takeFlash } from '../services/auth-service.js';
import { createDataService, dataCapabilities } from '../services/data-service.js';
import { html, qs } from '../ui/dom.js';
import { icon } from '../ui/icons.js';
import { renderAuthLayout, emailField, passwordField, showAlert } from '../ui/auth-layout.js';
import { getFormValues, showFieldErrors, clearFieldErrors, setButtonLoading } from '../ui/forms.js';

if (await authService.getUser()) {
  goToApp();
} else {
  const query = location.search;
  const caps = authService.capabilities;
  // The sample account needs both: the auth side (sign-in) and the data side (sample contacts).
  const sampleAvailable = Boolean(caps.sampleAccount && dataCapabilities().sampleData);
  const body = renderAuthLayout({
    title: 'Welcome back',
    subtitle: 'Sign in to see who to call today.',
    body: html`
      <div data-alert></div>
      <form class="grid gap-4" novalidate data-login-form>
        ${emailField()}
        <div>
          ${passwordField()}
          <div class="mt-2 flex items-center justify-between">
            ${caps.rememberMe ? html`<label class="flex items-center gap-2 text-sm text-ink-muted">
              <input type="checkbox" class="checkbox" name="remember" checked /> Keep me signed in
            </label>` : html`<span></span>`}
            <a href="forgot-password.html${query}" class="text-sm font-medium text-brand-fg hover:underline">Forgot password?</a>
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-lg btn-block mt-2">Sign in</button>
      </form>

      ${sampleAvailable ? html`
        <div class="my-6 flex items-center gap-3 text-xs text-ink-subtle"><span class="h-px flex-1 bg-line"></span>or<span class="h-px flex-1 bg-line"></span></div>

        <button type="button" class="btn btn-secondary btn-lg btn-block" data-sample>
          ${icon('sparkles', 'size-4 text-brand-fg')} Explore with sample data
        </button>
        <p class="mt-2 text-center text-xs text-ink-subtle">Opens a sample account with ready-made contacts - no sign-up needed.</p>` : ''}

      <p class="mt-8 text-center text-sm text-ink-muted">
        New here? <a href="register.html${query}" class="font-medium text-brand-fg hover:underline">Create an account</a>
      </p>
    `,
  });

  const flash = takeFlash();
  if (flash) showAlert(body, flash.message, flash.type === 'error' ? 'error' : 'success');

  const form = qs('[data-login-form]', body);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    clearFieldErrors(form);
    showAlert(body, '');
    const v = getFormValues(form);
    const restore = setButtonLoading(form.querySelector('[type=submit]'), 'Signing in…');
    try {
      await authService.signIn({ email: v.email, password: v.password, remember: caps.rememberMe ? v.remember : true });
      goToApp();
    } catch (err) {
      restore();
      if (err.fieldErrors) showFieldErrors(form, err.fieldErrors);
      else {
        showAlert(body, err.message);
        form.elements.password.value = '';
        form.elements.password.focus();
      }
    }
  });

  // Demo Mode only: the sample account (and its sample data) is a capability.
  qs('[data-sample]', body)?.addEventListener('click', async (e) => {
    if (!sampleAvailable) return;
    const restore = setButtonLoading(e.currentTarget, 'Opening sample account…');
    try {
      const { user } = await authService.signInSample();
      await createDataService(user).demo.seedIfEmpty({ displayName: user.full_name });
      goToApp();
    } catch (err) {
      restore();
      showAlert(body, err.message);
    }
  });
}
