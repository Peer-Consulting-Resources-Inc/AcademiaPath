"""Test helper: turns a typed (synthetic) PDF into a "scanned" one: every page becomes a picture without a text layer.

    scan_pdf.py --turn 90 --blur 1.2 --noise 12 --dpi 150 < typed.pdf > scanned.pdf
"""

import argparse
import io
import os
import random
import sys

sys.path.insert(0, os.path.join(os.environ["PDF_READER_DIR"], "lib"))

import pypdfium2  # noqa: E402
from PIL import Image, ImageFilter  # noqa: E402

parser = argparse.ArgumentParser()
parser.add_argument("--turn", type=int, default=0, help="degrees the paper was turned when it was scanned")
parser.add_argument("--skew", type=float, default=0.4)
parser.add_argument("--blur", type=float, default=0.4)
parser.add_argument("--noise", type=int, default=6)
parser.add_argument("--dpi", type=int, default=150)
parser.add_argument("--only", type=int, default=0, help="scan this page and keep the others typed")
options = parser.parse_args()

random.seed(7)
pages = []
document = pypdfium2.PdfDocument(sys.stdin.buffer.read())
for number, page in enumerate(document, 1):
    if options.only and number != options.only:
        continue
    image = page.render(scale=options.dpi / 72, grayscale=True).to_pil().convert("L")
    if options.skew:
        image = image.rotate(options.skew, resample=Image.BICUBIC, fillcolor=255)
    if options.blur:
        image = image.filter(ImageFilter.GaussianBlur(options.blur))
    if options.noise:
        grain = Image.frombytes("L", (256, 256), bytes(random.randrange(256) for _ in range(65536)))
        layer = Image.new("L", image.size)
        for x in range(0, image.width, 256):
            for y in range(0, image.height, 256):
                layer.paste(grain, (x, y))
        image = Image.blend(image, layer, options.noise / 100)
    if options.turn:
        image = image.rotate(options.turn, expand=True)
    pages.append(image)
out = io.BytesIO()
pages[0].save(out, format="PDF", save_all=True, append_images=pages[1:], resolution=options.dpi, quality=80)
if options.only:
    mixed = pypdfium2.PdfDocument.new()
    mixed.import_pages(document)
    del mixed[options.only - 1]
    mixed.import_pages(pypdfium2.PdfDocument(out.getvalue()), index=options.only - 1)
    out = io.BytesIO()
    mixed.save(out)
sys.stdout.buffer.write(out.getvalue())
