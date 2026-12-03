import { beforeEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ProcessRuleCard from "./ProcessRuleCard";
import {
  updateProcessRule,
  deleteProcessRule
} from "../../services/alert.service";

vi.mock("../../services/alert.service", () => ({
  updateProcessRule: vi.fn(),
  deleteProcessRule: vi.fn()
}));

const rule = {
  id: 12,
  process_name: "node.exe",
  metric_name: "cpu",
  operator: ">",
  threshold: 80,
  duration: 2,
  host_id: 7,
  is_active: true
};

describe("ProcessRuleCard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders process rule details and host scope", () => {
    render(
      <ProcessRuleCard
        rule={rule}
        hosts={[{ id: 7, name: "Development host" }]}
        setProcessRules={vi.fn()}
        onEdit={vi.fn()}
      />
    );

    expect(screen.getByText("node.exe")).toBeInTheDocument();
    expect(screen.getByText("CPU usage > 80 %")).toBeInTheDocument();
    expect(screen.getByText("Development host")).toBeInTheDocument();
    expect(screen.getByText("2 consecutive samples")).toBeInTheDocument();
    expect(screen.getByText("Enabled")).toBeInTheDocument();
  });

  it("calls onEdit when Edit is clicked", () => {
    const onEdit = vi.fn();
    render(
      <ProcessRuleCard
        rule={rule}
        setProcessRules={vi.fn()}
        onEdit={onEdit}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(onEdit).toHaveBeenCalledOnce();
  });

  it("disables a rule and updates local state", async () => {
    const updated = { ...rule, is_active: false };
    updateProcessRule.mockResolvedValue(updated);
    const setProcessRules = vi.fn();

    render(
      <ProcessRuleCard
        rule={rule}
        setProcessRules={setProcessRules}
        onEdit={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Disable" }));

    await waitFor(() => {
      expect(updateProcessRule).toHaveBeenCalledWith(12, {
        is_active: false
      });
      expect(setProcessRules).toHaveBeenCalledWith(expect.any(Function));
    });

    const updater = setProcessRules.mock.calls[0][0];
    expect(updater([rule])).toEqual([updated]);
  });

  it("deletes a rule only after confirmation", async () => {
    deleteProcessRule.mockResolvedValue({});
    const setProcessRules = vi.fn();

    render(
      <ProcessRuleCard
        rule={rule}
        setProcessRules={setProcessRules}
        onEdit={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Delete" }));
    expect(deleteProcessRule).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Confirm Delete" }));

    await waitFor(() => {
      expect(deleteProcessRule).toHaveBeenCalledWith(12);
      expect(setProcessRules).toHaveBeenCalledWith(expect.any(Function));
    });

    const updater = setProcessRules.mock.calls[0][0];
    expect(updater([rule, { ...rule, id: 13 }])).toEqual([
      { ...rule, id: 13 }
    ]);
  });

  it("shows an API error when updating fails", async () => {
    updateProcessRule.mockRejectedValue(new Error("Update failed"));

    render(
      <ProcessRuleCard
        rule={rule}
        setProcessRules={vi.fn()}
        onEdit={vi.fn()}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Disable" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Update failed");
  });
});