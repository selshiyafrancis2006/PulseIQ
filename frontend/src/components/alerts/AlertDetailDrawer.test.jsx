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
  it("acknowledges an unresolved alert from the drawer", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);
    const onAcknowledge = vi.fn();

    render(
      <AlertDetailDrawer
        alert={alert}
        onClose={() => {}}
        onAcknowledge={onAcknowledge}
      />
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Acknowledge alert" })
    );

    expect(onAcknowledge).toHaveBeenCalledWith(7);
  });

  it("disables the acknowledgement button while acknowledging", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);

    render(
      <AlertDetailDrawer
        alert={alert}
        onClose={() => {}}
        onAcknowledge={vi.fn()}
        isAcknowledging
      />
    );

    expect(
      await screen.findByRole("button", { name: "Acknowledging..." })
    ).toBeDisabled();
  });

  it("does not show acknowledgement for an already acknowledged alert", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);

    render(
      <AlertDetailDrawer
        alert={{ ...alert, acknowledged_at: "2026-12-10T10:05:00Z" }}
        onClose={() => {}}
        onAcknowledge={vi.fn()}
      />
    );

    await screen.findByText("Note: checking");

    expect(
      screen.queryByRole("button", { name: "Acknowledge alert" })
    ).not.toBeInTheDocument();
  });
  it("unacknowledges an acknowledged alert from the drawer", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);
    const onUnacknowledge = vi.fn();

    render(
      <AlertDetailDrawer
        alert={{ ...alert, acknowledged_at: "2026-12-10T10:05:00Z" }}
        onClose={() => {}}
        onUnacknowledge={onUnacknowledge}
      />
    );

    fireEvent.click(
      await screen.findByRole("button", { name: "Unacknowledge alert" })
    );

    expect(onUnacknowledge).toHaveBeenCalledWith(7);
  });

  it("disables the unacknowledge button while the request is pending", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);

    render(
      <AlertDetailDrawer
        alert={{ ...alert, acknowledged_at: "2026-12-10T10:05:00Z" }}
        onClose={() => {}}
        onUnacknowledge={vi.fn()}
        isUnacknowledging
      />
    );

    expect(
      await screen.findByRole("button", { name: "Unacknowledging..." })
    ).toBeDisabled();
  });

  it("displays an unacknowledgement error", async () => {
    vi.mocked(fetchAlertDetails).mockResolvedValue(details);

    render(
      <AlertDetailDrawer
        alert={{ ...alert, acknowledged_at: "2026-12-10T10:05:00Z" }}
        onClose={() => {}}
        onUnacknowledge={vi.fn()}
        unacknowledgementError="Could not undo this acknowledgement."
      />
    );

    expect(
      await screen.findByRole("alert")
    ).toHaveTextContent("Could not undo this acknowledgement.");
  });

  it("traps forward Tab from the last control to the first", () => {
    vi.mocked(fetchAlertDetails).mockReturnValue(new Promise(() => {}));
    render(<AlertDetailDrawer alert={alert} onClose={() => {}} />);

    const acknowledge = screen.getByRole("button", { name: "Acknowledge alert" });
    const close = screen.getByRole("button", { name: "Close" });

    close.focus();
    fireEvent.keyDown(document, { key: "Tab" });

    expect(document.activeElement).toBe(acknowledge);
  });

  it("traps reverse Tab from the first control to the last", () => {
    vi.mocked(fetchAlertDetails).mockReturnValue(new Promise(() => {}));
    render(<AlertDetailDrawer alert={alert} onClose={() => {}} />);

    const acknowledge = screen.getByRole("button", { name: "Acknowledge alert" });
    const close = screen.getByRole("button", { name: "Close" });

    acknowledge.focus();
    fireEvent.keyDown(document, { key: "Tab", shiftKey: true });

    expect(document.activeElement).toBe(close);
  });

  it("restores focus to the previously focused element when unmounted", () => {
    vi.mocked(fetchAlertDetails).mockReturnValue(new Promise(() => {}));

    const trigger = document.createElement("button");
    trigger.textContent = "Open alert details";
    document.body.appendChild(trigger);
    trigger.focus();

    const { unmount } = render(
      <AlertDetailDrawer alert={alert} onClose={() => {}} />
    );

    expect(screen.getByRole("button", { name: "Close" })).toHaveFocus();

    unmount();

    expect(trigger).toHaveFocus();
    trigger.remove();
  });
});
