"""Build the folder download manifest from the local Catholic Hymn checkout."""
from argparse import ArgumentParser
from pathlib import Path
import json
import re
from urllib.parse import unquote
from hashlib import sha256

parser = ArgumentParser()
parser.add_argument("source", type=Path, help="Local collection with index.html and score folders")
parser.add_argument("--include-accompanist", action="store_true",
                    help="Include accompanist files only on an access-controlled deployment")
parser.add_argument("--install-button", action="store_true", help="Add the online folder controls to index.html")
args = parser.parse_args()
root = args.source.resolve()
source = (root / "index.html").read_text(encoding="utf-8-sig")
match = re.search(r"\bconst\s+hymns\s*=\s*", source)
if not match:
    parser.error("index.html must contain the existing hymn catalog")
catalog, _ = json.JSONDecoder().raw_decode(source, match.end())
assets = {}
def add(path, destination):
    path = path.resolve()
    if not path.is_relative_to(root) or not path.is_file():
        raise ValueError(f"Missing local file or file outside source: {path}")
    if destination in assets and assets[destination] != path:
        raise ValueError(f"Duplicate output path: {destination}")
    assets[destination] = path
    return destination

hymns = {}
for number, item in catalog.items():
    paths = []
    for filename in item["pages"]:
        path = root / unquote(filename)
        paths.append(add(path, f"hymns/{path.name}"))
    hymns[number] = {"title": item["title"], "pages": paths}

def files(folder, extensions):
    return sorted(p for p in folder.rglob("*") if p.is_file() and p.suffix.lower() in extensions)

images = {".webp", ".png", ".jpg", ".jpeg"}
psalms = {}
for path in files(root / "responsorial-psalm", images):
    relative = path.relative_to(root / "responsorial-psalm")
    if relative.parts[0] in {"common", "year-a", "year-b", "year-c", "a", "b", "c"}:
        key = relative.as_posix()
        psalms[key] = {"title": path.stem, "pages": [add(path, f"responsorial-psalm/{key}")]}

mass_numbers = {325, 326, 327, 328, 366, 370, 373, 379, 387, 389}
mass = {}
for n in sorted(mass_numbers):
    if str(n) in hymns:
        entry = hymns[str(n)]
        mass[str(n)] = {"title":entry["title"], "pages":[add(assets[p], "mass/"+Path(p).name) for p in entry["pages"]]}
accompanist = {}
if args.include_accompanist:
    for path in files(root / "accompanist-mass", images):
        relative = path.relative_to(root / "accompanist-mass").as_posix()
        number = re.match(r"^(\d+)", path.name)
        if not number:
            continue
        key = number.group(1)
        entry = accompanist.setdefault(key, {"title":hymns.get(key,{}).get("title",path.stem),"pages":[]})
        entry["pages"].append(add(path,"accompanist-mass/"+relative))

midi = {}
for folder, prefix in [(root/"hymns"/"midi","hymns"),(root/"responsorial-psalm","responsorial-psalm")]:
    for path in files(folder,{".mid",".midi"}):
        relative = path.relative_to(folder).as_posix()
        destination = add(path,f"midi/{prefix}/{relative}")
        if prefix == "hymns" and path.stem.isdigit():
            midi[str(int(path.stem))] = destination

audio_manifest = root / "responsorial-psalm" / "audio-manifest.json"
if audio_manifest.is_file():
    mappings = json.loads(audio_manifest.read_text(encoding="utf-8-sig"))
    for name, entry in psalms.items():
        mapping = mappings.get(f"responsorial-psalm/{name}")
        if not mapping:
            continue
        midi_path = (root / mapping["file"]).with_name("refrain.mid")
        if midi_path.is_file() and midi_path.resolve().is_relative_to(root / "responsorial-psalm"):
            relative = midi_path.relative_to(root / "responsorial-psalm").as_posix()
            entry["midi"] = add(midi_path, f"midi/responsorial-psalm/{relative}")

schedules = {}
for path in files(root / "schedules", {".json"}):
    if not re.fullmatch(r"\d{4}-\d{2}", path.stem):
        continue
    data = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("days"), list):
        parser.error(f"Invalid schedule format: {path.name}")
    add(path,f"schedules/{path.name}")
    schedules[path.stem] = data["days"]

data = {"hymns":hymns,"responsorial-psalm":psalms,"mass":mass,
        "accompanist-mass":accompanist,"midi":midi,"schedules":schedules}
offline = root / "offline"
offline.mkdir(exist_ok=True)
template = Path(__file__).with_name("offline") / "Offline-Hymns.template.html"
safe_json = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
html = offline / "Offline-Hymns.html"
html.write_text(template.read_text(encoding="utf-8").replace("__OFFLINE_CATALOG__", safe_json), encoding="utf-8")
add(html, "Offline-Hymns.html")
manifest = {}
for destination, path in sorted(assets.items()):
    content = path.read_bytes()
    manifest[destination] = {"source": path.relative_to(root).as_posix(),
                             "sha256": sha256(content).hexdigest(), "size": len(content)}
(offline / "offline-folder-manifest.json").write_text(
    json.dumps({"schema": 1, "files": manifest}, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(f"{len(hymns)} hymns, {len(psalms)} psalms, {len(manifest)} files")

if args.install_button:
    script_tag = '<script src="offline/offline-folder.js"></script>'
    script = offline / "offline-folder.js"
    script_source = template.with_name("offline-folder.js")
    if script.resolve() != script_source.resolve():
        script.write_bytes(script_source.read_bytes())
    if script_tag not in source:
        if not re.search(r"</body\s*>", source, re.I):
            parser.error("index.html does not have a closing body tag")
        updated = re.sub(r"</body\s*>", script_tag + "\n</body>", source, count=1, flags=re.I)
        (root / "index.html").write_text(updated, encoding="utf-8")
