// Copies pdf.js's fonts, character maps and decoders into public/pdfjs, so
// PDFs render offline. Runs before `npm run dev` and `npm run build`.
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const from = join(root, "node_modules", "pdfjs-dist");
const to = join(root, "public", "pdfjs");
mkdirSync(to, { recursive: true });
for (const dir of ["cmaps", "standard_fonts", "wasm"]) {
  const src = join(from, dir);
  if (existsSync(src)) cpSync(src, join(to, dir), { recursive: true });
}
