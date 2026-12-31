import { openBox } from "../src/box.ts";
import { isFrom } from "../src/signature.ts";

declare global {
  interface Window {
    parts: { openBox: typeof openBox; isFrom: typeof isFrom };
  }
}

window.parts = { openBox, isFrom };
