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
import { useEffect, useState } from "react";

type Where = "Street" | "Room" | "Door" | "Paying";
const places = {
  Street: "street",
  Room: "room",
  Door: "door",
  Paying: "room",
} as const;
const lists = {
  none: [],
  few: ["Maya", "Dev"],
  many: ["Maya", "Dev", "Nila", "Omar", "Corner Café", "Ann", "Bo", "Cy"],
  crowd: Array.from({ length: 13 }, (_, i) => `Friend ${i.toString()}`),
  long: [
    "Maya",
    "Dev",
    "Someone whose name goes on for a very long time",
    "Bo",
  ],
};

/** Loads its list by itself, as a screen might. */
function Loading({ pay }: { pay: (person: number) => void }) {
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setLoaded(true), 300);
    return () => clearTimeout(timer);
  }, []);
  if (!loaded) return null;
  return (
    <People
      title="Pay someone"
      people={[{ id: "Maya", name: "Maya", onPress: () => pay(0) }]}
      onNew={() => pay(-1)}
    />
  );
}

function Moving() {
  const [where, setWhere] = useState<Where>("Street");
  const [list, setList] = useState<
    keyof typeof lists | "missing" | "late" | "loading"
  >("many");
  const [landed, setLanded] = useState(false);
  useEffect(() => {
    if (list !== "late" || where !== "Room") return undefined;
    const timer = setTimeout(() => setList("many"), 300);
    return () => clearTimeout(timer);
  }, [list, where]);
  const [index, setIndex] = useState(0);
  const pay = (person: number) => {
    setIndex(person);
    setWhere("Paying");
  };
  return (
    <House
      place={places[where]}
      paying={where === "Paying" ? index : undefined}
      people={
        where === "Room" &&
        list !== "missing" &&
        list !== "late" &&
        (list === "loading" ? (
          <Loading pay={pay} />
        ) : (
          <People
            title="Pay someone"
            people={lists[list].map((name, person) => ({
              id: name,
              name,
              onPress: () => pay(person),
            }))}
            onNew={() => pay(-1)}
          />
        ))
      }
    >
      <Title>{where === "Paying" ? `Paying ${index.toString()}` : where}</Title>
      <Balance amount={usdcUnits(landed ? 2_000_000n : 1_000_000n)} />
      <Status>{landed && "Omar sent you $1.00"}</Status>
      <Actions>
        <Link onPress={() => setWhere("Street")}>To street</Link>
        <Link onPress={() => setWhere("Room")}>To room</Link>
        <Link onPress={() => setWhere("Door")}>To door</Link>
      </Actions>
      <Actions>
        <Link onPress={() => pay(1)}>Pay Dev</Link>
        <Link onPress={() => pay(-1)}>Pay new</Link>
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
        <Link onPress={() => setList("crowd")}>Crowd</Link>
        <Link onPress={() => setList("late")}>Late</Link>
        <Link onPress={() => setList("loading")}>Loading</Link>
      </Actions>
      <Say>{list}</Say>
    </House>
  );
}

mount(<Moving />);
