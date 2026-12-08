"""Package the standalone Chrome extension and its license."""
import argparse
import hashlib
import json
from pathlib import Path
import zipfile


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path, help="Artifact directory outside the source checkout")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    output = args.output.resolve()
    if output.is_relative_to(root):
        raise SystemExit("Keep release archives outside the source checkout.")
    source = root / "extension"
    manifest = json.loads((source / "manifest.json").read_text(encoding="utf-8"))
    if manifest["manifest_version"] != 3:
        raise SystemExit("Expected a Manifest V3 extension.")
    expected = {"manifest.json", "background.js", "bootstrap.js", "adapter.js", "main.js", "bridge.js", "styles.css", "popup.html", "popup.css", "popup.js", "options.html", "options.css", "options.js", "icon16.png", "icon32.png", "icon48.png", "icon128.png"}
    files = {file.name: file for file in source.iterdir() if file.is_file()}
    if files.keys() != expected:
        raise SystemExit("Review the extension packaging allowlist before adding/removing runtime files.")
    license_file = root / "LICENSE"
    if not license_file.is_file():
        raise SystemExit("Expected LICENSE at the repository root.")
    files["LICENSE"] = license_file
    output.mkdir(parents=True, exist_ok=True)
    archive = output / f"vertical-view-{manifest['version']}.zip"
    # Exclusive creation preserves existing artifacts and makes accidental overwrites visible.
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED) as package:
        for name, file in sorted(files.items()):
            package.write(file, name)
    with zipfile.ZipFile(archive) as package:
        assert set(package.namelist()) == set(files)
        assert package.testzip() is None
        assert json.loads(package.read("manifest.json")) == manifest
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    (output / f"{archive.name}.sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
    print(json.dumps({"archive": str(archive), "bytes": archive.stat().st_size, "files": len(files), "sha256": digest}, indent=2))


if __name__ == "__main__":
    main()
