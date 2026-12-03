import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import ProcessRuleForm from "./ProcessRuleForm";

describe("ProcessRuleForm", () => {
  it("renders creation form with default values", () => {
    render(<ProcessRuleForm onSave={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.getByText("Create Watched Process Rule")).toBeInTheDocument();
    expect(screen.getByLabelText("Process name")).toBeInTheDocument();
    expect(screen.getByLabelText("Resource metric")).toHaveValue("cpu");
  });

  it("rejects an empty process name", async () => {
    const onSave = vi.fn();
    render(<ProcessRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Enter a process name.");
    expect(onSave).not.toHaveBeenCalled();
  });

  it("rejects a CPU threshold above 100", async () => {
    const onSave = vi.fn();
    render(<ProcessRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Process name"), {
      target: { value: "node.exe" }
    });
    fireEvent.change(screen.getByLabelText(/Threshold/), {
      target: { value: "101" }
    });
    fireEvent.submit(screen.getByRole("button", { name: "Create Rule" }).closest("form"));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "CPU threshold must be between 0 and 100."
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("submits a normalized global process rule", async () => {
    const onSave = vi.fn().mockResolvedValue({});
    render(<ProcessRuleForm onSave={onSave} onCancel={vi.fn()} />);

    fireEvent.change(screen.getByLabelText("Process name"), {
      target: { value: "  node.exe  " }
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        process_name: "node.exe",
        metric_name: "cpu",
        operator: ">",
        threshold: 80,
        duration: 2,
        host_id: null,
        is_active: true
      });
    });
  });

  it("requires a host when host scope is selected", async () => {
    const onSave = vi.fn();
    render(
      <ProcessRuleForm
        hosts={[{ id: 7, name: "Test host" }]}
        onSave={onSave}
        onCancel={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText("Process name"), {
      target: { value: "node.exe" }
    });
    fireEvent.change(screen.getByLabelText("Apply rule to"), {
      target: { value: "host" }
    });
    fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Select a host for this rule."
    );
    expect(onSave).not.toHaveBeenCalled();
  });

  it("submits memory rules with the selected host", async () => {
    const onSave = vi.fn().mockResolvedValue({});
    render(
      <ProcessRuleForm
        hosts={[{ id: 7, name: "Test host" }]}
        onSave={onSave}
        onCancel={vi.fn()}
      />
    );

    fireEvent.change(screen.getByLabelText("Process name"), {
      target: { value: "java" }
    });
    fireEvent.change(screen.getByLabelText("Resource metric"), {
      target: { value: "memory_mb" }
    });
    fireEvent.change(screen.getByLabelText("Apply rule to"), {
      target: { value: "host" }
    });
    fireEvent.change(screen.getByLabelText("Host"), {
      target: { value: "7" }
    });
    fireEvent.change(screen.getByLabelText(/Threshold/), {
      target: { value: "512" }
    });

    fireEvent.click(screen.getByRole("button", { name: "Create Rule" }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith(
        expect.objectContaining({
          process_name: "java",
          metric_name: "memory_mb",
          threshold: 512,
          host_id: 7
        })
      );
    });
  });

  it("loads existing values when editing", () => {
    render(
      <ProcessRuleForm
        rule={{
          process_name: "worker",
          metric_name: "memory_mb",
          operator: ">=",
          threshold: 256,
          duration: 4,
          host_id: 7,
          is_active: false
        }}
        hosts={[{ id: 7, name: "Test host" }]}
        onSave={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByText("Edit Watched Process Rule")).toBeInTheDocument();
    expect(screen.getByLabelText("Process name")).toHaveValue("worker");
    expect(screen.getByLabelText("Resource metric")).toHaveValue("memory_mb");
    expect(screen.getByLabelText("Condition")).toHaveValue(">=");
    expect(screen.getByLabelText(/Threshold/)).toHaveValue(256);
    expect(screen.getByLabelText("Host")).toHaveValue("7");
    expect(screen.getByLabelText("Enable this rule")).not.toBeChecked();
  });
});