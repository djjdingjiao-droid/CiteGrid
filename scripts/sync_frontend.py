"""Build the frontend and sync static assets into backend/citegrid/static/."""

from __future__ import annotations

import argparse
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT / "frontend"
DIST_DIR = FRONTEND_DIR / "dist"
STATIC_DIR = ROOT / "backend" / "citegrid" / "static"


def sync_dist_to_static(include_demo: bool = False) -> tuple[int, int]:
    """Stage a local build first. Leave the current frontend intact if a copy fails."""
    index = DIST_DIR / "index.html"
    if not index.is_file():
        raise FileNotFoundError(f"未找到前端构建产物 {index}，请先执行 npm run build。")
    if 'data-citegrid="local"' not in index.read_text(encoding="utf-8"):
        raise ValueError("需要本地版前端。请关闭 VITE_DEMO_MODE 并重新构建。")
    if not any((DIST_DIR / "assets").glob("pdf.worker*.mjs")):
        raise ValueError("缺少 PDF 渲染组件，请重新构建前端。")
    if any((DIST_DIR / "assets").glob("demo*.js")):
        raise ValueError("构建中含演示数据脚本，请清理构建目录并重新构建本地版。")

    file_count = 0
    total_bytes = 0
    with tempfile.TemporaryDirectory(dir=STATIC_DIR.parent, prefix=".citegrid-build-") as stage:
        staged = Path(stage) / "next"
        old = Path(stage) / "previous"
        staged.mkdir()
        for src in DIST_DIR.rglob("*"):
            if src.is_symlink():
                raise ValueError("前端构建目录含符号链接，请使用干净的构建。")
            if not src.is_file():
                continue
            rel = src.relative_to(DIST_DIR)
            if not include_demo and rel.parts[0] == "demo":
                continue
            dst = staged / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src, dst)
            file_count += 1
            total_bytes += src.stat().st_size
        (staged / ".gitkeep").touch()
        if STATIC_DIR.exists():
            STATIC_DIR.rename(old)
        try:
            staged.rename(STATIC_DIR)
        except OSError:
            if old.exists():
                old.rename(STATIC_DIR)
            raise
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
        help="Include frontend/dist/demo/ sample documents in the wheel static directory.",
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
