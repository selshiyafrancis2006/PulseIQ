import { startSession } from '../../utils/session';
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import TeamSection from "./TeamSection";
import api from "../../services/api";

vi.mock("../../services/api", () => ({
  default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() },
}));

const tokenFor = (claims) => `x.${btoa(JSON.stringify(claims))}.x`;

beforeEach(() => {
  startSession({ token: tokenFor({ email: "owner@test.dev" }) });
  api.get.mockResolvedValue({ data: [{ id: 2, email: "a@test.dev", role: "viewer" }] });
  api.delete.mockResolvedValue({});
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.resetAllMocks();
});

test("lists members and removes one", async () => {
  render(<TeamSection />);

  fireEvent.click(await screen.findByRole("button", { name: "Remove a@test.dev" }));

  await vi.waitFor(() => expect(screen.queryByText("a@test.dev")).toBeNull());
  expect(api.delete).toHaveBeenCalledWith("/account/team/2");
});

test("is hidden from team members", () => {
  startSession({ token: tokenFor({ email: "a@test.dev", role: "viewer" }) });
  render(<TeamSection />);

  expect(screen.queryByRole("heading", { name: "Team" })).toBeNull();
  expect(api.get).not.toHaveBeenCalled();
});
