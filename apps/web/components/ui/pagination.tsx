import { Button } from "./button";

export function Pagination({
  page,
  pageCount,
  onPage,
}: {
  page: number;
  pageCount: number;
  onPage: (page: number) => void;
}) {
  if (pageCount <= 1) return null;

  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-3"
    >
      <div className="flex gap-2">
        <Button
          variant="surface"
          size="sm"
          onClick={() => onPage(1)}
          disabled={page <= 1}
          aria-label="First page"
        >
          «
        </Button>
        <Button
          variant="surface"
          size="sm"
          onClick={() => onPage(page - 1)}
          disabled={page <= 1}
        >
          Prev
        </Button>
      </div>
      <span className="font-mono text-xs uppercase tracking-wider text-muted">
        Page {page} of {pageCount}
      </span>
      <Button
        variant="surface"
        size="sm"
        onClick={() => onPage(page + 1)}
        disabled={page >= pageCount}
      >
        Next
      </Button>
    </nav>
  );
}
