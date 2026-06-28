export function SectionMarker({
  index,
  label,
}: {
  index: string;
  label: string;
}) {
  return (
    <div className="flex items-center gap-3 font-mono text-[10px] uppercase tracking-wider">
      <span className="text-signal">{index}</span>
      <span aria-hidden className="inline-block h-[2px] w-8 bg-ink" />
      <span className="text-muted">{label}</span>
    </div>
  );
}

export function Hairline({
  label,
  className = "",
}: {
  label?: string;
  className?: string;
}) {
  if (!label) {
    return <div className={className} style={{ height: 2, backgroundColor: "#0B0B0B" }} />;
  }
  return (
    <div className={`flex items-center gap-3 ${className}`}>
      <span aria-hidden className="inline-block h-[2px] w-8 bg-ink" />
      <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
        {label}
      </span>
      <span aria-hidden className="inline-block h-[2px] flex-1 bg-ink" />
    </div>
  );
}
