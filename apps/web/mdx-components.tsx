import type { MDXComponents } from "mdx/types";
import { DocLink } from "@/components/docs/doc-link";
import { CodeBlock } from "@/components/docs/code-block";
import { Callout } from "@/components/docs/callout";
import { DocTable } from "@/components/docs/doc-table";

export function useMDXComponents(components: MDXComponents): MDXComponents {
  return {
    ...components,
    h1: (props) => (
      <h1
        className="mt-2 text-[40px] font-semibold leading-[1.08] tracking-tight text-ink"
        {...props}
      />
    ),
    h2: (props) => (
      <h2
        className="mt-14 scroll-mt-24 text-[26px] font-semibold leading-[1.2] tracking-tight text-ink"
        {...props}
      />
    ),
    h3: (props) => (
      <h3 className="mt-10 scroll-mt-24 text-[18px] font-semibold tracking-tight text-ink" {...props} />
    ),
    p: (props) => <p className="mt-5 text-[16px] leading-relaxed text-ink/80" {...props} />,
    ul: (props) => (
      <ul
        className="mt-5 space-y-3 pl-7 text-[16px] leading-relaxed text-ink/80 [&>li]:relative [&>li]:before:absolute [&>li]:before:left-0 [&>li]:before:top-[12px] [&>li]:before:inline-block [&>li]:before:h-[2px] [&>li]:before:w-4 [&>li]:before:bg-accent [&>li]:before:content-['']"
        {...props}
      />
    ),
    ol: (props) => (
      <ol
        className="mt-5 list-decimal space-y-3 pl-5 text-[16px] leading-relaxed text-ink/80 marker:text-muted"
        {...props}
      />
    ),
    a: ({ href = "", ...props }) => {
      const external = /^https?:\/\//.test(href);
      const className =
        "text-accent underline decoration-accent/40 underline-offset-4 transition-colors hover:decoration-accent";
      if (external) {
        return <a href={href} target="_blank" rel="noopener noreferrer" className={className} {...props} />;
      }
      // DocLink rewrites canonical /docs/* links to clean URLs on the subdomain;
      // anchors and other internal links pass through unchanged.
      return <DocLink href={href} className={className} {...props} />;
    },
    code: (props) => (
      <code
        className="border border-border bg-surface px-1.5 py-0.5 font-mono text-[13px] text-accent"
        {...props}
      />
    ),
    pre: (props) => (
      <pre
        className="mt-5 overflow-x-auto border border-border bg-surface p-5 font-mono text-[13px] leading-relaxed text-ink"
        {...props}
      />
    ),
    hr: () => <hr className="mt-12 border-border" />,
    blockquote: (props) => (
      <blockquote
        className="mt-6 border-l-2 border-accent pl-4 text-[16px] leading-relaxed text-muted"
        {...props}
      />
    ),
    table: (props) => (
      <div className="mt-6 overflow-x-auto border border-border">
        <table className="w-full border-collapse text-left text-[13.5px]" {...props} />
      </div>
    ),
    th: (props) => (
      <th
        className="border-b border-border bg-surface px-4 py-3 text-left font-mono text-[10px] uppercase tracking-wider text-muted"
        {...props}
      />
    ),
    td: (props) => (
      <td className="border-b border-border px-4 py-3 align-top text-ink/80 last:border-0" {...props} />
    ),
    strong: (props) => <strong className="font-semibold text-ink" {...props} />,
    CodeBlock,
    Callout,
    DocTable,
    Kbd,
  };
}

function Kbd({ children }: { children: React.ReactNode }) {
  return (
    <kbd className="inline-flex min-w-[18px] items-center justify-center border border-border bg-surface px-1.5 py-px font-mono text-[10px] font-medium text-muted">
      {children}
    </kbd>
  );
}
