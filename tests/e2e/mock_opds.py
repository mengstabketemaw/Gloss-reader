# A tiny OPDS catalog for the e2e test: a root feed, an OpenSearch
# description, a search that always finds one book, the book and its cover.
import base64, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs

EPUB = sys.argv[1]
PORT = int(sys.argv[2])
BASE = f"http://127.0.0.1:{PORT}"
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
ROOT = f"""<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>test-catalog</id><title>Test catalog</title><updated>2026-01-01T00:00:00Z</updated>
  <link rel="search" type="application/opensearchdescription+xml" href="/opensearch.xml"/>
</feed>"""
OPENSEARCH = """<?xml version="1.0" encoding="UTF-8"?>
<OpenSearchDescription xmlns="http://a9.com/-/spec/opensearch/1.1/">
  <ShortName>Test</ShortName>
  <Url type="application/atom+xml;profile=opds-catalog;kind=acquisition" template="/search?q={searchTerms}"/>
</OpenSearchDescription>"""
RESULTS = """<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <id>results</id><title>Results</title><updated>2026-01-01T00:00:00Z</updated>
  <entry>
    <id>book-1</id><title>Pride and Prejudice</title><updated>2026-01-01T00:00:00Z</updated>
    <author><name>Jane Austen</name></author>
    <link rel="http://opds-spec.org/image" type="image/png" href="/cover.png"/>
    <link rel="http://opds-spec.org/acquisition/open-access" type="application/epub+zip" href="/book.epub"/>
  </entry>
</feed>"""

PLUGIN = """export default {
  name: "Test plugin", version: "1.0.0", description: "For the e2e test.", hosts: ["127.0.0.1"],
  async search(query) {
    const url = "%s/books.html";
    return { results: gloss.select(await gloss.fetchText(url), "li", { title: "b", author: "i", link: "a@href" })
      .map((b) => ({ ...b, format: "EPUB", link: gloss.resolve(b.link, url) })) };
  },
  async download(book) { return { url: book.link, name: "book.epub" }; },
};""" % BASE

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def send(self, body, kind):
        data = body.encode() if isinstance(body, str) else body
        self.send_response(200)
        self.send_header("content-type", kind)
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        url = urlparse(self.path)
        if url.path == "/opds":
            self.send(ROOT, "application/atom+xml;profile=opds-catalog")
        elif url.path == "/opensearch.xml":
            self.send(OPENSEARCH, "application/opensearchdescription+xml")
        elif url.path == "/search":
            q = parse_qs(url.query).get("q", [""])[0]
            self.send(RESULTS if "pride" in q.lower() else RESULTS.replace("<entry>", "<!--").replace("</entry>", "-->"), "application/atom+xml")
        elif url.path == "/plugins/plugins.json":
            self.send('{"name": "Test plugins", "plugins": ["test.js"]}', "application/json")
        elif url.path == "/plugins/test.js":
            self.send(PLUGIN, "text/javascript")
        elif url.path == "/books.html":
            self.send('<ul><li><b>Plugin Pride</b> <i>Jane Austen</i> <a href="book.epub">get</a></li></ul>', "text/html")
        elif url.path == "/book.epub":
            with open(EPUB, "rb") as f:
                self.send(f.read(), "application/epub+zip")
        elif url.path == "/cover.png":
            self.send(PNG, "image/png")
        else:
            self.send_response(404); self.end_headers()

ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
