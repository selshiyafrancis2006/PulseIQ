import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import api from "../services/api";
import ServiceHealth from "./ServiceHealth";

vi.mock("../services/api", () => ({
  default: { get: vi.fn() },
}));

const response = {
  summary: {
    total: 2,
    healthy: 0,
    degraded: 0,
    down: 0,
    no_data: 1,
    maintenance: 1,
  },
  services: [
    {
      id: "monitor:1",
      type: "monitor",
      name: "Checkout",
      description: "HTTP monitor - https://example.com",
      status: "Maintenance",
      response_time_ms: 120,
      error_rate: null,
      last_seen_at: null,
    },
    {
      id: "host:2",
      type: "host",
      name: "web-1",
      description: "Host agent",
      status: "No data",
      response_time_ms: null,
      error_rate: null,
      last_seen_at: null,
    },
  ],
};

beforeEach(() => {
  api.get.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ServiceHealth", () => {
  test("lists real services and filters them by status", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Checkout" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "web-1" })).toBeInTheDocument();

    expect(api.get).toHaveBeenCalledWith(
      "/service-health",
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );

    fireEvent.change(screen.getByRole("combobox", { name: "Filter by status" }), {
      target: { value: "No data" },
    });

    expect(screen.queryByRole("heading", { name: "Checkout" })).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "web-1" })).toBeInTheDocument();
  });

  test("filters services by type", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Checkout" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("combobox", { name: "Filter by service type" }), {
      target: { value: "monitor" },
    });

    expect(screen.getByRole("heading", { name: "Checkout" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "web-1" })).not.toBeInTheDocument();
  });

  test("searches service names, descriptions and types", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Checkout" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Search services" }), {
      target: { value: "HTTP monitor" },
    });

    expect(screen.getByRole("heading", { name: "Checkout" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "web-1" })).not.toBeInTheDocument();
  });

  test("shows a helpful empty state when filters match no services", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Checkout" })).toBeInTheDocument();

    fireEvent.change(screen.getByRole("textbox", { name: "Search services" }), {
      target: { value: "does-not-exist" },
    });

    expect(
      screen.getByText("No matching services"),
    ).toBeInTheDocument();

    expect(
      screen.getByText("Try changing your search or filters."),
    ).toBeInTheDocument();

    expect(screen.queryByRole("heading", { name: "Checkout" })).not.toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "web-1" })).not.toBeInTheDocument();
  });
  test("keeps the last successful data visible when refresh fails", async () => {
    let calls = 0;
    api.get.mockImplementation((url) => {
      if (url !== "/service-health") return Promise.resolve({ data: { groups: [] } });
      calls += 1;
      return calls === 1
        ? Promise.resolve({ data: response })
        : Promise.reject(new Error("Network unavailable"));
    });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByRole("heading", { name: "Checkout" })).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Refresh/ }));

    expect(
      await screen.findByText(
        "Could not refresh service health. Showing the last successful data.",
      ),
    ).toBeInTheDocument();

    expect(screen.getByRole("heading", { name: "Checkout" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "web-1" })).toBeInTheDocument();
  });

  test("shows an error for an unexpected first response", async () => {
    api.get.mockResolvedValue({ data: {} });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);

    expect(await screen.findByText("Failed to load service health.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  });

  test("sorts worst first and can sort by name", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Checkout" });

    const names = () =>
      screen.getAllByRole("heading", { level: 2 })
        .map((h) => h.textContent)
        .filter((text) => ["Checkout", "web-1"].includes(text));

    expect(names()).toEqual(["web-1", "Checkout"]);
    fireEvent.change(screen.getByRole("combobox", { name: "Sort services" }), {
      target: { value: "name" },
    });
    expect(names()).toEqual(["Checkout", "web-1"]);
  });

  test("requests the selected time range", async () => {
    api.get.mockResolvedValue({ data: response });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Checkout" });
    fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
      target: { value: "7d" },
    });

    await waitFor(() =>
      expect(api.get).toHaveBeenCalledWith(
        "/service-health",
        expect.objectContaining({ params: { range: "7d" } }),
      ),
    );
  });

  test("keeps the page on screen while a new range loads", async () => {
    api.get.mockImplementation((url, options) => {
      if (url !== "/service-health") return Promise.resolve({ data: { groups: [] } });
      return options.params.range === "24h"
        ? Promise.resolve({ data: response })
        : new Promise(() => {});
    });

    render(<MemoryRouter><ServiceHealth /></MemoryRouter>);
    await screen.findByRole("heading", { name: "Checkout" });
    fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
      target: { value: "7d" },
    });

    expect(screen.getByRole("heading", { name: "Checkout" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Time range" })).toHaveValue("7d");
    expect(screen.getByText("Loading the selected time range…")).toBeInTheDocument();
  });
});
