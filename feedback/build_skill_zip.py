#!/usr/bin/env python3
"""Build the downloadable maapetit-feedback.zip user skill bundle.

Uses Python 3 standard library only.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import zipfile

FEEDBACK_DIR = Path(__file__).resolve().parent
SKILL_DIR = FEEDBACK_DIR / "skill"
DEFAULT_OUTPUT = SKILL_DIR / "maapetit-feedback.zip"

BUNDLE_ENTRIES = (
    (SKILL_DIR / "README.md", "maapetit-feedback/README.md"),
    (SKILL_DIR / "SKILL.md", "maapetit-feedback/SKILL.md"),
    (SKILL_DIR / "submit_feedback.py", "maapetit-feedback/scripts/submit_feedback.py"),
)


def build_skill_zip(output_path: Path = DEFAULT_OUTPUT) -> Path:
    output_path.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(output_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for src_path, arcname in BUNDLE_ENTRIES:
            if not src_path.is_file():
                raise FileNotFoundError(f"Missing skill source file: {src_path}")
            zf.write(src_path, arcname=arcname)
    return output_path


def main() -> int:
    parser = argparse.ArgumentParser(description="Build maapetit-feedback.zip skill package")
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        default=DEFAULT_OUTPUT,
        help="Destination zip path (default: feedback/skill/maapetit-feedback.zip)",
    )
    args = parser.parse_args()
    out = build_skill_zip(args.output)
    print(f"Built {out} ({out.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
