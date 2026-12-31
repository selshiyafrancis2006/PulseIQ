import { startSession } from '../utils/session';
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import Settings from "./Settings";
import api from "../services/api";

vi.mock("../services/api", () => ({ default: { get: vi.fn() } }));

const token = `x.${btoa(JSON.stringify({ email: "me@test.dev" }))}.x`;

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={["/settings"]}>
      <Routes>
        <Route path="/settings" element={<Settings />} />
        <Route path="/login" element={<p>Login page</p>} />
      </Routes>
    </MemoryRouter>
  );

beforeEach(() => {
  startSession({ token: token });
  api.get.mockImplementation((url) =>
    Promise.resolve({
      data:
        url === "/configuration"
          ? { retention: [{ label: "Logs", days: 0 }], prometheus_enabled: false }
          : [],
    })
  );
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

test("shows the real sections and none of the old placeholders", async () => {
  renderPage();

  expect(await screen.findByText("Your period: Kept forever")).toBeTruthy();
  for (const name of ["Account", "Notification Channels", "Data", "Integrations"]) {
    expect(screen.getByRole("heading", { name })).toBeTruthy();
  }
  expect(screen.getByText("me@test.dev")).toBeTruthy();
  expect(screen.queryByText("Invite User")).toBeNull();
  expect(screen.queryByPlaceholderText("Search settings...")).toBeNull();
});

test("signs out", () => {
  renderPage();

  fireEvent.click(screen.getByRole("button", { name: "Sign out" }));

  expect(localStorage.getItem("pulseiq_session")).toBeNull();
  expect(screen.getByText("Login page")).toBeTruthy();
});
