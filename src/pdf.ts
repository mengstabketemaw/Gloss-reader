// PDF support: turns a PDF into a "book" that foliate-js can show with its
// fixed-layout renderer. Each page is drawn to a canvas with pdf.js, and a
// text layer on top makes the text selectable, so Explain works on PDFs too.
//
// Adapted from foliate-js's pdf.js (MIT, John Factotum).

import * as pdfjsLib from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import viewerCSS from "pdfjs-dist/web/pdf_viewer.css?raw";

pdfjsLib.GlobalWorkerOptions.workerSrc = workerUrl;

// Only the text-layer rules are needed inside each page.
const textLayerCSS = (() => {
  const rules: string[] = [];
  const re = /([^{}]+)\{([^{}]*)\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(viewerCSS))) {
    if (m[1].includes(".textLayer")) rules.push(`${m[1].trim()}{${m[2]}}`);
  }
  return rules.join("\n");
})();

const ASSETS = `${location.origin}/pdfjs/`;

export const isPDF = async (file: Blob) => {
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  return String.fromCharCode(...head) === "%PDF-";
};

type PDFPage = Awaited<ReturnType<pdfjsLib.PDFDocumentProxy["getPage"]>>;

async function render(page: PDFPage, doc: Document, zoom: number) {
  const scale = zoom * devicePixelRatio;
  doc.documentElement.style.transform = `scale(${1 / devicePixelRatio})`;
  doc.documentElement.style.transformOrigin = "top left";
  doc.documentElement.style.setProperty("--scale-factor", String(scale));
  const viewport = page.getViewport({ scale });

  // The canvas has to be created in this document, where pdf.js loads fonts.
  const canvas = document.createElement("canvas");
  canvas.height = viewport.height;
  canvas.width = viewport.width;
  await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise;
  doc.querySelector("#canvas")!.replaceChildren(doc.adoptNode(canvas));

  const container = doc.querySelector(".textLayer") as HTMLElement;
  container.replaceChildren();
  const textLayer = new pdfjsLib.TextLayer({
    textContentSource: page.streamTextContent(),
    container,
    viewport,
  });
  await textLayer.render();

  // Helps selection end where the pointer is (as in pdf.js's own viewer).
  const end = doc.createElement("div");
  end.className = "endOfContent";
  container.append(end);
  container.onpointerdown = () => container.classList.add("selecting");
  container.onpointerup = () => container.classList.remove("selecting");
}

async function renderPage(page: PDFPage, asImage = false) {
  const viewport = page.getViewport({ scale: 1 });
  if (asImage) {
    const canvas = document.createElement("canvas");
    canvas.height = viewport.height;
    canvas.width = viewport.width;
    await page.render({ canvas, canvasContext: canvas.getContext("2d")!, viewport }).promise;
    return new Promise<Blob | null>((resolve) => canvas.toBlob(resolve));
  }
  const src = URL.createObjectURL(
    new Blob(
      [
        `<!DOCTYPE html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=${viewport.width}, height=${viewport.height}">
<style>
html, body { margin: 0; padding: 0; background: #fff; }
:root {
  --user-unit: 1;
  --total-scale-factor: calc(var(--scale-factor) * var(--user-unit));
  --scale-round-x: 1px;
  --scale-round-y: 1px;
}
${textLayerCSS}
.textLayer ::selection { background: rgba(242, 177, 52, 0.45); }
</style>
<div id="canvas"></div>
<div class="textLayer"></div>`,
      ],
      { type: "text/html" },
    ),
  );
  const onZoom = ({ doc, scale }: { doc: Document; scale: number }) => render(page, doc, scale);
  return { src, onZoom };
}

interface OutlineItem {
  title: string;
  dest: unknown;
  items: OutlineItem[];
}

const tocItem = (item: OutlineItem): { label: string; href: string; subitems: unknown } => ({
  label: item.title,
  href: JSON.stringify(item.dest),
  subitems: item.items.length ? item.items.map(tocItem) : null,
});

export async function makePDF(file: File) {
  const data = new Uint8Array(await file.arrayBuffer());
  const pdf = await pdfjsLib.getDocument({
    data,
    cMapUrl: `${ASSETS}cmaps/`,
    standardFontDataUrl: `${ASSETS}standard_fonts/`,
    wasmUrl: `${ASSETS}wasm/`,
  }).promise;

  const meta = (await pdf.getMetadata().catch(() => null)) as {
    info?: Record<string, string>;
    metadata?: { get(key: string): string | null } | null;
  } | null;
  const title = meta?.metadata?.get("dc:title") || meta?.info?.Title || file.name.replace(/\.pdf$/i, "");
  const author = meta?.metadata?.get("dc:creator") || meta?.info?.Author || "";

  const outline = (await pdf.getOutline().catch(() => null)) as OutlineItem[] | null;

  const pageIndexOf = async (href: string) => {
    const parsed = JSON.parse(href);
    const dest = typeof parsed === "string" ? await pdf.getDestination(parsed) : parsed;
    if (!Array.isArray(dest)) return 0;
    return typeof dest[0] === "number" ? dest[0] : await pdf.getPageIndex(dest[0]);
  };

  const cache = new Map<number, unknown>();
  return {
    // One page at a time reads best for PDFs on both phones and PCs.
    rendition: { layout: "pre-paginated", spread: "none" },
    dir: "ltr",
    metadata: { title, author },
    toc: outline?.map(tocItem) ?? [],
    sections: Array.from({ length: pdf.numPages }, (_, i) => ({
      id: i,
      size: 1000,
      linear: "yes",
      load: async () => {
        if (!cache.has(i)) cache.set(i, await renderPage(await pdf.getPage(i + 1)));
        return cache.get(i);
      },
    })),
    isExternal: (uri: string) => /^\w+:/i.test(uri),
    resolveHref: async (href: string) => ({ index: await pageIndexOf(href) }),
    splitTOCHref: async (href: string) => [await pageIndexOf(href), null],
    getTOCFragment: (doc: Document) => doc.documentElement,
    getCover: async () => renderPage(await pdf.getPage(1), true),
    destroy: () => pdf.destroy(),
  };
}
