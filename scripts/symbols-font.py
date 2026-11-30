#!/usr/bin/env python3
"""Builds web/src/fonts/jetbrains-mono-symbols.woff2 from the full JetBrains Mono.

The fontsource subsets lack box drawing and block elements, so the browser drew
them with a fallback font that does not fill the terminal cell. xterm also rounds
the cell up to whole pixels, so even the right glyphs leave a hairline gap. The
block elements here reach a little past the cell so neighbours overlap.

Usage: pip install fonttools brotli
       scripts/symbols-font.py path/to/JetBrainsMono[wght].ttf
"""

import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont

RANGES = [
    (0x2190, 0x21FF),  # arrows
    (0x2500, 0x25FF),  # box drawing, block elements, geometric shapes
    (0x2700, 0x27BF),  # dingbats
    (0x2800, 0x28FF),  # braille, used by spinners
    (0xE0A0, 0xE0D7),  # powerline
]
BLOCKS = [cp for cp in range(0x2580, 0x25A0) if cp not in (0x2591, 0x2592, 0x2593)]
OVERDRAW_Y = 100
OVERDRAW_X = 20

src = Path(sys.argv[1])
out = Path(__file__).resolve().parent.parent / "web/src/fonts/jetbrains-mono-symbols.woff2"

font = TTFont(src)
cps = [cp for a, b in RANGES for cp in range(a, b + 1)]
opts = Options()
opts.flavor = "woff2"
opts.layout_features = []
sub = Subsetter(opts)
sub.populate(unicodes=cps)
sub.subset(font)

top, bottom = font["hhea"].ascent, font["hhea"].descent
width = font["hmtx"]["space"][0] if "space" in font["hmtx"].metrics else 600
glyf, cmap = font["glyf"], font.getBestCmap()
for cp in BLOCKS:
    if cp not in cmap:
        continue
    g = glyf[cmap[cp]]
    if g.numberOfContours <= 0:
        continue
    coords = g.coordinates
    for i, (x, y) in enumerate(coords):
        x = x - OVERDRAW_X if x == 0 else x + OVERDRAW_X if x == width else x
        y = y + OVERDRAW_Y if y == top else y - OVERDRAW_Y if y == bottom else y
        coords[i] = (x, y)
    g.recalcBounds(glyf)
    advance, _ = font["hmtx"][cmap[cp]]
    font["hmtx"][cmap[cp]] = (advance, g.xMin)

font.flavor = "woff2"
out.parent.mkdir(parents=True, exist_ok=True)
font.save(out)
print(out, out.stat().st_size, "bytes")
