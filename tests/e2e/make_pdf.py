"""Writes a small two-page PDF with real text, for the end-to-end test."""
import sys

pages = [
    ["The Origin of Species", "", "When on board H.M.S. Beagle, as naturalist,", "I was much struck with certain facts in the distribution", "of the inhabitants of South America."],
    ["Chapter II", "", "Variation under nature is the raw material", "on which natural selection works."],
]
objs = []
def add(body):
    objs.append(body)
    return len(objs)

font = add(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
pages_id_placeholder = len(objs) + 1
add(b"")  # pages object, filled in below
page_ids = []
for lines in pages:
    y = 740
    ops = []
    for i, line in enumerate(lines):
        size = 20 if i == 0 else 13
        text = line.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")
        ops.append(f"BT /F1 {size} Tf 72 {y} Td ({text}) Tj ET")
        y -= 30 if i == 0 else 20
    stream = "\n".join(ops).encode()
    content = add(b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"\nendstream")
    page_ids.append(add(f"<< /Type /Page /Parent {pages_id_placeholder} 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 {font} 0 R >> >> /Contents {content} 0 R >>".encode()))
objs[pages_id_placeholder - 1] = f"<< /Type /Pages /Kids [{' '.join(f'{p} 0 R' for p in page_ids)}] /Count {len(page_ids)} >>".encode()
info = add(b"<< /Title (The Origin of Species) /Author (Charles Darwin) >>")
catalog = add(f"<< /Type /Catalog /Pages {pages_id_placeholder} 0 R >>".encode())

out = bytearray(b"%PDF-1.4\n")
offsets = []
for i, body in enumerate(objs, 1):
    offsets.append(len(out))
    out += f"{i} 0 obj\n".encode() + body + b"\nendobj\n"
xref = len(out)
out += f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode()
for off in offsets:
    out += f"{off:010d} 00000 n \n".encode()
out += f"trailer\n<< /Size {len(objs) + 1} /Root {catalog} 0 R /Info {info} 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode()
open(sys.argv[1], "wb").write(out)
