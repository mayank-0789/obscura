import {
  Actions,
  Balance,
  House,
  Link,
  mount,
  People,
  Say,
  Status,
  Title,
} from "@obscura/look";
import { usdcUnits } from "@obscura/money";
import { useState } from "react";

type Where = "Street" | "Room" | "Door" | "Paying" | "Paying new";
const places = {
  Street: "street",
  Room: "room",
  Door: "door",
  Paying: "room",
  "Paying new": "room",
} as const;
const lists = {
  none: [],
  few: ["Maya", "Dev"],
  many: ["Maya", "Dev", "Nila", "Omar", "Corner Café", "Ann", "Bo", "Cy"],
  long: [
    "Maya",
    "Dev",
    "Someone whose name goes on for a very long time",
    "Bo",
  ],
};

function Moving() {
  const [where, setWhere] = useState<Where>("Street");
  const [list, setList] = useState<keyof typeof lists | "missing">("many");
  const [landed, setLanded] = useState(false);
  const paying =
    where === "Paying" ? 1 : where === "Paying new" ? -1 : undefined;
  return (
    <House
      place={places[where]}
      paying={paying}
      people={
        where === "Room" &&
        list !== "missing" && (
          <People
            title="Pay someone"
            people={lists[list].map((name) => ({
              id: name,
              name,
              onPress: () => setWhere("Paying"),
            }))}
            onNew={() => setWhere("Paying new")}
          />
        )
      }
    >
      <Title>{where}</Title>
      <Balance amount={usdcUnits(landed ? 2_000_000n : 1_000_000n)} />
      <Status>{landed && "Omar sent you $1.00"}</Status>
      <Actions>
        <Link onPress={() => setWhere("Street")}>To street</Link>
        <Link onPress={() => setWhere("Room")}>To room</Link>
        <Link onPress={() => setWhere("Door")}>To door</Link>
      </Actions>
      <Actions>
        <Link onPress={() => setWhere("Paying")}>Pay Dev</Link>
        <Link onPress={() => setWhere("Paying new")}>Pay new</Link>
        <Link onPress={() => setLanded(!landed)}>Land</Link>
      </Actions>
      <Actions>
        <Link onPress={() => setList("missing")}>No list</Link>
        <Link onPress={() => setList("none")}>Nobody</Link>
        <Link onPress={() => setList("few")}>Few</Link>
      </Actions>
      <Actions>
        <Link onPress={() => setList("many")}>Many</Link>
        <Link onPress={() => setList("long")}>Long</Link>
      </Actions>
      <Say>{list}</Say>
    </House>
  );
}

mount(<Moving />);
