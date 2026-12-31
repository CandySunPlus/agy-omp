# Three.js for the command knot

`three.module.js` contains the exports used by `../knot.js`, bundled from Three.js
0.188.0 under the [MIT license](three.LICENSE). The site serves the bundle
directly. To reproduce it with Bun 1.5.0, run these commands in a fresh scratch
directory outside the repository and copy both outputs here.

```sh
bun add --exact three@0.188.0
echo "export { CanvasTexture, RepeatWrapping, Scene, PerspectiveCamera, WebGLRenderer, TorusKnotGeometry, ShaderMaterial, Mesh } from './node_modules/three/build/three.module.js'" > entry.js
bun build ./entry.js --minify --banner '/*! Three.js r188 | MIT | See three.LICENSE */' --outfile ./bundle.js
sed -E 's/[[:blank:]]*$//; s/^([[:blank:]]*) +\t/\1\t/' bundle.js > three.module.js
cp node_modules/three/LICENSE three.LICENSE
```

## Local fonts

The Latin WOFF2 files in `../fonts` come from the matching filenames in
`@fontsource-variable/instrument-sans@6.0.1`, `@fontsource-variable/newsreader@6.0.3`
and `@fontsource-variable/jetbrains-mono@6.0.2`. Each family includes its OFL notice.

The Chinese variable fonts are subsets of Google Fonts
[Noto Sans SC 2.004](https://github.com/google/fonts/tree/main/ofl/notosanssc)
and [Noto Serif SC 2.003](https://github.com/google/fonts/tree/main/ofl/notoserifsc).
Keep the original OFL files. To refresh after changing Chinese copy, put the two
upstream variable TTFs in a temporary directory and run from `site/` with
FontTools and Brotli installed, substituting the TTF paths.

```sh
python3 - <<'PY'
from pathlib import Path
import re, subprocess
text = ''.join(Path(f).read_text() for f in ['index.html', 'site.js', 'knot.js'])
for family in ['Sans', 'Serif']:
    source = text if family == 'Sans' else ''.join(re.findall('<h[12].*?</h[12]>', text))
    chars = ''.join(sorted({c for c in source if ord(c) >= 0x3000}))
    subprocess.run(['pyftsubset', f'/tmp/Noto{family}SC[wght].ttf', '--text=' + chars,
                    '--flavor=woff2', f'--output-file=fonts/Noto{family}SC.woff2'], check=True)
PY
```
