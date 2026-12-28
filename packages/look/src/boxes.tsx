/** @jsxImportSource react */
import { parseUsdc, type Usdc } from "@obscura/money";
import { type ChangeEvent, type KeyboardEvent, useId } from "react";
import { TheirText } from "./house.tsx";
import { fit } from "./money.tsx";

type BoxProps = { label: string; text: string; problem?: string };
type AmountProps = BoxProps & {
  onText: (text: string, amount: Usdc | null) => void;
};
type TextProps = BoxProps & { onText: (text: string) => void };

function readAmount(text: string, problem = "") {
  const amount = parseUsdc(text);
  return {
    amount,
    problem:
      amount !== null
        ? problem
        : text === ""
          ? ""
          : "Type an amount like 1250.50",
  };
}

function Box({
  label,
  text,
  onText,
  problem = "",
  amount,
}: TextProps & { amount: boolean }) {
  const id = useId();
  const error = id + "-problem";
  const input = {
    id,
    value: text,
    autoComplete: "off",
    autoCorrect: "off",
    autoCapitalize: "off",
    spellCheck: false,
    "aria-invalid": problem !== "",
    "aria-describedby": error,
    onChange(event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) {
      onText(event.currentTarget.value);
    },
    onKeyDown(event: KeyboardEvent) {
      if (event.key === "Enter" && !event.nativeEvent.isComposing)
        event.preventDefault();
    },
  };
  return (
    <div className={amount ? "amount" : "field"}>
      {amount ? (
        <label className="entry" htmlFor={id} style={fit(text.length)}>
          $
          <span className="fit">
            <span className="ghost" aria-hidden="true">
              {text === "" ? "0" : text}
            </span>
            <input
              {...input}
              inputMode="decimal"
              aria-label={label}
              placeholder="0"
            />
          </span>
          <span className="unit">USDC</span>
        </label>
      ) : (
        <>
          <label htmlFor={id}>
            <TheirText>{label}</TheirText>
          </label>
          <textarea {...input} rows={1} />
        </>
      )}
      <div id={error} role="alert" className="error">
        {problem}
      </div>
    </div>
  );
}

export function AmountBox({ label, text, onText, problem }: AmountProps) {
  return (
    <Box
      amount
      label={label}
      text={text}
      problem={readAmount(text, problem).problem}
      onText={(value) => onText(value, readAmount(value).amount)}
    />
  );
}

export function TextBox({ label, text, onText, problem = "" }: TextProps) {
  return (
    <Box
      amount={false}
      label={label}
      text={text}
      problem={problem}
      onText={onText}
    />
  );
}
