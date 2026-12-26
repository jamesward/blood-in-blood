"""Packs the standard library's sources: pack.py STD_FOLDER OUT, from the compiler's folder."""
import glob, struct, sys
files = []
for f in sorted(glob.glob(sys.argv[1] + '/**/*.blood', recursive=True)):
    if f.endswith(('_tests.blood', '/tests.blood', 'package.blood')) or f.startswith(('std/abi/', 'std/cli/', 'std/ws/')): continue
    files.append((f.encode(), open(f, 'rb').read()))
open(sys.argv[2], 'wb').write(b''.join(struct.pack('<I', len(x)) + x for file in files for x in file))
