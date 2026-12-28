"""Build a clearly marked, local-only preview without touching release metadata or earlier Wheels."""

from __future__ import annotations

import argparse
import shutil
import subprocess
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
VERSION = "0.3.0.dev0"
DEST = ROOT / "dist/v03-local"


def build(offline=False):
    source = ROOT / "backend/citegrid"
    static = source / "static"
    if 'data-citegrid="local"' not in (static / "index.html").read_text(encoding="utf8"):
        raise ValueError("Build and sync the local frontend first")
    if (static / "demo").exists() or list((static / "assets").glob("demo*.js")):
        raise ValueError("Demo resources must not be included in the preview")
    with tempfile.TemporaryDirectory(prefix="citegrid-preview-") as tmp:
        stage = Path(tmp)
        for path in ("pyproject.toml", "README.md", "LICENSE"):
            shutil.copy2(ROOT / path, stage / path)
        package = stage / "backend/citegrid"
        shutil.copytree(source, package, ignore=shutil.ignore_patterns("__pycache__", "*.pyc", ".DS_Store"))
        for file, key in [(stage / "pyproject.toml", "version"), (package / "__init__.py", "__version__")]:
            content = file.read_text(encoding="utf8")
            old = f'{key} = "0.2.0"'
            if content.count(old) != 1:
                raise ValueError("The project version changed. Revisit the preview identifier.")
            file.write_text(content.replace(old, f'{key} = "{VERSION}"'), encoding="utf8")
        subprocess.run(["uv", "build", "--wheel", *(["--offline"] if offline else [])], cwd=stage, check=True)
        wheel = next((stage / "dist").glob(f"citegrid-{VERSION}-*.whl"))
        with zipfile.ZipFile(wheel) as archive:
            files = archive.namelist()
            if not any("static/assets/pdf.worker" in n and n.endswith(".mjs") for n in files):
                raise ValueError("Missing PDF worker")
            if any(
                "/demo/" in n or "assets/demo" in n or n.endswith((".pdf", ".onnx", ".pyc")) for n in files
            ):
                raise ValueError("Unexpected files in preview")
            if archive.testzip() is not None:
                raise ValueError("Wheel integrity check failed")
        DEST.mkdir(parents=True, exist_ok=True)
        dest = DEST / wheel.name
        shutil.copy2(wheel, dest)
        print(f"Preview: {dest} ({dest.stat().st_size} bytes)")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--offline", action="store_true")
    build(parser.parse_args().offline)
