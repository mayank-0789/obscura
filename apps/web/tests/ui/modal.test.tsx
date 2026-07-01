// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render } from "@testing-library/react";
import { Modal } from "../../components/ui/modal";

describe("Modal focus stability", () => {
  it("keeps focus on a focused input when onClose identity changes on re-render", () => {
    // Reproduces the create-agent bug: the parent passes an inline arrow for
    // onClose, so every keystroke re-render hands Modal a new onClose reference.
    // The open-time focus effect must NOT re-run and steal focus to the × button.
    const { rerender, getByLabelText } = render(
      <Modal open onClose={() => {}} title="Test">
        <input aria-label="name" />
      </Modal>,
    );

    const input = getByLabelText("name") as HTMLInputElement;
    input.focus();
    expect(document.activeElement).toBe(input);

    // New onClose function reference — what an inline `onClose={() => ...}` yields
    // on every keystroke re-render of the parent.
    rerender(
      <Modal open onClose={() => {}} title="Test">
        <input aria-label="name" />
      </Modal>,
    );

    // Buggy behavior: the effect re-ran and focused the first focusable (× button),
    // yanking focus off the input after a single character.
    expect(document.activeElement).toBe(input);
  });
});
