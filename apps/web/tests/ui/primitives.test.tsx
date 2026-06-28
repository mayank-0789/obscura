// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { Button } from "../../components/ui/button";
import { Badge } from "../../components/ui/badge";
import { ConfirmDialog } from "../../components/ui/confirm-dialog";
import { DataTable } from "../../components/ui/data-table";

describe("Button", () => {
  it("renders a real <button> with a default type of button", () => {
    render(<Button>Go</Button>);
    const el = screen.getByRole("button", { name: "Go" });
    expect(el.tagName).toBe("BUTTON");
    expect(el).toHaveAttribute("type", "button");
  });

  it("renders an <a> when as='a'", () => {
    render(
      <Button as="a" href="/x">
        Link
      </Button>,
    );
    const el = screen.getByRole("link", { name: "Link" });
    expect(el.tagName).toBe("A");
    expect(el).toHaveAttribute("href", "/x");
  });
});

describe("Badge", () => {
  it("maps the confirmed status to the confidential fill", () => {
    render(<Badge status="confirmed">paid</Badge>);
    expect(screen.getByText("paid").className).toContain("bg-confidential");
  });
});

describe("ConfirmDialog", () => {
  it("calls onCancel when Escape is pressed", () => {
    const onCancel = vi.fn();
    render(
      <ConfirmDialog
        open
        title="Delete"
        body="Sure?"
        onConfirm={() => {}}
        onCancel={onCancel}
      />,
    );
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("renders nothing when closed", () => {
    render(
      <ConfirmDialog
        open={false}
        title="Delete"
        body="Sure?"
        onConfirm={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});

describe("DataTable", () => {
  it("renders both the desktop table and the mobile card for each row", () => {
    render(
      <DataTable
        rows={[{ id: "a", name: "Alpha" }]}
        getRowKey={(r) => r.id}
        columns={[{ key: "name", header: "Name", render: (r) => r.name }]}
        renderCard={(r) => <div>card:{r.name}</div>}
      />,
    );
    expect(screen.getByText("card:Alpha")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
  });
});
