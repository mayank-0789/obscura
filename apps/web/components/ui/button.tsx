import type {
  AnchorHTMLAttributes,
  ButtonHTMLAttributes,
} from "react";
import { cn } from "./cn";

export type Variant = "accent" | "haz" | "signal" | "ink" | "surface" | "ghost";
type Size = "sm" | "md";

const base =
  "inline-flex items-center justify-center gap-2 font-display uppercase tracking-wide leading-none cursor-pointer select-none transition-colors disabled:opacity-50 disabled:pointer-events-none outline-none focus-visible:outline focus-visible:outline-[3px] focus-visible:outline-offset-2 focus-visible:outline-accent";

const variants: Record<Variant, string> = {
  accent: "bg-accent text-surface brut-border brut-shadow-sm brut-press",
  haz: "bg-hazard text-ink brut-border brut-shadow-sm brut-press",
  signal: "bg-signal text-surface brut-border brut-shadow-sm brut-press",
  ink: "bg-ink text-surface brut-border brut-shadow-sm brut-press",
  surface: "bg-surface text-ink brut-border brut-shadow-sm brut-press",
  ghost: "bg-transparent text-ink hover:bg-ink/5",
};

const sizes: Record<Size, string> = {
  sm: "min-h-[44px] px-4 text-xs",
  md: "min-h-[52px] px-6 text-sm",
};

type CommonProps = { variant?: Variant; size?: Size; className?: string };

type ButtonAsButton = CommonProps &
  Omit<ButtonHTMLAttributes<HTMLButtonElement>, keyof CommonProps> & {
    as?: "button";
  };

type ButtonAsAnchor = CommonProps &
  Omit<AnchorHTMLAttributes<HTMLAnchorElement>, keyof CommonProps> & {
    as: "a";
  };

export type ButtonProps = ButtonAsButton | ButtonAsAnchor;

export function Button({
  variant = "ink",
  size = "md",
  className,
  as = "button",
  ...rest
}: ButtonProps) {
  const classes = cn(base, variants[variant], sizes[size], className);

  if (as === "a") {
    return <a className={classes} {...(rest as AnchorHTMLAttributes<HTMLAnchorElement>)} />;
  }

  const buttonProps = rest as ButtonHTMLAttributes<HTMLButtonElement>;
  return <button type={buttonProps.type ?? "button"} className={classes} {...buttonProps} />;
}
