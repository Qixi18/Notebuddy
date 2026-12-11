"""Extract a validated PostgreSQL backup to an empty staging directory."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from app.services.backup import restore_backup_to_empty


def stage_backup(package: Path, destination: Path) -> dict:
    package = package.absolute()
    destination = destination.absolute()
    if not package.is_file():
        raise FileNotFoundError(package)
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
