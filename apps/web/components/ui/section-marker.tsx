/** Section opener: red index + hairline rule + muted label. "00 ─── label" */
export function SectionMarker({
  index,
  label,
}: {
  index: string;
  label: string;
}) {
  return (
    <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-[0.22em]">
      <span style={{ color: "#e63946" }}>{index}</span>
      <span
        aria-hidden
        className="inline-block h-px w-8"
        style={{ backgroundColor: "#f5f5f5" }}
      />
      <span style={{ color: "#888" }}>{label}</span>
    </div>
  );
}

/** Thin horizontal rule with an optional inline label. */
export function Hairline({
  label,
  strong = false,
  className = "",
}: {
  label?: string;
  /** Brighter foreground rule instead of the subtle default. */
  strong?: boolean;
  className?: string;
}) {
  const color = strong ? "#f5f5f5" : "#1f1f1f";

  if (!label) {
    return (
      <div
        className={className}
        style={{ height: 1, backgroundColor: color }}
      />
    );
  }

  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <span
        aria-hidden
        className="inline-block h-px w-8"
        style={{ backgroundColor: color }}
      />
      <span className="font-mono text-[10px] uppercase tracking-[0.22em] text-[#888]">
        {label}
      </span>
      <span
        aria-hidden
        className="inline-block h-px flex-1"
        style={{ backgroundColor: color }}
      />
    </div>
  );
}
