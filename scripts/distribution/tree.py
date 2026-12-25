"""Generate notices and the exact list of regular files for the archive."""
import json
import os
from pathlib import Path
import re
import sys

root, cargo, bundled = map(Path, sys.argv[1:4])
os.chdir(root)
metadata = json.loads(Path("build-info.json").read_text())
cpu, machine = {"linux-x86_64": ("x64", 62), "linux-arm64": ("arm64", 183)}[metadata["target"]]
notices = Path("notices")
summary = [
    "Aeolus, GNU AGPL v3.0 only. See LICENSE.",
    "Source: https://github.com/troy-mitchell/Aeolus/tree/" + metadata["commit"],
    "Node.js (unofficial musl build), musl, libgcc and libstdc++: see notices/.",
    "Rust runtime: see notices/rust/. Input URLs and checksums: notices/inputs.tsv.",
]

def copy(files, dest):
    dest.mkdir(parents=True, exist_ok=True)
    for file in files:
        (dest / file.name).write_bytes(file.read_bytes())


if metadata["component"] == "aeolus":
    # Source with a license of its own. The emitted code has no comments.
    for name, label in (("markdown", "Terminal Markdown renderer"),
                        ("redact", "Credential masking rules of Hermes Agent, MIT")):
        file = notices / (name + ".LICENSE")
        if not file.is_file():
            raise SystemExit("Missing license: " + str(file))
        summary.append(label + ": " + str(file))
    for crate in sorted(json.loads(cargo.read_text())["packages"], key=lambda p: p["id"]):
        if not crate["source"]:
            continue
        name = crate["name"] + "-" + crate["version"]
        summary.append("crate " + name + " " + (crate["license"] or "see crate"))
        files = [file for file in Path(crate["manifest_path"]).parent.iterdir()
                 if file.is_file() and re.match(r"(licen[cs]e|copying|notice|copyright)", file.name, re.I)]
        if files:
            copy(files, notices / "crates" / name)
    # app/scripts/packages.mjs lists what is inside the browser client.
    for package in json.loads(bundled.read_text()):
        name = package["name"] + "-" + package["version"]
        summary.append("browser client %s@%s %s" % (package["name"], package["version"], package["license"]))
        copy(map(Path, package["files"]), notices / "browser" / name)

# Hoisted production dependencies have no store links. Never export pnpm
# state (which contains builder paths), platform alternatives or build tools.
def include(path):
    if "node_modules" not in path.parts:
        return True
    if any(p in {".bin", ".pnpm", ".modules.yaml", ".pnpm-workspace-state-v1.json",
                 "__tests__", "test", "tests", "examples"} for p in path.parts):
        return False
    if path.name.endswith((".map", ".ts", ".tsx", ".mts", ".cts")):
        return False
    if "/native/darwin/" in str(path) or "/native/win32/" in str(path):
        return False
    # The optional Pi clipboard helper includes both Linux architectures.
    if "/native/linux/prebuilds/" in str(path) and f"/prebuilds/linux-{cpu}/" not in str(path):
        return False
    # Koffi and the Copilot SDK also include glibc builds. The SDK ships
    # x64 search tools even in its ARM64 package.
    if re.search(r"/koffi-linux-[^/]+/linux_[^/]+/", str(path)):
        return False
    if re.search(r"/@microsoft/copilot-sdk-[^/]+/(ripgrep|tgrep)/bin/linux-", str(path)):
        return False
    if path.name == "package.json" and path.parent.name != "node_modules":
        pkg = json.loads(path.read_bytes())
        if pkg.get("name") and pkg.get("version"):
            summary.append("npm %s@%s %s" % (pkg["name"], pkg["version"], pkg.get("license", "see package")))
    return True

paths = []
for path in sorted(Path(".").rglob("*")):
    if not include(path):
        continue
    if path.is_symlink() or not (path.is_file() or path.is_dir()):
        raise SystemExit("Unexpected archive member: " + str(path))
    if path.is_file():
        # An optional dependency may ship prebuilds for several platforms.
        # Check ELF64, little endian and e_machine before creating either tar.
        with path.open("rb") as stream:
            header = stream.read(20)
        if header.startswith(b"\x7fELF") and (
            len(header) != 20 or header[4:6] != b"\x02\x01"
            or int.from_bytes(header[18:20], "little") != machine
        ):
            raise SystemExit("Wrong ELF architecture for " + metadata["target"] + ": " + str(path))
        paths.append(str(path))
Path("THIRD-PARTY-NOTICES").write_text("\n".join(summary) + "\n")
for name in sorted(set(paths + ["THIRD-PARTY-NOTICES"])):
    sys.stdout.buffer.write(os.fsencode(name) + b"\0")
