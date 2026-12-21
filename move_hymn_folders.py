"""Preview or reorganize the Catholic Hymn repository on a local computer."""

import argparse
import json
from pathlib import Path
import re
import shutil

PAGE = re.compile(r'(?<!hymns/)hymns/(?=[0-9]{3}_[0-9]+\.webp\b)')
MIDI = re.compile(r"""(catholic-hymn/|['"])midi/""")
CATALOG = re.compile(r'\bconst hymns=(\{[^\r\n]+\});')


def plan(root):
    scores = root / 'hymns'
    moves = {}
    edits = {}
    referenced = set()
    for name in ('index.html', 'index2.html'):
        page = root / name
        if not page.is_file():
            continue
        with page.open(encoding='utf-8', newline='') as source:
            old = source.read()
        match = CATALOG.search(old)
        if not match:
            raise ValueError(f'{name}: hymn catalog was not found')
        catalog = json.loads(match[1])
        if set(catalog) != set(map(str, range(1, 529))):
            raise ValueError(f'{name}: hymn catalog must contain 001–528')
        new = MIDI.sub(r'\1hymns/midi/', PAGE.sub('hymns/hymns/', old))
        if new != old:
            edits[page] = old, new
        for hymn in catalog.values():
            for path in hymn['pages']:
                filename = Path(path).name
                if not re.fullmatch(r'[0-9]{3}_[0-9]+\.webp', filename):
                    raise ValueError(f'{name}: unexpected hymn image {path}')
                referenced.add(filename)
    if not referenced:
        raise ValueError('Run this in the Catholic Hymn repository or pass --root PATH')

    def queue(source, target):
        if target.exists():
            raise ValueError(f'Destination already exists: {target}')
        moves[source] = target

    missing = []
    for filename in sorted(referenced):
        old, new = scores / filename, scores / 'hymns' / filename
        if old.is_file():
            queue(old, new)
        elif not new.is_file():
            missing.append(filename)
    if missing:
        raise ValueError(f'Missing {len(missing)} score pages: ' + ', '.join(missing[:12]))
    for folder in ('midi', 'musicxml'):
        old, new = root / folder, scores / folder
        if not new.exists() and not old.is_dir():
            raise ValueError(f'Folder not found: {old}')
        if old.is_dir():
            if not new.exists():
                queue(old, new)
                continue
            for path in sorted(old.iterdir()):
                queue(path, new / path.name)
    return moves, edits, referenced


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--root', type=Path, default=Path.cwd())
    parser.add_argument('--apply', action='store_true', help='write the planned changes')
    args = parser.parse_args()
    root = args.root.resolve()
    try:
        moves, edits, referenced = plan(root)
        print(f'528 hymns, {len(referenced)} score pages')
        print(f'{len(moves)} paths to move, {len(edits)} HTML files to update')
        for page in edits:
            print(f'  {page.relative_to(root)}')
        if not args.apply:
            print('Preview only. Run with --apply to make the changes.')
            return
        completed = []
        written = []
        try:
            for old, new in moves.items():
                new.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(old, new)
                completed.append((old, new))
            for page, (old, new) in edits.items():
                written.append((page, old))
                with page.open('w', encoding='utf-8', newline='') as out:
                    out.write(new)
            if any(plan(root)[0:2]):
                raise ValueError('Changes did not pass final verification')
        except (OSError, ValueError):
            for page, old in reversed(written):
                with page.open('w', encoding='utf-8', newline='') as out:
                    out.write(old)
            for old, new in reversed(completed):
                shutil.move(new, old)
            raise
        for folder in ('midi', 'musicxml'):
            path = root / folder
            if path.is_dir() and not any(path.iterdir()):
                path.rmdir()
        print('Verified hymns/hymns, hymns/midi and hymns/musicxml.')
    except (OSError, ValueError) as error:
        parser.exit(1, f'{error}\n')


if __name__ == '__main__':
    main()
