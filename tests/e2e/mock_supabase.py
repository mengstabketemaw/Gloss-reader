"""A stand-in for the two Supabase functions in supabase/gloss_sync.sql."""
import json, re, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(sys.argv[1])
KEY = "anon-test"
rows = {}  # (owner, kind, id) -> {kind, id, data, updated_at}

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def reply(self, code, body):
        data = json.dumps(body).encode()
        self.send_response(code)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)
    def do_GET(self):
        if self.path == "/dump":
            return self.reply(200, list(rows.values()))
        self.reply(404, {})
    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers.get("content-length", 0))) or b"{}")
        if self.headers.get("apikey") != KEY or self.headers.get("authorization") != f"Bearer {KEY}":
            return self.reply(401, {"message": "Invalid API key"})
        owner = body.get("p_owner", "")
        if not re.fullmatch(r"[0-9a-f]{64}", owner):
            return self.reply(200, [] if self.path.endswith("pull") else None)
        if self.path == "/rest/v1/rpc/gloss_pull":
            return self.reply(200, [r for (o, _, _), r in rows.items() if o == owner])
        if self.path == "/rest/v1/rpc/gloss_push":
            for i in body.get("p_items", []):
                k = (owner, i["kind"], i["id"])
                if k not in rows or rows[k]["updated_at"] < int(i["updated_at"]):
                    rows[k] = {"kind": i["kind"], "id": i["id"], "data": i["data"], "updated_at": int(i["updated_at"])}
            return self.reply(200, None)
        self.reply(404, {"message": "not found"})

ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
