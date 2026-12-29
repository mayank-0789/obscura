import {
  Balance,
  Button,
  House,
  Link,
  Money,
  mount,
  Note,
  Pay,
  Payments,
  Say,
  Status,
  TheirText,
  Title,
} from "@obscura/look";
import { payment, usdcUnits } from "@obscura/money";
import { useState } from "react";

function Changing() {
  const [step, setStep] = useState(1);
  const [hidden, setHidden] = useState(false);
  const [pressed, setPressed] = useState("nothing");
  const even = step % 2 === 0;
  const name = even ? "Maya" : "Dev";
  const amount = usdcUnits(BigInt(step) * 1_111_111_111n);
  const quote = payment({
    action: "send",
    amount,
    balance: usdcUnits(1_000_000_000_000n),
    terms: {
      rate: 10n,
      relayerFee: usdcUnits(150_000n),
      minimum: usdcUnits(10_000n),
    },
  });
  return (
    <House place="room" hideAmounts={hidden}>
      <Title>Parts that change</Title>
      <Balance amount={amount} />
      <Note>
        <Money amount={amount} /> in your balance
      </Note>
      <Status>
        <TheirText>{name}</TheirText> has <Money amount={amount} /> now
      </Status>
      <Payments
        payments={[
          {
            id: "changes",
            name,
            note: "Sketches",
            amount,
            direction: even ? "in" : "out",
            onPress: () => setPressed("changes"),
          },
          {
            id: "same letters",
            name: even ? "Ann" : "An",
            note: even ? "a" : "na",
            amount: usdcUnits(1_000_000n),
            direction: "in",
            onPress: () => setPressed("same letters"),
          },
        ]}
      />
      {quote.ok && (
        <Pay
          payment={quote}
          leaves="Leaves your balance"
          arrives={
            <>
              <TheirText>{name}</TheirText> gets
            </>
          }
          before="Send"
          after="privately"
          onPress={() => setPressed("pay")}
        />
      )}
      <Link onPress={() => setStep(step + 1)}>Change</Link>
      <Link onPress={() => setHidden(!hidden)}>Hide or show</Link>
      <Button onPress={() => setPressed("outer")}>
        Outer <Link onPress={() => setPressed("inner")}>Inner</Link>
      </Button>
      <Say>Pressed: {pressed}</Say>
    </House>
  );
}

mount(<Changing />);
