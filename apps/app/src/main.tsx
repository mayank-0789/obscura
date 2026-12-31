import {
  Address,
  Back,
  Button,
  Buttons,
  Choices,
  House,
  Link,
  mount,
  Note,
  Say,
  Status,
  TheirText,
  Title,
} from "@obscura/look";
import { isSafe, type RoomState, watchRoom } from "@obscura/safe-page";
import { type ReactElement, useState, useSyncExternalStore } from "react";

function reload() {
  location.reload();
}

addEventListener("pageshow", (event) => {
  if (event.persisted) reload();
});

function Unsafe() {
  return (
    <House place="street">
      <Title size="headline">This page isn't safe here</Title>
      <Status />
      <Say>Use the newest Chrome, Brave or Edge, on a computer.</Say>
      <Note>
        Already there? An extension may be changing this page. Turn it off, then
        load again.
      </Note>
      <Button onPress={reload}>Load again</Button>
    </House>
  );
}

function Choose({
  wallets,
  choose,
  missing,
}: {
  wallets: readonly string[];
  choose: (name: string) => void;
  missing: () => void;
}) {
  const choices = wallets.map((name) => ({
    id: name,
    name,
    onPress: () => choose(name),
  }));
  return (
    <>
      <Choices choices={choices} />
      <Note>Only you can move your money. We never hold it.</Note>
      <Link onPress={missing}>Mine isn't here</Link>
    </>
  );
}

function None() {
  return (
    <>
      <Say>
        Add Phantom (phantom.com), Backpack (backpack.exchange) or Solflare
        (solflare.com) to this browser.
      </Say>
      <Note>
        Type the address yourself. Ads and search results can lead to copies.
      </Note>
      <Button onPress={reload}>I've added one</Button>
    </>
  );
}

function Asking({ wallet, cancel }: { wallet: string; cancel: () => void }) {
  const [help, setHelp] = useState(false);
  return (
    <>
      <Buttons>
        <Link onPress={cancel}>Cancel</Link>
        <Link onPress={() => setHelp(true)}>I don't see it</Link>
      </Buttons>
      {help && (
        <>
          <Note>
            Click the puzzle piece next to the address bar, then {wallet}. Still
            nothing? Load this page again.
          </Note>
          <Link onPress={reload}>Load again</Link>
        </>
      )}
    </>
  );
}

type Room = ReturnType<typeof watchRoom>;
type Screen<S extends RoomState["step"]> = {
  state: Extract<RoomState, { step: S }>;
  room: Room;
};

function Connected({ state, room }: Screen<"connected" | "shut">) {
  const { address, wallet } = state;
  return (
    <>
      <Address>{address}</Address>
      <Say>Check that it's the account you want to use here.</Say>
      <Note>
        {wallet} will ask you to sign a message. It opens your test room and
        moves no money. Only sign it on {location.host}.
      </Note>
      <Button onPress={room.open}>Open my room</Button>
      <Link onPress={room.cancel}>Use another wallet</Link>
    </>
  );
}

const time = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function Open({ state, room }: Screen<"open">) {
  const { before, closing } = state;
  return (
    <>
      {before !== "future" && (
        <Say>
          {before === "nothing" ? (
            "Nothing from before is saved here for this account."
          ) : before === "trouble" ? (
            "This browser couldn't read or save your data. If your disk is full, free up some space."
          ) : (
            <>
              You last opened it here on{" "}
              <TheirText>{time.format(before)}</TheirText>.
            </>
          )}
        </Say>
      )}
      <Note>
        It locks when you close this page, switch accounts, or don't use it for
        15 minutes.
      </Note>
      <Button quiet={closing} onPress={room.lock}>
        Lock
      </Button>
    </>
  );
}

function Twins() {
  return (
    <>
      <Say>
        One may be a copy. Turn one off in your browser's extension settings,
        then load this page again.
      </Say>
      <Note>
        Don't remove a wallet unless you have its recovery phrase. Never type
        that phrase into a web page.
      </Note>
      <Button onPress={reload}>Load again</Button>
    </>
  );
}

const [arrival] = performance.getEntriesByType("navigation");
const returned =
  arrival instanceof PerformanceNavigationTiming && arrival.type !== "navigate";

function message(state: RoomState) {
  if (state.step === "asking")
    return `${state.wallet} is asking if this page may see your address.`;
  if (state.step === "signing") return `${state.wallet} is asking you to sign.`;
  if (state.step === "opening") return "This can take a few seconds.";
  if (state.step === "open")
    return state.closing && "Still here? Your room locks within a minute.";
  const ended = state.step === "choose" ? state.last : state;
  if (ended === undefined) {
    if (!returned) return "";
    return state.step === "choose" && state.wallets.length === 0
      ? "Still no wallet here. Check that it's turned on."
      : "If your room was open in this tab, it's locked now.";
  }
  if (!("how" in ended)) return "";
  const { wallet, how } = ended;
  const verb = state.step === "choose" ? "connect" : "sign";
  return {
    declined: `You said no in ${wallet}, or closed it. Nothing moved.`,
    failed: `${wallet} didn't ${verb}. If you didn't say no, open it and check that it's ready, then try again. Still nothing? Load this page again.`,
    switched: `You switched accounts in ${wallet}. Choose it again.`,
    disconnected: `${wallet} disconnected.`,
    "not-yours":
      "That answer doesn't fit this account. Turn off your other wallets, then load this page again. Hardware wallets don't work here yet.",
    blocked:
      "This browser doesn't let Obscura save anything, so your room can't open. Allow site data for this page, then load it again.",
    busy: "Your room is open in another tab. Close that tab, then try again.",
  }[how];
}

function App({ room }: { room: Room }) {
  const state = useSyncExternalStore(room.subscribe, room.state);
  const [missing, setMissing] = useState(false);
  const [stays, setStays] = useState(0);

  function stay() {
    setStays(stays + 1);
    room.stay();
  }

  const canGoBack =
    state.step === "choose" && missing && state.wallets.length > 0;
  let title: string;
  let body: ReactElement;
  let waiting = false;
  switch (state.step) {
    case "choose":
      if (state.wallets.length === 0 || missing) {
        title = "You'll need a wallet first";
        body = <None />;
      } else {
        title = "Which wallet is yours?";
        body = (
          <Choose
            wallets={state.wallets}
            choose={room.choose}
            missing={() => setMissing(true)}
          />
        );
      }
      break;
    case "asking":
    case "signing":
      waiting = true;
      title = `Look for ${state.wallet}`;
      body = <Asking wallet={state.wallet} cancel={room.cancel} />;
      break;
    case "opening":
      waiting = true;
      title = "Opening your room";
      body = <Link onPress={room.cancel}>Cancel</Link>;
      break;
    case "connected":
    case "shut":
      title = `${state.wallet} is connected`;
      body = <Connected state={state} room={room} />;
      break;
    case "open":
      title = "Your room is open";
      body = <Open state={state} room={room} />;
      break;
    case "locked":
      title = "Your room is locked";
      body = <Button onPress={reload}>Load again</Button>;
      break;
    case "twins":
      title = `Two extensions call themselves ${state.wallet}`;
      body = <Twins />;
      break;
  }
  const open = state.step === "open";
  return (
    <House place={open ? "room" : "street"}>
      {canGoBack && <Back onPress={() => setMissing(false)} />}
      <Title key={open ? stays : title} size={open ? "title" : "headline"}>
        {title}
      </Title>
      <Status waiting={waiting}>{!canGoBack && message(state)}</Status>
      {open && state.closing && <Button onPress={stay}>Stay</Button>}
      {body}
    </House>
  );
}

mount((await isSafe()) ? <App room={watchRoom()} /> : <Unsafe />);
