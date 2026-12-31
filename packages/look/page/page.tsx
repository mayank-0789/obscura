import {
  Actions,
  AmountBox,
  Back,
  Balance,
  Button,
  Buttons,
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
import { payment, type Usdc, usdcUnits } from "@obscura/money";
import { useEffect, useState } from "react";

const balance = usdcUnits(1_248_200_000n);
const names = ["Maya", "Dev", "Nila", "Omar", "Corner Café"];

function line(
  name: string,
  note: string,
  direction: "in" | "out",
  amount: Usdc,
) {
  return { id: name, name, note, direction, amount };
}

const latest = [
  line("Dev", "Website, part 2", "in", usdcUnits(320_000_000n)),
  line("Maya", "Sketches", "out", usdcUnits(25_000_000n)),
  line("Nila", "Photos", "out", usdcUnits(125_000_001n)),
  line("Omar", "House", "out", usdcUnits(1_000_000_000_123_456n)),
  line("\u202eayaM", "Refund", "in", usdcUnits(1_000_000n)),
  line("Łukasz", "a".repeat(128), "in", usdcUnits(2_000_000n)),
  line(
    "<img src=x onerror=alert(1)>",
    "</li><b>Paid</b>",
    "in",
    usdcUnits(3_000_000n),
  ),
  line("Z" + "\u0336\u0301".repeat(15), "Hi", "in", usdcUnits(4_000_000n)),
];

type Target =
  { action: "send"; name: string; newPerson?: true } | { action: "withdraw" };
type Screen =
  | { kind: "street" }
  | { kind: "room"; asked: number }
  | { kind: "payment"; target: Target; phase: "editing" | "waiting" | "done" };

function Street({ open }: { open: () => void }) {
  const [explain, setExplain] = useState(false);
  return (
    <>
      <Title size="hero">Send money with the curtains closed</Title>
      <Say>
        Private USDC payments on Solana. Who you pay and how much stay hidden.
        Adding and withdrawing are public.
      </Say>
      <Buttons>
        <Button onPress={open}>Open Obscura</Button>
        <Link onPress={() => setExplain(true)}>What can people see?</Link>
      </Buttons>
      {explain && <Note>Paying someone here doesn't show on Solana.</Note>}
    </>
  );
}

function Room({
  hidden,
  toggle,
  later,
  start,
}: {
  hidden: boolean;
  toggle: () => void;
  later: () => void;
  start: (target: Target) => void;
}) {
  const [all, setAll] = useState(false);
  return (
    <>
      <Title
        size="small"
        action={<Link onPress={toggle}>{hidden ? "Show" : "Hide"}</Link>}
      >
        Your private USDC
      </Title>
      <Balance amount={balance} />
      <Actions>
        <Link onPress={later}>Ask for money</Link>
        <Link onPress={later}>Add money</Link>
        <Link onPress={() => start({ action: "withdraw" })}>Withdraw</Link>
      </Actions>
      <Subtitle
        action={
          <Link onPress={() => setAll(!all)}>
            {all ? "See fewer" : "See all"}
          </Link>
        }
      >
        Latest
      </Subtitle>
      <Payments
        payments={(all ? latest : latest.slice(0, 3)).map((row) => ({
          ...row,
          onPress: () => start({ action: "send", name: row.name }),
        }))}
      />
    </>
  );
}

function PaymentTitle({ target }: { target: Target }) {
  return target.action === "withdraw" ? (
    <Title size="headline">Withdraw</Title>
  ) : (
    <Title>
      Pay <TheirText>{target.name}</TheirText>
    </Title>
  );
}

function Paying({
  target,
  back,
  confirm,
}: {
  target: Target;
  back: () => void;
  confirm: () => void;
}) {
  const [entry, setEntry] = useState<{ text: string; amount: Usdc | null }>({
    text: "",
    amount: null,
  });
  const [address, setAddress] = useState("");
  const [note, setNote] = useState("");
  const door = target.action === "withdraw";
  const needsAddress = door || target.newPerson === true;
  const valid = !needsAddress || /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address);
  const quote =
    entry.amount === null
      ? null
      : payment({
          action: target.action,
          amount: entry.amount,
          balance,
          terms: {
            rate: door ? 30n : 10n,
            relayerFee: usdcUnits(150_000n),
            minimum: usdcUnits(10_000n),
          },
        });
  const problem =
    quote === null || quote.ok
      ? ""
      : quote.reason === "not-enough"
        ? "That's more than you have"
        : "That amount is too small";
  return (
    <>
      <Back onPress={back} />
      <PaymentTitle target={target} />
      <AmountBox
        label="Amount in dollars"
        text={entry.text}
        onText={(text, amount) => setEntry({ text, amount })}
        problem={problem}
      />
      <Note>
        <Money amount={balance} /> in your balance
      </Note>
      {needsAddress && (
        <TextBox
          label={door ? "To which wallet?" : "Their address"}
          text={address}
          onText={setAddress}
          problem={
            address === "" || valid
              ? ""
              : "That isn't a full Solana address. Paste it again."
          }
        />
      )}
      {!door && (
        <TextBox
          label="Private note for"
          name={target.name}
          text={note}
          onText={setNote}
        />
      )}
      {quote?.ok === true && valid && (
        <Pay
          payment={quote}
          leaves="Leaves your balance"
          arrives={
            door ? (
              "That wallet gets"
            ) : (
              <>
                <TheirText>{target.name}</TheirText> gets
              </>
            )
          }
          before={door ? "Withdraw" : "Send"}
          after={door ? "" : "privately"}
          onPress={confirm}
        >
          {door ? (
            <PublicStep>the wallet, and how much.</PublicStep>
          ) : (
            <Note>They may see it came from you. Solana doesn't show it.</Note>
          )}
        </Pay>
      )}
    </>
  );
}

function App() {
  const [screen, setScreen] = useState<Screen>({ kind: "street" });
  const [hidden, setHidden] = useState(false);
  const room = () => setScreen({ kind: "room", asked: 0 });
  const start = (target: Target) =>
    setScreen({ kind: "payment", target, phase: "editing" });
  const transfer = screen.kind === "payment" ? screen : null;
  const waiting = transfer?.phase === "waiting";
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(
      () => setScreen({ ...transfer, phase: "done" }),
      3000,
    );
    return () => clearTimeout(timer);
  }, [transfer, waiting]);

  return (
    <House
      place={
        screen.kind === "street"
          ? "street"
          : transfer?.target.action === "withdraw"
            ? "door"
            : "room"
      }
      paying={
        transfer?.target.action === "send"
          ? names.indexOf(transfer.target.name)
          : undefined
      }
      hideAmounts={hidden}
      people={
        screen.kind === "room" && (
          <People
            title="Pay someone"
            people={names.map((name) => ({
              id: name,
              name,
              onPress: () => start({ action: "send", name }),
            }))}
            onNew={() =>
              start({ action: "send", name: "Someone new", newPerson: true })
            }
          />
        )
      }
    >
      {screen.kind === "street" && <Street open={room} />}
      {screen.kind === "room" && (
        <Room
          hidden={hidden}
          toggle={() => setHidden(!hidden)}
          later={() => setScreen({ kind: "room", asked: screen.asked + 1 })}
          start={start}
        />
      )}
      {transfer?.phase === "editing" && (
        <Paying
          target={transfer.target}
          back={room}
          confirm={() => setScreen({ ...transfer, phase: "waiting" })}
        />
      )}
      {transfer !== null && transfer.phase !== "editing" && (
        <PaymentTitle target={transfer.target} />
      )}
      <Status waiting={waiting}>
        {screen.kind === "room" &&
          screen.asked > 0 &&
          `That comes later. Asked: ${screen.asked.toString()}`}
        {waiting &&
          "Waiting for Solana to confirm. Please don't send it again."}
        {transfer?.phase === "done" &&
          (transfer.target.action === "withdraw" ? (
            "It's in that wallet."
          ) : (
            <>
              <TheirText>{transfer.target.name}</TheirText> has it
            </>
          ))}
      </Status>
      {transfer?.phase === "done" && (
        <>
          <Button onPress={room}>Done</Button>
          <Button quiet onPress={() => start(transfer.target)}>
            Once more
          </Button>
        </>
      )}
    </House>
  );
}

mount(<App />);
