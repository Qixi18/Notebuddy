"""Render proposed math with the same KaTeX installation as the editor."""

from __future__ import annotations

import json
import os
import shutil
import subprocess

from app.core.config import PROJECT_ROOT
from app.generation.composer import CompositionError

RENDER_SCRIPT = PROJECT_ROOT / 'apps' / 'web' / 'scripts' / 'check-generated-math.mjs'


def invalid_formulas(formulas: list[dict]) -> list[int]:
    if not formulas:
        return []
    bundled = PROJECT_ROOT / '.runtime' / 'node' / 'node.exe'
    node = str(bundled) if bundled.is_file() else shutil.which('node')
    message = '公式验收需要 Node.js 和 Web 的 KaTeX 依赖。请先运行项目安装脚本，再重试生成。'
    if node is None:
        raise CompositionError(message, code='math_renderer_unavailable')
    try:
        result = subprocess.run(
            [node, str(RENDER_SCRIPT)],
            input=json.dumps(formulas), capture_output=True, encoding='utf-8',
            env={key: os.environ[key] for key in ('SystemRoot', 'WINDIR') if key in os.environ},
            timeout=15, check=True,
        )
        return json.loads(result.stdout)
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise CompositionError(message, code='math_renderer_unavailable') from exc
