import { Button, House, mount, Note, Say, Status, Title } from "@obscura/look";
import { isSafe } from "@obscura/safe-page";

addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});

const safe = await isSafe();
mount(
  <House place="street">
    {safe ? (
      <Title size="headline">Which wallet is yours?</Title>
    ) : (
      <>
        <Title size="headline">This page isn't safe here</Title>
        <Status />
        <Say>Use the newest Chrome, Brave or Edge, on a computer.</Say>
        <Note>
          Already there? An extension may be changing this page. Turn it off,
          then load again.
        </Note>
        <Button onPress={() => location.reload()}>Load again</Button>
      </>
    )}
  </House>,
);
