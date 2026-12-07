"""Extract a validated PostgreSQL backup to an empty staging directory."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.services.backup import preview_backup, restore_backup_to_empty


def stage_backup(package: Path, destination: Path) -> dict:
    package = package.resolve()
    destination = destination.resolve()
    if not package.is_file():
        raise FileNotFoundError(package)
    preview = preview_backup(package)
    if not preview["valid"]:
        raise ValueError("backup failed validation: " + "; ".join(preview["errors"]))
    return restore_backup_to_empty(package, destination)


def main() -> None:
    parser = argparse.ArgumentParser(description="Stage a PostgreSQL package into an empty directory")
    parser.add_argument("action", choices=("stage",))
    parser.add_argument("package", type=Path)
    parser.add_argument("--destination", required=True, type=Path)
    args = parser.parse_args()
    result = stage_backup(args.package, args.destination)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
