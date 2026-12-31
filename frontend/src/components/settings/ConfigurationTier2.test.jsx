import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, expect, test, vi } from "vitest";
import NotificationChannels from "./NotificationChannels";
import { ChangePasswordForm } from "./PasswordForms";
import api from "../../services/api";

vi.mock("../../services/api", () => ({
  default: { get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() },
}));

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

const channel = {
  id: 1, type: "email", name: "Ops", is_active: true,
  email_hint: "o***@example.com", verified: false,
};

test("verifies an address, and disables Email without SMTP", async () => {
  api.get.mockImplementation((url) =>
    Promise.resolve({ data: url === "/configuration" ? { email_enabled: false } : [channel] })
  );
  api.post.mockResolvedValue({ data: { ...channel, verified: true } });
  render(<NotificationChannels />);

  fireEvent.change(await screen.findByLabelText("Verification code"), {
    target: { value: "123456" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Verify" }));

  expect(await screen.findByText("Nothing sent yet")).toBeTruthy();
  expect(api.post).toHaveBeenCalledWith("/notification-channels/1/verify", { code: "123456" });

  fireEvent.click(screen.getByRole("button", { name: "+ Add Channel" }));
  expect(screen.getByRole("option", { name: /not set up/ }).disabled).toBe(true);
});

test("stores the new token after a password change", async () => {
  api.post.mockResolvedValue({ data: { token: "new-token" } });
  render(
    <MemoryRouter>
      <ChangePasswordForm />
    </MemoryRouter>
  );

  for (const [label, value] of [
    ["Current password", "password123"],
    ["New password", "new-password-1"],
    ["Confirm new password", "new-password-1"],
  ]) {
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  }
  fireEvent.click(screen.getByRole("button", { name: "Update password" }));

  await waitFor(() => expect(localStorage.getItem("pulseiq_session")).not.toBeNull());
  // The token itself stays in the httpOnly cookie.
  expect(localStorage.getItem("token")).toBeNull();
});
