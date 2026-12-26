// The book-source interface, for built-in sources and plugins alike. A source searches a catalog and says
// where to download a book; the app does the downloading and adding.
// To write a plugin, see https://github.com/mengstabketemaw/gloss-plugins.

export interface BookResult {
  /** Unique within the source. */
  id: string;
  title: string;
  author: string;
  /** Cover image address, if the source has one. */
  cover?: string;
  /** e.g. "EPUB" or "PDF", shown on the result. */
  format: string;
  /** Where the file is, and a file name for it (its extension matters). */
  download(): Promise<{ url: string; name: string }>;
}

export interface SearchPage {
  results: BookResult[];
  /** Pass back to `search` for the next page; absent on the last page. */
  next?: string;
}

export interface BookSource {
  id: string;
  name: string;
  description: string;
  /** Catalogs the user added can be removed again. */
  removable?: boolean;
  /** Lists something useful for an empty search. */
  browse?: boolean;
  /** If set, covers and downloads must come from these sites (enforced in Rust). */
  hosts?: string[];
  search(query: string, cursor?: string): Promise<SearchPage>;
}

/** Fetches a URL as text through the app (the sites don't allow web-view requests). */
export type FetchText = (url: string) => Promise<string>;
