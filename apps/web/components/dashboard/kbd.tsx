export function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[18px] items-center justify-center brut-border-thin bg-paper px-1.5 py-px font-mono text-[10px] font-medium text-ink">
      {children}
    </kbd>
  );
}
