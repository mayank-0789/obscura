import {
  Address,
  Balance,
  Button,
  House,
  Link,
  Money,
  mount,
  Note,
  Pay,
  Payments,
  People,
  PublicStep,
  Say,
  Status,
  Subtitle,
  TextBox,
  TheirText,
  Title,
} from "@obscura/look";
import { payment, usdcUnits } from "@obscura/money";
import { Fragment, useState } from "react";

function Changing() {
  const [step, setStep] = useState(1);
  const [hidden, setHidden] = useState(false);
  const [pressed, setPressed] = useState("nothing");
  const even = step % 2 === 0;
  const name = even ? "Maya" : "Dev";
  const verb = <Fragment key="verb">Went</Fragment>;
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
    <House
      place="room"
      hideAmounts={hidden}
      people={
        <People
          title={even ? "Neighbours" : "People"}
          people={[]}
          onNew={() => setPressed("new")}
        />
      }
    >
      <Title>Part {step}</Title>
      <Address>{(even ? "Ab2" : "Cd34").repeat(11)}</Address>
      <Say>
        {step} of {even ? "many" : "a few"}
      </Say>
      <Balance amount={amount} />
      <Note>
        <Money amount={amount} /> in your {even ? "room" : "balance"}
      </Note>
      <Note>
        <Fragment key={step}>
          Sent <Money amount={amount} />
        </Fragment>
      </Note>
      <Note>
        {even ? [verb] : []}
        {even ? [] : [verb]} <Money amount={amount} />
      </Note>
      <Note>
        {even ? (
          <Fragment key="same">Gone</Fragment>
        ) : (
          <TheirText key="same">Gone</TheirText>
        )}{" "}
        <Money amount={amount} />
      </Note>
      <Note>
        {even ? ["symbol", null, "One"] : <>One</>} <Money amount={amount} />
      </Note>
      <Note>
        {even && "Moved"}
        {!even && "Moved"} <Money amount={amount} />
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
          leaves={even ? "Leaves your room" : "Leaves your balance"}
          arrives={
            even ? (
              "That wallet gets"
            ) : (
              <>
                <TheirText>{name}</TheirText> gets
              </>
            )
          }
          before={even ? "Withdraw" : "Send"}
          after={even ? "" : "privately"}
          onPress={() => setPressed("pay")}
        >
          <PublicStep>{even ? "the wallet." : "how much."}</PublicStep>
        </Pay>
      )}
      <Link onPress={() => setStep(step + 1)}>Change</Link>
      <Link onPress={() => setHidden(!hidden)}>{hidden ? "Show" : "Hide"}</Link>
      <Button quiet onPress={() => setPressed("step")}>
        Step {step}
      </Button>
      <Subtitle>{even ? "Older" : "Latest"}</Subtitle>
      <TextBox
        label="Private note for"
        name={name}
        text="Typed words"
        onText={() => {}}
        problem={even ? "Too long" : "Too short"}
      />
      <Button onPress={() => setPressed("outer")}>
        Outer <Link onPress={() => setPressed("inner")}>Inner</Link>
      </Button>
      <Say>Pressed: {pressed}</Say>
    </House>
  );
}

mount(<Changing />);
