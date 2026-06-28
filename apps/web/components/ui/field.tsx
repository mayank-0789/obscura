"use client";

import { useId } from "react";
import type { InputHTMLAttributes } from "react";
import { Input } from "./input";
import { cn } from "./cn";

type FieldProps = InputHTMLAttributes<HTMLInputElement> & {
  label: string;
  error?: string;
  helper?: string;
};

export function Field({
  label,
  error,
  helper,
  className,
  id,
  ...rest
}: FieldProps) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;
  const messageId = error
    ? `${fieldId}-error`
    : helper
      ? `${fieldId}-helper`
      : undefined;

  return (
    <div className={cn("flex flex-col gap-1.5", className)}>
      <label
        htmlFor={fieldId}
        className="font-mono text-xs uppercase tracking-wider text-ink"
      >
        {label}
      </label>
      <Input
        id={fieldId}
        aria-invalid={error ? true : undefined}
        aria-describedby={messageId}
        className={error ? "outline outline-[3px] outline-offset-0 outline-signal" : undefined}
        {...rest}
      />
      {error ? (
        <p id={messageId} className="font-mono text-xs text-signal">
          {error}
        </p>
      ) : helper ? (
        <p id={messageId} className="font-mono text-xs text-muted">
          {helper}
        </p>
      ) : null}
    </div>
  );
}
