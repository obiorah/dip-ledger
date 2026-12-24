import sys
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from fontTools import subset

src, out = sys.argv[1], sys.argv[2]
# Google Fonts' latin and latin-ext ranges, plus combining marks and Latin Extended Additional
# (Yoruba, Igbo and Hausa names), arrows, geometric shapes and the tick.
ranges = ("U+0000-00FF,U+0100-02FF,U+0300-036F,U+1D00-1DBF,U+1E00-1EFF,U+2000-206F,U+20A0-20C0,"
          "U+2113,U+2122,U+2190-21FF,U+2212,U+2215,U+25A0-25FF,U+2713,U+2C60-2C7F,U+A720-A7FF,U+FEFF,U+FFFD")
font = TTFont(src, lazy=False)
if 'gvar' in font:
    gvar = font['gvar']
    full = {}
    for g in font.getGlyphOrder():
        try:
            full[g] = gvar.variations[g]
        except KeyError:
            full[g] = []
    gvar.variations = full

opts = subset.Options()
opts.layout_features = ['*']
opts.name_IDs = ['*']
opts.notdef_outline = True
sub = subset.Subsetter(opts)
sub.populate(unicodes=subset.parse_unicodes(ranges))
sub.subset(font)

limits = {}
for a in sys.argv[3:]:
    k, v = a.split('=')
    limits[k] = tuple(float(x) for x in v.split(':')) if ':' in v else float(v)
if limits:
    font = instancer.instantiateVariableFont(font, limits)

font.flavor = 'woff2'
font.save(out)
cmap = TTFont(out).getBestCmap()
print(out, 'naira', 0x20A6 in cmap, 'tick', 0x2713 in cmap, 'up', 0x25B2 in cmap, 'down', 0x25BC in cmap,
      'dot', 0x25CF in cmap, 'o-dot-below', 0x1ECD in cmap)
