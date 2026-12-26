import { beforeEach, expect, test, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import api from "../../services/api";
import ServiceGroups from "./ServiceGroups";

vi.mock("../../services/api", () => ({
  default: { post: vi.fn(), put: vi.fn(), delete: vi.fn() },
}));

const services = [{ id: "apm:2:shop:api", type: "apm", name: "shop:api" }];

beforeEach(() => vi.resetAllMocks());

test("creates a service from the selected members", async () => {
  api.post.mockResolvedValue({});
  const refresh = vi.fn();
  render(<ServiceGroups groups={[]} services={services} refresh={refresh} />);

  fireEvent.click(screen.getByRole("button", { name: "New service" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Service name" }), {
    target: { value: "Shop" },
  });
  fireEvent.click(screen.getByRole("checkbox"));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() => expect(refresh).toHaveBeenCalled());
  expect(api.post).toHaveBeenCalledWith("/service-health/groups", {
    name: "Shop",
    members: [{ type: "apm", host_id: 2, service_name: "shop:api" }],
  });
});

test("asks for confirmation before deleting", async () => {
  api.delete.mockResolvedValue({});
  const group = { id: "1", name: "Shop", status: "Down", reason: "", members: [] };
  render(<ServiceGroups groups={[group]} services={[]} refresh={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Delete" }));
  expect(api.delete).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm delete" }));

  await waitFor(() =>
    expect(api.delete).toHaveBeenCalledWith("/service-health/groups/1"),
  );
});

test("lets an unavailable member be removed", async () => {
  api.put.mockResolvedValue({});
  const group = {
    id: "1", name: "Shop", status: "No data", reason: "",
    members: [{ type: "apm", host_id: 2, service_name: "gone", service: null }],
  };
  render(<ServiceGroups groups={[group]} services={[]} refresh={() => {}} />);

  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  fireEvent.click(screen.getByRole("checkbox", { name: /apm:2:gone/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save" }));

  await waitFor(() =>
    expect(api.put).toHaveBeenCalledWith("/service-health/groups/1", {
      name: "Shop",
      members: [],
    }),
  );
});

test("shows the host name for APM members", () => {
  render(
    <ServiceGroups
      groups={[]}
      services={[
        {
          id: "apm:2:api",
          type: "apm",
          name: "api",
          description: "Application service on web",
        },
        {
          id: "apm:3:api",
          type: "apm",
          name: "api",
          description: "Application service on worker",
        },
      ]}
      refresh={() => {}}
    />,
  );

  fireEvent.click(screen.getByRole("button", { name: "New service" }));

  expect(screen.getByText("api (apm · web)")).toBeInTheDocument();
  expect(screen.getByText("api (apm · worker)")).toBeInTheDocument();
});
