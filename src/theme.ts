// Styles injected into the book's pages.

export type Theme = "light" | "sepia" | "dark";

const COLORS: Record<Theme, { bg: string; fg: string; link: string; selection: string }> = {
  light: { bg: "#faf7f2", fg: "#22262a", link: "#2f6690", selection: "rgba(242, 177, 52, 0.45)" },
  sepia: { bg: "#f4ecd8", fg: "#3b3024", link: "#7a4b1f", selection: "rgba(196, 135, 40, 0.4)" },
  dark: { bg: "#1d1f22", fg: "#e6e2da", link: "#8fb3c7", selection: "rgba(143, 179, 199, 0.45)" },
};

export function readerCSS(theme: Theme, fontScale: number): string {
  const c = COLORS[theme];
  return `
    @namespace epub "http://www.idpf.org/2007/ops";
    html {
      color-scheme: ${theme === "dark" ? "dark" : "light"};
      background: ${c.bg} !important;
      color: ${c.fg} !important;
      font-size: ${Math.round(fontScale * 100)}% !important;
    }
    body {
      background: transparent !important;
      color: inherit !important;
    }
    ${theme === "dark" ? "body * { color: inherit !important; background-color: transparent !important; }" : ""}
    a:link, a:visited { color: ${c.link} !important; }
    ::selection { background: ${c.selection}; }
    p, li, blockquote, dd {
      line-height: 1.55;
      widows: 2;
      orphans: 2;
    }
    /* Whole words only: a word that doesn't fit moves to the next line
       instead of being split with a hyphen, even where the book asks for
       hyphenation or has soft hyphens in its words. */
    html, body, body * {
      hyphens: none !important;
      -webkit-hyphens: none !important;
    }
    pre { white-space: pre-wrap !important; }
    img, svg { max-width: 100%; height: auto; }
    aside[epub|type~="endnote"],
    aside[epub|type~="footnote"],
    aside[epub|type~="note"],
    aside[epub|type~="rearnote"] { display: none; }
  `;
}
