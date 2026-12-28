import type { JSX as ReactJSX } from "react";
export { Fragment, jsx, jsxs } from "react/jsx-runtime";

export declare namespace JSX {
  type Element = ReactJSX.Element;
  type ElementType = Exclude<ReactJSX.ElementType, string>;
  type ElementChildrenAttribute = ReactJSX.ElementChildrenAttribute;
  type IntrinsicAttributes = ReactJSX.IntrinsicAttributes & {
    [
      key in
        | "class"
        | "className"
        | "style"
        | "dangerouslySetInnerHTML"
        | "contentEditable"
    ]?: never;
  };
}
