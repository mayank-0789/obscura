/** @jsxImportSource react */
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";
import "./look.css";

export function mount(app: ReactNode): void {
  const root = document.getElementById("app");
  if (root === null) throw new Error("Missing app element");
  createRoot(root).render(app);
}

export function Button({
  onPress,
  children,
}: {
  onPress: () => void;
  quiet?: boolean;
  children: ReactNode;
}) {
  return (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  );
}
