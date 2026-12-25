// foliate-js ships plain JavaScript; this is the small part of it we use.
declare module "foliate-js/view.js" {
  export {};
}

declare module "foliate-js/overlayer.js" {
  export const Overlayer: {
    highlight(rects: unknown, options?: { color?: string; padding?: number }): SVGElement;
  };
}

declare module "foliate-js/opds.js" {
  export const REL: { ACQ: string; COVER: string[]; THUMBNAIL: string[] };
  export function getFeed(doc: Document): unknown;
  export function getSearch(link: unknown): Promise<unknown>;
  export function getOpenSearch(doc: Document): unknown;
}
