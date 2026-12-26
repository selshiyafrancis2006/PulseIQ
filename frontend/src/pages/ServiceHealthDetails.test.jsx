import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import api from "../services/api";
import ServiceHealthDetails from "./ServiceHealthDetails";

vi.mock("../services/api", () => ({
  default: { get: vi.fn() },
}));

const monitorDetails = {
  service: {
    id: "monitor:1",
    type: "monitor",
    name: "Checkout Monitor",
    description: "HTTP monitor - https://example.com",
    status: "Down",
    reason: "Latest check failed",
    uptime_percent: 98.5,
    response_time_ms: 1200,
    error_rate: null,
    last_seen_at: "2026-12-26T08:00:00.000Z",
    timeline: [],
  },
  recent_events: [
    {
      id: 10,
      type: "DOWN",
      message: "Connection refused",
      response_time_ms: 1200,
      created_at: "2026-12-26T08:00:00.000Z",
    },
  ],
  recent_alerts: [],
  anomalies: [],
  links: {
    monitor: "/uptime/1",
  },
};

function renderDetails(path = "/service-health/monitor%3A1") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route
          path="/service-health/:serviceId"
          element={<ServiceHealthDetails />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  api.get.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("ServiceHealthDetails", () => {
  test("shows loading state while the detail request is pending", async () => {
    let resolveRequest;

    api.get.mockReturnValue(
      new Promise((resolve) => {
        resolveRequest = resolve;
      }),
    );

    renderDetails();

    expect(screen.getByText("Loading service details...")).toBeInTheDocument();

    resolveRequest({ data: monitorDetails });

    expect(
      await screen.findByRole("heading", { name: "Checkout Monitor" }),
    ).toBeInTheDocument();
  });

  test("loads service details, metrics, timeline and monitor events", async () => {
    api.get.mockResolvedValue({ data: monitorDetails });

    renderDetails();

    expect(
      await screen.findByRole("heading", { name: "Checkout Monitor" }),
    ).toBeInTheDocument();

    expect(api.get).toHaveBeenCalledWith(
      "/service-health/monitor%3A1",
      expect.objectContaining({ params: { range: "24h" } }),
    );

    expect(screen.getByText("Latest check failed")).toBeInTheDocument();
    expect(screen.getByText("Uptime (24h)", { selector: "p" })).toBeInTheDocument();
    expect(screen.getByText("Response time")).toBeInTheDocument();
    expect(screen.getByText("Error rate")).toBeInTheDocument();
    expect(screen.getByText("Status history")).toBeInTheDocument();

    expect(screen.getByText("Recent monitor events")).toBeInTheDocument();
    expect(screen.getByText("Connection refused")).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: "Open monitor" }),
    ).toHaveAttribute("href", "/uptime/1");

    expect(
      screen.getByRole("link", { name: /Service Health/ }),
    ).toHaveAttribute("href", "/service-health");
  });

  test("renders host alerts and anomalies with the host resource link", async () => {
    api.get.mockResolvedValue({
      data: {
        service: {
          ...monitorDetails.service,
          id: "host:2",
          type: "host",
          name: "production-web-1",
          description: "Host agent",
          status: "Degraded",
          timeline: [],
        },
        recent_events: [],
        recent_alerts: [
          {
            id: 20,
            metric_name: "cpu_usage",
            severity: "critical",
            timestamp: "2026-12-26T08:00:00.000Z",
          },
        ],
        anomalies: [
          {
            id: 30,
            metric_name: "memory_usage",
            severity: "warning",
            timestamp: "2026-12-26T08:00:00.000Z",
          },
        ],
        links: {
          host: "/hosts/2",
        },
      },
    });

    renderDetails("/service-health/host%3A2");

    expect(
      await screen.findByRole("heading", { name: "production-web-1" }),
    ).toBeInTheDocument();

    expect(screen.getByText("Recent alerts")).toBeInTheDocument();
    expect(screen.getByText("cpu_usage")).toBeInTheDocument();
    expect(screen.getByText("Severity: critical")).toBeInTheDocument();

    expect(screen.getByText("Recent anomalies")).toBeInTheDocument();
    expect(screen.getByText("memory_usage")).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: "Open host" }),
    ).toHaveAttribute("href", "/hosts/2");

    expect(
      screen.queryByText("Recent monitor events"),
    ).not.toBeInTheDocument();
  });

  test("renders the APM resource link with its query string", async () => {
    api.get.mockResolvedValue({
      data: {
        service: {
          ...monitorDetails.service,
          id: "apm:2:orders-api",
          type: "apm",
          name: "orders-api",
          description: "APM service on production-web-1",
          timeline: [],
        },
        recent_events: [],
        recent_alerts: [],
        anomalies: [],
        links: {
          host: "/hosts/2",
          apm: "/apm?host=2&service=orders-api",
        },
      },
    });

    renderDetails("/service-health/apm%3A2%3Aorders-api");

    expect(
      await screen.findByRole("heading", { name: "orders-api" }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("link", { name: "Open APM service" }),
    ).toHaveAttribute("href", "/apm?host=2&service=orders-api");

    expect(screen.getByText("p95 response")).toBeInTheDocument();
  });

  test("shows a specific message when the service is not found", async () => {
    api.get.mockRejectedValue({
      response: { status: 404 },
    });

    renderDetails();

    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent(
      "Service not found or you do not have access to it.",
    );
  });

  test("shows a general error when the request fails", async () => {
    api.get.mockRejectedValue(new Error("Network failure"));

    renderDetails();

    expect(
      await screen.findByRole("alert"),
    ).toHaveTextContent("Failed to load service details.");
  });

  test("shows group members and reloads for another range", async () => {
    api.get.mockResolvedValue({
      data: {
        service: { ...monitorDetails.service, id: "group:1", type: "group", name: "Shop", timeline: [] },
        members: [{ id: "host:2", type: "host", name: "web-1", status: "Healthy" }],
        recent_events: [],
        recent_alerts: [],
        anomalies: [],
        links: {},
      },
    });

    renderDetails("/service-health/group%3A1");

    expect(await screen.findByRole("link", { name: "web-1 (host)" }))
      .toHaveAttribute("href", "/service-health/host%3A2");
    fireEvent.change(screen.getByRole("combobox", { name: "Time range" }), {
      target: { value: "7d" },
    });
    await waitFor(() =>
      expect(api.get).toHaveBeenLastCalledWith(
        "/service-health/group%3A1",
        expect.objectContaining({ params: { range: "7d" } }),
      ),
    );
  });
});
