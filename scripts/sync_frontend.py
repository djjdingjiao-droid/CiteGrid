"""Build the frontend and sync static assets into backend/citegrid/static/."""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
DIST_DIR = FRONTEND_DIR / "dist"
STATIC_DIR = ROOT / "backend" / "citegrid" / "static"


def _clear_static_dir(static_dir: Path) -> None:
    static_dir.mkdir(parents=True, exist_ok=True)
    for item in static_dir.iterdir():
        if item.name == ".gitkeep":
            continue
        if item.is_dir():
            shutil.rmtree(item)
        else:
            item.unlink()


def sync_dist_to_static(include_demo: bool = False) -> tuple[int, int]:
    """Copy frontend/dist into backend/citegrid/static/, returning (file_count, total_bytes)."""
    if not (DIST_DIR / "index.html").is_file():
        raise FileNotFoundError(
            f"未找到前端构建产物：{DIST_DIR / 'index.html'}。请先执行 npm run build。"
        )

    _clear_static_dir(STATIC_DIR)
    file_count = 0
    total_bytes = 0

    for src in DIST_DIR.rglob("*"):
        if not src.is_file():
            continue
        rel = src.relative_to(DIST_DIR)
        if not include_demo and rel.parts and rel.parts[0] == "demo":
            continue
        dst = STATIC_DIR / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
        file_count += 1
        total_bytes += src.stat().st_size

    gitkeep = STATIC_DIR / ".gitkeep"
    if not gitkeep.exists():
        gitkeep.touch()

    return file_count, total_bytes


def run_frontend_build() -> None:
    npm = shutil.which("npm") or shutil.which("npm.cmd")
    if npm is None:
        raise RuntimeError("未在 PATH 中找到 npm，请先安装 Node.js >= 20。")
    subprocess.run([npm, "run", "build"], cwd=FRONTEND_DIR, check=True)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Build Vite frontend and sync static files to backend/citegrid/static/."
    )
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="Skip running `npm run build` and sync existing frontend/dist/ directly.",
    )
    parser.add_argument(
        "--include-demo",
        action="store_true",
        help="Include frontend/dist/demo/ sample PDFs in the wheel static directory.",
    )
    args = parser.parse_args(argv)

    if not args.skip_build:
        run_frontend_build()

    count, total_bytes = sync_dist_to_static(include_demo=args.include_demo)
    size_kb = total_bytes / 1024
    print(f"Synced {count} files ({size_kb:.1f} KB) -> {STATIC_DIR.relative_to(ROOT)}")


if __name__ == "__main__":
    try:
        main()
    except Exception as exc:
        print(f"Error: {exc}", file=sys.stderr)
        raise SystemExit(1) from exc
