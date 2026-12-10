import { render, screen, fireEvent } from "@testing-library/react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import AlertDetailDrawer from "./AlertDetailDrawer";
import { fetchAlertDetails } from "../../services/alertHistory.service";

vi.mock("../../services/alertHistory.service", () => ({ fetchAlertDetails: vi.fn() }));

const alert = {
  id: 7,
  metric_name: "cpu_usage",
  severity: "Warning",
  host_name: "web-1",
  timestamp: "2026-12-10T10:00:00Z",
};

const details = {
  chart: {
    label: "CPU usage",
    unit: "%",
    threshold: 80,
    triggered_at: alert.timestamp,
    points: [{ t: "2026-12-10T09:59:00Z", v: 70 }, { t: "2026-12-10T10:00:00Z", v: 92 }],
  },
  rule: { metric_name: "cpu_usage", threshold: 80 },
  rule_source: "current",
  delivery_tracked: true,
  deliveries: [{ id: 1, type: "HOST_METRIC_ALERT", status: "failed", attempts: 6, last_error: "HTTP 500" }],
  events: [{ type: "acknowledge", user_email: "a@b.co", note: "checking", created_at: alert.timestamp }],
};

describe("AlertDetailDrawer", () => {
  beforeEach(() => {
    vi.mocked(fetchAlertDetails).mockReset();
  });

  it("shows the chart, rule, deliveries and timeline", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);
    render(<AlertDetailDrawer alert={alert} onClose={() => {}} />);

    expect(await screen.findByRole("img", { name: /highest 92%/ })).toBeInTheDocument();
    expect(screen.getByText(/current settings/)).toBeInTheDocument();
    expect(screen.getByText("HTTP 500")).toBeInTheDocument();
    expect(screen.getByText("Note: checking")).toBeInTheDocument();
  });

  it("offers a retry when loading fails", async () => {
    vi.mocked(fetchAlertDetails)
      .mockRejectedValueOnce(new Error("Boom"))
      .mockResolvedValue(details);
    render(<AlertDetailDrawer alert={alert} onClose={() => {}} />);

    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("img")).toBeInTheDocument();
  });

  it("closes with Escape", () => {
    vi.mocked(fetchAlertDetails).mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();
    render(<AlertDetailDrawer alert={alert} onClose={onClose} />);

    fireEvent.keyDown(document, { key: "Escape" });

    expect(onClose).toHaveBeenCalled();
  });
});
