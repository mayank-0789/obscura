/** @jsxImportSource react */
import { parseUsdc, type Usdc } from "@obscura/money";
import { useId } from "react";
import { TheirText } from "./house.tsx";
import { fit } from "./money.tsx";

type BoxProps = { label: string; text: string; problem?: string };
type AmountProps = BoxProps & {
  onText: (text: string, amount: Usdc | null) => void;
};
type TextProps = BoxProps & { onText: (text: string) => void };

function Box({
  label,
  text,
  onText,
  problem = "",
  amount,
}: TextProps & { amount: boolean }) {
  const id = useId();
  const error = id + "-problem";
  const input = (
    <textarea
      id={id}
      rows={1}
      value={text}
      inputMode={amount ? "decimal" : undefined}
      placeholder={amount ? "0" : undefined}
      aria-label={amount ? label : undefined}
      autoComplete="off"
      autoCorrect="off"
      autoCapitalize="off"
      spellCheck={false}
      aria-invalid={problem !== ""}
      aria-describedby={error}
      onChange={(event) => onText(event.currentTarget.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.nativeEvent.isComposing)
          event.preventDefault();
      }}
    />
  );
  return (
    <div className={amount ? "amount" : "field"}>
      {amount ? (
        <label className="entry" htmlFor={id} style={fit(text.length)}>
          <span className="fit">${input}</span>
          <span className="unit">USDC</span>
        </label>
      ) : (
        <>
          <label htmlFor={id}>
            <TheirText>{label}</TheirText>
          </label>
          {input}
        </>
      )}
      <div id={error} role="alert" className="error">
        {problem}
      </div>
    </div>
  );
}

export function AmountBox({ label, text, onText, problem = "" }: AmountProps) {
  return (
    <Box
      amount
      label={label}
      text={text}
      problem={
        text === ""
          ? ""
          : parseUsdc(text) === null
            ? "Type an amount like 1250.50"
            : problem
      }
      onText={(value) => onText(value, parseUsdc(value))}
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
