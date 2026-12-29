/** @jsxImportSource react */
import { parseUsdc, type Usdc } from "@obscura/money";
import { useId } from "react";
import { TheirText, Words } from "./house.tsx";
import { fit } from "./money.tsx";

type BoxProps = { label: string; text: string; problem?: string };
type AmountProps = BoxProps & {
  onText: (text: string, amount: Usdc | null) => void;
};
type TextProps = BoxProps & { name?: string; onText: (text: string) => void };

function Box({
  label,
  name = "",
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
      translate="no"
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
            <Words>
              {label}
              {name !== "" && (
                <>
                  {" "}
                  <TheirText>{name}</TheirText>
                </>
              )}
            </Words>
          </label>
          {input}
        </>
      )}
      <div id={error} role="alert" className="error">
        <Words>{problem}</Words>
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

export function TextBox(props: TextProps) {
  return <Box {...props} amount={false} />;
}
