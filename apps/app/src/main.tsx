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
  Title,
} from "@obscura/look";
import { isSafe, type WalletState, watchWallets } from "@obscura/safe-page";
import { type ReactNode, useState, useSyncExternalStore } from "react";

function reload() {
  location.reload();
}

addEventListener("pageshow", (event) => {
  if (event.persisted) reload();
});

function Unsafe() {
  return (
    <>
      <Title size="headline">This page isn't safe here</Title>
      <Status />
      <Say>Use the newest Chrome, Brave or Edge, on a computer.</Say>
      <Note>
        Already there? An extension may be changing this page. Turn it off, then
        load again.
      </Note>
      <Button onPress={reload}>Load again</Button>
    </>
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

function Connected({
  address,
  cancel,
}: {
  address: string;
  cancel: () => void;
}) {
  return (
    <>
      <Address>{address}</Address>
      <Say>Check that it's the account you want to use here.</Say>
      <Link onPress={cancel}>Use another wallet</Link>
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

function message(state: WalletState) {
  if (state.step === "asking")
    return `${state.wallet} is asking if this page may see your address.`;
  if (state.step !== "choose" || state.last === undefined) return "";
  const { wallet, how } = state.last;
  return {
    declined: `You said no in ${wallet}, or closed it. Nothing moved.`,
    failed: `${wallet} didn't connect. If you didn't say no, open it and check that it's ready, then try again.`,
    switched: `You switched accounts in ${wallet}. Choose it again.`,
    disconnected: `${wallet} disconnected.`,
  }[how];
}

function Wallets({ store }: { store: ReturnType<typeof watchWallets> }) {
  const state = useSyncExternalStore(store.subscribe, store.state);
  const [missing, setMissing] = useState(false);

  const canGoBack =
    state.step === "choose" && missing && state.wallets.length > 0;
  let title: string;
  let body: ReactNode;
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
            choose={store.choose}
            missing={() => setMissing(true)}
          />
        );
      }
      break;
    case "asking":
      title = `Look for ${state.wallet}`;
      body = <Asking wallet={state.wallet} cancel={store.cancel} />;
      break;
    case "connected":
      title = `${state.wallet} is connected`;
      body = <Connected address={state.address} cancel={store.cancel} />;
      break;
    case "twins":
      title = `Two extensions call themselves ${state.wallet}`;
      body = <Twins />;
      break;
  }
  return (
    <>
      {canGoBack && <Back onPress={() => setMissing(false)} />}
      <Title key={title} size="headline">
        {title}
      </Title>
      <Status waiting={state.step === "asking"}>
        {!canGoBack && message(state)}
      </Status>
      {body}
    </>
  );
}

const store = (await isSafe()) ? watchWallets() : undefined;
if (store !== undefined) addEventListener("pagehide", store.cancel);
mount(
  <House place="street">
    {store === undefined ? <Unsafe /> : <Wallets store={store} />}
  </House>,
);
