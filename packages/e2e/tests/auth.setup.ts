import { test, expect } from "../base";
import { getE2eCredentials } from "../env";
import { CreateAccountPage } from "../pages/create-account-page";
import { LoginPage } from "../pages/login-page";

const authFile = "playwright/.auth/user.json";

test("authenticate", async ({ page }) => {
  const { email, password } = getE2eCredentials();

  if (process.env.E2E_CREATE_USER === "true") {
    // CI: стек одноразовый, общего пользователя создаём здесь же (логин и пароль генерирует workflow)
    const createAccountPage = new CreateAccountPage(page);
    await createAccountPage.goto();
    const registerResponse = page.waitForResponse("**/service-auth/register");
    await createAccountPage.createAccount("QA Shared", email, password);
    expect((await registerResponse).status()).toBe(201);
  } else {
    const loginPage = new LoginPage(page);
    await loginPage.loginAndGetStatus(email, password);
  }

  await page.waitForURL("**/dashboard");

  await page.context().storageState({ path: authFile });
});
