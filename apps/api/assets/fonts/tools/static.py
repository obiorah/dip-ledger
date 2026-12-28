# NFR-25: static TrueType faces for PDFs, made from the web's brand files (apps/web/app/fonts).
# PDFKit's font subsetter cannot read WOFF2's transformed glyph tables, and it draws a variable font at its
# default weight only, so each weight a PDF uses is its own static .ttf.
# Usage: python static.py <in.woff2> <out.ttf> [wght=<value>]
import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

src, out = sys.argv[1], sys.argv[2]
font = TTFont(src)
limits = {k: float(v) for k, v in (a.split('=') for a in sys.argv[3:])}
if 'fvar' in font:
    axes = {axis.axisTag: axis.defaultValue for axis in font['fvar'].axes}
    axes.update(limits)
    font = instancer.instantiateVariableFont(font, axes)
font.flavor = None
font.save(out)
cmap = TTFont(out).getBestCmap()
print(out, 'naira', 0x20A6 in cmap)
