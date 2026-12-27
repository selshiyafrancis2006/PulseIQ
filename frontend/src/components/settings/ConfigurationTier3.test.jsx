import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import PreferencesSection from "./PreferencesSection";
import HistorySection from "./HistorySection";
import ServerSections from "./ServerSections";
import WebhookSigning from "./WebhookSigning";
import api from "../../services/api";
import { formatDateTime, setTimeZone } from "../../utils/dateTime";

vi.mock("../../services/api", () => ({ default: { get: vi.fn(), put: vi.fn() } }));

const preferences = { timezone: null, log_retention_days: null, server_log_retention_days: 7 };

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

test("formats times in the chosen zone", () => {
  setTimeZone("Asia/Kolkata");

  expect(
    formatDateTime("2026-01-15T00:00:00Z", "en-GB", { hour: "2-digit", minute: "2-digit" })
  ).toBe("05:30");
});

test("saves the time zone and log period", async () => {
  api.get.mockResolvedValue({ data: preferences });
  api.put.mockResolvedValue({
    data: { ...preferences, timezone: "Asia/Kolkata", log_retention_days: 3 },
  });
  const onSaved = vi.fn();
  render(<PreferencesSection onSaved={onSaved} />);

  fireEvent.change(await screen.findByLabelText("Keep my logs for (days)"), {
    target: { value: "3" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save preferences" }));

  await screen.findByText("Preferences saved");
  expect(api.put).toHaveBeenCalledWith("/account/preferences", {
    timezone: null,
    log_retention_days: 3,
  });
  expect(localStorage.getItem("timezone")).toBe("Asia/Kolkata");
  expect(onSaved).toHaveBeenCalled();
});

test("lists changes", async () => {
  api.get.mockResolvedValue({
    data: [{ id: 1, action: "Channel added", detail: "Ops (slack)", created_at: "2026-01-15T00:00:00Z" }],
  });
  render(<HistorySection />);

  expect(await screen.findByText("Channel added")).toBeTruthy();
});

test("formats log retention changes in readable language", async () => {
  api.get.mockResolvedValue({
    data: [{
      id: 1,
      action: "Preferences changed",
      detail: "log_retention_days: 3",
      created_at: "2026-01-15T00:00:00Z",
    }],
  });
  render(<HistorySection />);

  expect(await screen.findByText(/Log retention: 3 days/)).toBeTruthy();
  expect(screen.queryByText(/log_retention_days/)).toBeNull();
});

test("shows personal and server log retention periods", async () => {
  api.get.mockImplementation((url) => {
    if (url === "/configuration") {
      return Promise.resolve({
        data: {
          retention: [{ label: "Logs", days: 7 }],
          prometheus_enabled: false,
        },
      });
    }

    if (url === "/account/preferences") {
      return Promise.resolve({
        data: { ...preferences, log_retention_days: 3 },
      });
    }

    return Promise.reject(new Error("Unexpected API request"));
  });

  render(<MemoryRouter><ServerSections /></MemoryRouter>);

  expect(await screen.findByText("Your period: 3 days")).toBeTruthy();
  expect(screen.getByText("Server: 7 days")).toBeTruthy();
});

test("uses server retention when no personal override is set", async () => {
  api.get.mockImplementation((url) => {
    if (url === "/configuration") {
      return Promise.resolve({
        data: {
          retention: [{ label: "Logs", days: 7 }],
          prometheus_enabled: false,
        },
      });
    }

    if (url === "/account/preferences") {
      return Promise.resolve({ data: preferences });
    }

    return Promise.reject(new Error("Unexpected API request"));
  });

  render(<MemoryRouter><ServerSections /></MemoryRouter>);

  expect(await screen.findByText("Your period: 7 days")).toBeTruthy();
  expect(screen.getByText("Server: 7 days")).toBeTruthy();
});
test("asks before replacing a signing secret", async () => {
  const onRotate = vi.fn().mockResolvedValue();
  render(<WebhookSigning channel={{ id: 5, signed: true }} onRotate={onRotate} />);

  fireEvent.click(screen.getByRole("button", { name: "Replace secret" }));
  expect(onRotate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm: replace secret" }));

  await waitFor(() => expect(onRotate).toHaveBeenCalledWith(5));
});
