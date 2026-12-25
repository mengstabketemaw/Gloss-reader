import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
LOG = sys.argv[1]
PORT = int(sys.argv[2])
CHUNKS = ["Here **a truth universally acknowledged** ", "is Austen's irony: ", "it sounds like a law of nature,\n\n", "but it really describes what neighbours *want* to believe."]
class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_POST(self):
        body = self.rfile.read(int(self.headers.get("content-length", 0)))
        with open(LOG, "a") as f:
            f.write(json.dumps({"path": self.path, "beta": self.headers.get("anthropic-beta"), "gkey": self.headers.get("x-goog-api-key"), "body": json.loads(body)}) + "\n")
        self.send_response(200)
        self.send_header("content-type", "text/event-stream")
        self.end_headers()
        if ":streamGenerateContent" in self.path:
            # Gemini's streaming answer: one JSON object per SSE data line.
            for c in ["Gemini says: ", "Austen is being **ironic** here."]:
                time.sleep(0.1)
                chunk = {"candidates": [{"content": {"role": "model", "parts": [{"text": c}]}}]}
                self.wfile.write(f"data: {json.dumps(chunk)}\r\n\r\n".encode()); self.wfile.flush()
            done = {"candidates": [{"content": {"role": "model", "parts": [{"text": ""}]}, "finishReason": "STOP"}], "modelVersion": "gemini-2.5-flash-lite"}
            self.wfile.write(f"data: {json.dumps(done)}\r\n\r\n".encode()); self.wfile.flush()
            return
        def ev(name, data):
            self.wfile.write(f"event: {name}\ndata: {json.dumps(data)}\n\n".encode()); self.wfile.flush()
        ev("message_start", {"type": "message_start", "message": {"id": "msg_test", "type": "message", "role": "assistant", "model": "claude-opus-5-6", "content": [], "stop_reason": None, "stop_sequence": None, "usage": {"input_tokens": 50, "output_tokens": 1}}})
        ev("content_block_start", {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": ""}})
        for c in CHUNKS:
            time.sleep(0.15)
            ev("content_block_delta", {"type": "content_block_delta", "index": 0, "delta": {"type": "text_delta", "text": c}})
        ev("content_block_stop", {"type": "content_block_stop", "index": 0})
        ev("message_delta", {"type": "message_delta", "delta": {"stop_reason": "end_turn", "stop_sequence": None}, "usage": {"output_tokens": 40}})
        ev("message_stop", {"type": "message_stop"})
ThreadingHTTPServer(("127.0.0.1", PORT), H).serve_forever()
