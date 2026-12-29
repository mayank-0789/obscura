import { openBox } from "../src/box.ts";
import { watchRoom } from "../src/room.ts";
import { isFrom } from "../src/signature.ts";

declare global {
  interface Window {
    parts: {
      openBox: typeof openBox;
      isFrom: typeof isFrom;
      watchRoom: typeof watchRoom;
    };
  }
}

window.parts = { openBox, isFrom, watchRoom };
