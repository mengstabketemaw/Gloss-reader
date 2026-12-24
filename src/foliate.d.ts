// foliate-js ships plain JavaScript; this is the small part of it we use.
declare module "foliate-js/view.js" {
  export {};
}

declare module "foliate-js/overlayer.js" {
  export const Overlayer: {
    highlight(rects: unknown, options?: { color?: string; padding?: number }): SVGElement;
  };
}
