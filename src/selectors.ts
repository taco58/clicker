import type { Locator, Page } from 'playwright';

const AUTH_URL_PATTERNS = [
  /\/login\b/i,
  /\/signin\b/i,
  /\/sso\b/i,
  /\/auth\b/i,
  /okta\.com/i,
  /shibboleth/i,
  /adfs/i,
  /microsoftonline\.com/i,
  /accounts\.google\.com/i,
];

const CHOICE_REGEX = /^[A-E]$/i;

/**
 * Detect whether the browser was redirected to a login/SSO page or is showing a login form.
 */
export async function isAuthExpired(page: Page): Promise<boolean> {
  const currentUrl = page.url();
  if (AUTH_URL_PATTERNS.some((pattern) => pattern.test(currentUrl))) {
    return true;
  }

  const hasLoginForm = await page
    .locator(
      'input[type="password"], form[action*="login" i], form[action*="signin" i], #login-form',
    )
    .first()
    .isVisible()
    .catch(() => false);

  if (hasLoginForm) {
    return true;
  }

  const hasSignInButton = await page
    .locator('button, [role="button"], a')
    .filter({ hasText: /^(sign in|log in)$/i })
    .first()
    .isVisible()
    .catch(() => false);

  return hasSignInButton;
}

/**
 * Locate a clickable course element matching the given course name on the courses dashboard.
 */
export async function findCourseElement(page: Page, courseName: string): Promise<Locator | null> {
  const candidates = page.locator('a, button, [role="button"], [role="link"], .course-card');
  const count = await candidates.count().catch(() => 0);
  const needle = courseName.trim().toLowerCase();

  for (let i = 0; i < count; i++) {
    const el = candidates.nth(i);
    if (!(await el.isVisible().catch(() => false))) continue;
    const text = ((await el.textContent().catch(() => '')) ?? '').trim().toLowerCase();
    if (text.includes(needle)) {
      return el;
    }
  }

  return null;
}

/**
 * Locate an enabled and visible "Join" / "Join Session" button.
 */
export async function findJoinButton(page: Page): Promise<Locator | null> {
  const buttons = page.locator('button, [role="button"]');
  const count = await buttons.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    const visible = await btn.isVisible().catch(() => false);
    if (!visible) continue;

    const disabled = await btn.isDisabled().catch(() => true);
    if (disabled) continue;

    const text = ((await btn.textContent().catch(() => '')) ?? '').trim();
    const ariaLabel = ((await btn.getAttribute('aria-label').catch(() => '')) ?? '').trim();

    if (/^join(\s+session)?$/i.test(text) || /^join(\s+session)?$/i.test(ariaLabel)) {
      return btn;
    }
  }

  return null;
}

/**
 * Return true if any visible multiple-choice option button (A-E) is currently rendered.
 */
export async function hasAnyMcButtons(page: Page): Promise<boolean> {
  const buttons = page.locator('button, [role="button"]');
  const count = await buttons.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    if (!(await btn.isVisible().catch(() => false))) continue;

    const text = ((await btn.textContent().catch(() => '')) ?? '').trim();
    const ariaLabel = ((await btn.getAttribute('aria-label').catch(() => '')) ?? '').trim();

    if (CHOICE_REGEX.test(text) || /^(option|choice)\s+[A-E]$/i.test(ariaLabel) || CHOICE_REGEX.test(ariaLabel)) {
      return true;
    }
  }

  return false;
}

/**
 * Locate an enabled, visible MC button matching the target choice (A-E).
 */
export async function findChoiceButton(page: Page, choice: string): Promise<Locator | null> {
  const normalized = choice.trim().toUpperCase();
  const buttons = page.locator('button, [role="button"]');
  const count = await buttons.count().catch(() => 0);

  for (let i = 0; i < count; i++) {
    const btn = buttons.nth(i);
    if (!(await btn.isVisible().catch(() => false))) continue;
    if (await btn.isDisabled().catch(() => true)) continue;

    const text = ((await btn.textContent().catch(() => '')) ?? '').trim().toUpperCase();
    const ariaLabel = ((await btn.getAttribute('aria-label').catch(() => '')) ?? '').trim().toUpperCase();

    if (
      text === normalized ||
      ariaLabel === normalized ||
      ariaLabel === `OPTION ${normalized}` ||
      ariaLabel === `CHOICE ${normalized}`
    ) {
      return btn;
    }
  }

  return null;
}

/**
 * Check whether an MC option button is already in a selected state.
 */
export async function isButtonSelected(locator: Locator): Promise<boolean> {
  try {
    return await locator.evaluate((el) => {
      const ariaPressed = el.getAttribute('aria-pressed');
      const ariaChecked = el.getAttribute('aria-checked');
      const dataSelected = el.getAttribute('data-selected');
      return (
        ariaPressed === 'true' ||
        ariaChecked === 'true' ||
        dataSelected === 'true' ||
        el.classList.contains('selected') ||
        el.classList.contains('btn-selected')
      );
    });
  } catch {
    return false;
  }
}

/**
 * Attempt a direct email/password login on the iClicker login page.
 * Returns true if the page leaves the login state without auth-expired indicators.
 */
export async function attemptDirectLogin(
  page: Page,
  email: string,
  password: string,
): Promise<boolean> {
  try {
    const emailInput = page
      .locator(
        'input[type="email"], input[name*="email" i], input[id*="email" i], input[name*="username" i], input[type="text"]',
      )
      .first();

    await emailInput.waitFor({ state: 'visible', timeout: 8000 });
    await emailInput.fill(email);

    const passwordInput = page.locator('input[type="password"]').first();
    const passwordVisible = await passwordInput.isVisible().catch(() => false);
    if (!passwordVisible) {
      const nextBtn = page
        .locator('button[type="submit"], button:has-text("Next"), button:has-text("Continue")')
        .first();
      if (await nextBtn.isVisible().catch(() => false)) {
        await nextBtn.click();
      }
      await passwordInput.waitFor({ state: 'visible', timeout: 8000 });
    }

    await passwordInput.fill(password);

    const submitBtn = page
      .locator('button[type="submit"], button:has-text("Sign In"), button:has-text("Log In")')
      .first();
    await submitBtn.click();

    await page
      .waitForFunction(
        () => !/\/(login|signin|auth)\b/i.test(window.location.href),
        undefined,
        { timeout: 15_000 },
      )
      .catch(() => undefined);
    await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => undefined);

    return !(await isAuthExpired(page));
  } catch {
    return false;
  }
}
