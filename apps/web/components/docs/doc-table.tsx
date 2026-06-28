import type { ReactNode } from "react";
import { cn } from "@/components/ui/cn";

// MDX-only table primitive: Turbopack rejects remark-gfm plugin fns.
export function DocTable({
  headers,
  rows,
}: {
  headers: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="mt-6 overflow-x-auto border border-border">
      <table className="w-full border-collapse text-left text-[13.5px]">
        <thead>
          <tr>
            {headers.map((h) => (
              <th
                key={h}
                className="border-b border-border bg-surface px-4 py-3 text-left font-mono text-[10px] uppercase tracking-wider text-muted"
              >
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td
                  key={j}
                  className={cn(
                    "px-4 py-3 align-top text-ink",
                    i < rows.length - 1 && "border-b border-border",
                  )}
                >
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
