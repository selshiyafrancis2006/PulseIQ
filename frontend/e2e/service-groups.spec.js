import { test, expect } from "@playwright/test";

const API = "http://127.0.0.1:5051";

test("user can create a service group and open its detail page", async ({
  page,
  request,
}) => {
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `e2e-service-group-${suffix}@test.dev`;
  const groupName = `e2e-shop-${suffix}`;

  const register = await request.post(`${API}/api/auth/register`, {
    data: { email, password: "password123" },
  });

  expect(register.ok()).toBeTruthy();

  const { token } = await register.json();
  expect(token).toBeTruthy();

  await page.addInitScript(
    (value) => localStorage.setItem("token", value),
    token,
  );

  await page.goto("/service-health");

  await page.getByRole("button", { name: "New service" }).click();
  await page.getByRole("textbox", { name: "Service name" }).fill(groupName);
  await page.getByRole("button", { name: "Save" }).click();

  const groupCard = page.getByRole("link", {
    name: `View details for ${groupName}`,
  });

  await expect(groupCard).toBeVisible();
  await groupCard.click();

  await expect(
    page.getByRole("heading", { name: groupName, level: 1 }),
  ).toBeVisible();

  await expect(page.getByText("group", { exact: true })).toBeVisible();
});
