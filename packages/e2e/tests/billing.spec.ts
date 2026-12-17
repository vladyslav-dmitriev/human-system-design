import { test, expect } from "../base";

import { STRIPE_UNAVAILABLE } from "../env";
import { BillingPage } from "../pages/billing-page";

// The first visit creates a Stripe customer for the user through the API.
test.skip(STRIPE_UNAVAILABLE, "needs the API to have a Stripe test key");

test("billing page need to be accessible", async ({ page }) => {
  const billingPage = new BillingPage(page);
  await billingPage.goto();

  await expect(page).toHaveURL(/.*billing/);
  await expect(billingPage.heading).toBeVisible();
});
