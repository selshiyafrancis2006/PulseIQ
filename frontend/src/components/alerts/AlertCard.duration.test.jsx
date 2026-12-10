import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import AlertCard from "./AlertCard";

const baseAlert = {
  id: 101,
  metric_name: "cpu_usage",
  current_value: 95,
  threshold_value: 80,
  severity: "Critical",
  timestamp: "2026-12-10T08:00:00.000Z",
};

describe("AlertCard duration", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-10T10:15:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("shows the elapsed duration for an open alert", () => {
    render(<AlertCard alert={baseAlert} />);

    expect(screen.getByText("Open for 2h 15m")).toBeInTheDocument();
  });

  it("keeps the duration running for an acknowledged alert", () => {
    render(
      <AlertCard
        alert={{
          ...baseAlert,
          acknowledged_at: "2026-12-10T08:05:00.000Z",
          acknowledged_by_email: "ops@test.dev",
        }}
      />
    );

    expect(screen.getByText("Open for 2h 15m")).toBeInTheDocument();
    expect(screen.getByText(/Acknowledged by ops@test\.dev/)).toBeInTheDocument();
  });

  it("shows a fixed duration and resolved timestamp for a resolved alert", () => {
    render(
      <AlertCard
        alert={{
          ...baseAlert,
          resolved_at: "2026-12-10T10:15:00.000Z",
        }}
      />
    );

    expect(screen.getByText("Duration: 2h 15m")).toBeInTheDocument();
    expect(screen.getByText(/^Resolved:/)).toBeInTheDocument();
  });

  it("updates an open duration as time passes", () => {
    render(<AlertCard alert={baseAlert} />);

    expect(screen.getByText("Open for 2h 15m")).toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(60000);
    });

    expect(screen.getByText("Open for 2h 16m")).toBeInTheDocument();
  });

  it("does not display duration for an invalid alert timestamp", () => {
    render(
      <AlertCard alert={{ ...baseAlert, timestamp: "not-a-date" }} />
    );

    expect(screen.queryByText(/Open for|Duration:/)).not.toBeInTheDocument();
  });

  it("does not display duration when the resolution timestamp is invalid", () => {
    render(
      <AlertCard
        alert={{
          ...baseAlert,
          resolved_at: "not-a-date",
        }}
      />
    );

    expect(screen.queryByText(/Open for|Duration:/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Resolved:/)).not.toBeInTheDocument();
  });
});