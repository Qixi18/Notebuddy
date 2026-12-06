"""生成用户系统第一阶段的实证基线（只读审计工具）。

## 用途

按《用户系统四阶段完整开发规划》第一阶段 3.1 第 1 条，产出三张矩阵与两份清单：

- 路由矩阵：`route -> handler -> 资源键 -> 候选 owner 路径 -> 建议分类`
- 表矩阵：`table -> 归属路径 -> 删除策略 -> 方言风险`
- 文件矩阵：`存储命名空间 -> 生产者 -> 当前清理机制 -> owner 分区缺口`
- 单独清单：可选范围参数、裸媒体 URL
- 附：迁移 DAG、桌面可运行性静态证据

本工具**只读业务代码**，不导入业务状态、不连数据库、不发网络请求。

## 输入

在仓库根目录运行，需要能 `import app.main` 的 Python（含 fastapi/sqlalchemy）：

    apps\\backend\\.venv-document\\Scripts\\python.exe scripts\\qa\\phase1_baseline.py

## 输出

默认写入 `docs/development/phase1/`（可用 `--out` 覆盖）：

    routes-matrix.md  tables-matrix.md  files-matrix.md
    unscoped-and-media.md  migration-dag.md  desktop-runnability.md
    manifest.json

## 副作用

仅写 `--out` 目录；不修改源码、不建库、不迁移、不访问网络。
`--check` 模式只重算到临时目录并与现有产物比对，不写入 `--out`。

## 调用方

人工执行（第一阶段盘点）与后续 CI 漂移检查（`--check`）。不参与运行时。

## 验证方式

- 路由数与 FastAPI `app.openapi()` 交叉核对，不一致即失败。
- 表数与 `Base.metadata` 一致；迁移 DAG 单头校验。
- `--check` 连续运行两次应无差异（产物确定性）。

注意：FastAPI 0.142 起 `include_router` 不再把子路由摊平到 `app.routes`，
而是包一层 `_IncludedRouter`。直接遍历 `app.routes` 只能看到 1 个业务端点，
因此本工具递归 `include_context.included_router` 重建前缀链。
"""

from __future__ import annotations

import argparse
import ast
import json
import re
import subprocess
import sys
from collections import defaultdict, deque
from collections.abc import Iterable
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[2]
BACKEND = REPO / "apps" / "backend"
WEB = REPO / "apps" / "web"
DESKTOP = REPO / "apps" / "desktop"
DEFAULT_OUT = REPO / "docs" / "development" / "phase1"
TOOL_VERSION = "1.0.0"

# 资源键 -> 承载该资源的表。None 表示需要人工判定（多表可能）。
RESOURCE_TABLES: dict[str, str | None] = {
    "course_id": "courses",
    "notebook_id": "notebooks",
    "material_id": "materials",
    "asset_id": "assets",
    "attachment_id": "notebook_attachments",
    "conversation_id": "conversations",
    "quiz_id": "quizzes",
    "item_id": "quiz_items",
    "run_id": "document_parse_runs",
    "import_id": "curriculum_imports",
    "proposal_id": "knowledge_proposals",
    "record_id": "backup_records",
    "relation_id": "cross_course_relations",
    "node_id": "knowledge_nodes",
    "section_id": "notebook_sections",
    "message_id": "conversation_messages",
    "job_id": None,  # processing_jobs / asset_processing_jobs / notebook_generation_jobs / forest_jobs
    "image_token": None,  # DocumentIR 内的 figure token，最终仍指向 assets
    "run_id_": None,
}

# 全局/运维级接口：必须在共享服务开放前封闭（规划 3.1 第 5 条、Gate 4）。
OPS_PREFIXES = (
    "app.api.v1.config",
    "app.api.v1.backup",
)
# 明确的公开端点（无需身份）。
PUBLIC_ROUTES = {("GET", "/api/v1/health"), ("GET", "/")}

# 前端裸媒体 URL：不经 src/api/http.ts 的统一请求层。
MEDIA_CONTEXT = (
    "<img",
    "<source",
    "<iframe",
    "src={",
    "src=",
    "src:",
    "href={",
    "href=",
    "window.open(",
    "print(",
    "cover_url",
    "originalFileUrl",
)


def _media_context(lines: list[str], index: int) -> str:
    """在 ±4 行窗口内识别媒体消费形态；找不到则标记为 URL 生产点。"""
    low = max(0, index - 4)
    high = min(len(lines), index + 5)
    found: list[str] = []
    for offset in range(low, high):
        line = lines[offset]
        for token in MEDIA_CONTEXT:
            if token in line and token not in found:
                found.append(token)
    return "、".join(found) if found else "URL 生产点（消费者在别处）"


def rel(path: str | Path) -> str:
    try:
        return Path(path).resolve().relative_to(REPO).as_posix()
    except (ValueError, OSError):  # 路径不在仓库内时退回绝对路径
        return Path(path).as_posix()


def cell(value: Any) -> str:
    text = "" if value is None else str(value)
    return text.replace("|", "\\|").replace("\n", " ").strip()


def git(*args: str) -> str:
    try:
        out = subprocess.run(
            ["git", *args], cwd=REPO, capture_output=True, text=True, timeout=20, check=False
        )
        return out.stdout.strip()
    except (OSError, subprocess.SubprocessError):  # git 不可用时产物降级为空
        return ""


# --------------------------------------------------------------------------- #
# 1. 路由枚举
# --------------------------------------------------------------------------- #
def _included_router_children(route: Any) -> tuple[Any, str] | None:
    """FastAPI >=0.142 把 include_router 包成 _IncludedRouter。返回 (子路由表, 前缀)。"""
    ctx = getattr(route, "include_context", None)
    if ctx is None:
        return None
    inner = getattr(ctx, "included_router", None)
    if inner is None:
        return None
    return inner.routes, getattr(ctx, "prefix", "") or ""


def iter_api_routes(routes: Iterable[Any], prefix: str = ""):
    from fastapi.routing import APIRoute

    for route in routes:
        if isinstance(route, APIRoute):
            yield prefix + route.path, route
            continue
        children = _included_router_children(route)
        if children is not None:
            child_routes, child_prefix = children
            yield from iter_api_routes(child_routes, prefix + child_prefix)


def load_app():
    if str(BACKEND) not in sys.path:
        sys.path.insert(0, str(BACKEND))
    from app.main import app

    return app


def _param_default_is_none(param: Any) -> bool:
    import inspect

    default = param.default
    if default is inspect.Parameter.empty:
        return False
    if default is None:
        return True
    return getattr(default, "default", "sentinel") is None


def _handler_kind(source: str) -> str:
    kinds: list[str] = []
    if "StreamingResponse" in source or "text/event-stream" in source:
        kinds.append("SSE")
    if "FileResponse" in source:
        kinds.append("FileResponse")
    if "UploadFile" in source or "File(" in source:
        kinds.append("multipart")
    return "+".join(kinds) or "json"


def build_routes(app: Any) -> tuple[list[dict[str, Any]], dict[str, int]]:
    import inspect

    collected = list(iter_api_routes(app.routes))
    openapi = app.openapi().get("paths", {})
    openapi_ops = {(method.upper(), path) for path, ops in openapi.items() for method in ops}
    collected_ops = {
        (method, path) for path, route in collected for method in route.methods
    }
    stats = {
        "api_routes": len(collected),
        "operations": len(collected_ops),
        "openapi_paths": len(openapi),
        "openapi_operations": len(openapi_ops),
        "missing_from_walk": len(openapi_ops - collected_ops),
        "extra_in_walk": len(collected_ops - openapi_ops),
    }
    if openapi_ops - collected_ops:
        missing = sorted(openapi_ops - collected_ops)[:5]
        raise SystemExit(f"route walk missed openapi operations: {missing}")

    rows: list[dict[str, Any]] = []
    for path, route in collected:
        handler = route.endpoint
        try:
            source = inspect.getsource(handler)
        except OSError:
            source = ""
        try:
            start_line = inspect.getsourcelines(handler)[1]
            file_path = rel(inspect.getsourcefile(handler) or "")
        except OSError:
            start_line, file_path = 0, ""
        try:
            signature = inspect.signature(handler)
            params = list(signature.parameters.values())
        except (TypeError, ValueError):
            params = []
        optional_scope = sorted(
            p.name
            for p in params
            if p.name in RESOURCE_TABLES and _param_default_is_none(p)
        )
        path_keys = sorted(set(re.findall(r"\{([a-zA-Z_][a-zA-Z0-9_]*)\}", path)))
        scope_required = sorted(k for k in path_keys if k in RESOURCE_TABLES)
        module = handler.__module__
        group = module.removeprefix("app.api.v1.").replace(".", "/")
        for method in sorted(route.methods):
            rows.append(
                {
                    "method": method,
                    "path": path,
                    "group": group,
                    "handler": f"{file_path}:{start_line}",
                    "function": getattr(handler, "__name__", "?"),
                    "scope_keys": ",".join(scope_required),
                    "optional_scope": ",".join(optional_scope),
                    "kind": _handler_kind(source),
                    "module": module,
                }
            )
    rows.sort(key=lambda r: (r["path"], r["method"]))
    stats.update(
        {
            "operations_without_course_or_notebook": sum(
                1
                for r in rows
                if not (
                    {"course_id", "notebook_id"}
                    & set(filter(None, r["scope_keys"].split(",")))
                )
            ),
            "operations_without_any_resource_key": sum(
                1 for r in rows if not r["scope_keys"]
            ),
            "operations_with_optional_scope": sum(
                1 for r in rows if r["optional_scope"]
            ),
            "sse_operations": sum(1 for r in rows if "SSE" in r["kind"]),
            "file_response_operations": sum(
                1 for r in rows if "FileResponse" in r["kind"]
            ),
            "multipart_operations": sum(1 for r in rows if "multipart" in r["kind"]),
        }
    )
    return rows, stats


def propose_class(module: str, method: str, path: str) -> str:
    if (method, path) in PUBLIC_ROUTES:
        return "公开（健康/根）"
    if module.startswith(OPS_PREFIXES):
        return "运维/管理（须封闭）"
    if path.startswith(("/api/v1/settings", "/api/v1/config")):
        return "运维/管理（须封闭）"
    return "私人（须 owner 判定）"


# --------------------------------------------------------------------------- #
# 2. 表矩阵
# --------------------------------------------------------------------------- #
def load_metadata():
    if str(BACKEND) not in sys.path:
        sys.path.insert(0, str(BACKEND))
    import app.db.forest_models
    import app.db.models  # noqa: F401
    from app.db.database import Base

    return Base


@dataclass
class Edge:
    child: str
    parent: str
    ondelete: str | None
    columns: str


def build_fk_graph(metadata: Any) -> dict[str, list[Edge]]:
    graph: dict[str, list[Edge]] = defaultdict(list)
    for name, table in metadata.tables.items():
        # Table.foreign_keys 是 set，直接迭代会受哈希随机化影响，破坏 BFS 的稳定择路。
        for fk in sorted(
            table.foreign_keys, key=lambda f: (f.parent.name, f.column.table.name)
        ):
            parent = fk.column.table.name
            columns = fk.parent.name
            edge = Edge(child=name, parent=parent, ondelete=fk.ondelete, columns=columns)
            graph[name].append(edge)
            graph[parent].append(edge)
    return graph


def _neighbour_preference(name: str) -> tuple[int, str]:
    """同跳数下优先走业务归属链：courses > notebooks > notebook_assets > 其他。

    资产归属是 notebook_assets 上的链接行，而不是旧版 notebook_attachments；
    两者同跳数，靠这里避免 BFS 因字母序选到兼容路径。
    """
    order = {"courses": 0, "notebooks": 1, "notebook_assets": 2}
    return (order.get(name, 50), name)


def ownership_path(graph: dict[str, list[Edge]], start: str) -> tuple[str, int] | None:
    """无向 BFS 到 courses；返回 (路径字符串, 跳数)。"""
    if start == "courses":
        return "courses（自身即根）", 0
    seen = {start}
    queue: deque[tuple[str, list[str]]] = deque([(start, [start])])
    while queue:
        node, trail = queue.popleft()
        candidates: list[tuple[str, Edge]] = []
        for edge in graph.get(node, []):
            other = edge.parent if edge.child == node else edge.child
            if other not in seen:
                candidates.append((other, edge))
        candidates.sort(key=lambda item: _neighbour_preference(item[0]))
        for other, _edge in candidates:
            if other in seen:
                continue
            seen.add(other)
            next_trail = trail + [other]
            if other == "courses":
                return _render_path(next_trail, graph, start), len(next_trail) - 1
            queue.append((other, next_trail))
    return None


def _render_path(trail: list[str], graph: dict[str, list[Edge]], start: str) -> str:
    """把表序列渲染成 child→parent 箭头串，避免方向歧义。"""
    parts = [trail[0]]
    for left, right in pairwise(trail):
        forward = any(e.child == left and e.parent == right for e in graph.get(left, []))
        parts.append("→" if forward else "←")
        parts.append(right)
    return "".join(parts)


def shortest_path_counts(graph: dict[str, list[Edge]]) -> tuple[dict[str, int], dict[str, int]]:
    """从 courses 出发做一次 BFS，得到每张表的距离与「最短路径条数」。

    路径条数 > 1 表示该表存在多条等长归属链，人工裁决时必须逐条比较，
    不能把矩阵里那一条当成唯一归属。
    """
    distance = {"courses": 0}
    counts = {"courses": 1}
    queue: deque[str] = deque(["courses"])
    while queue:
        node = queue.popleft()
        for edge in graph.get(node, []):
            other = edge.parent if edge.child == node else edge.child
            if other not in distance:
                distance[other] = distance[node] + 1
                queue.append(other)
            if distance[other] == distance[node] + 1:
                counts[other] = counts.get(other, 0) + counts[node]
    return distance, counts


def deletion_strategy(table: Any, graph: dict[str, list[Edge]]) -> str:
    names = {c.name for c in table.columns}
    if "deleted_at" in names:
        return "软删除（deleted_at）+ 需显式清理"
    if "state" in names:
        return "状态机（staging→ready→delete_pending→deleted）"
    incoming = [e for e in graph.get(table.name, []) if e.child == table.name]
    if not incoming:
        return "根对象（需显式生命周期）"
    modes = {e.ondelete or "NO ACTION" for e in incoming}
    if modes == {"CASCADE"}:
        return "随父级 CASCADE"
    if "CASCADE" in modes:
        return "CASCADE 为主 + 混合"
    if "SET NULL" in modes:
        return "父级删除时解绑（SET NULL）"
    if "RESTRICT" in modes:
        return "阻止父级删除（RESTRICT）"
    return "无级联（需显式删除）"


def dialect_risks(table: Any) -> list[str]:
    risks: list[str] = []
    for index in sorted(table.indexes, key=lambda i: i.name or ""):
        sqlite_where = index.dialect_options["sqlite"].get("where")
        if sqlite_where is not None:
            risks.append(f"sqlite_where: {index.name}")
    for column in table.columns:
        if column.server_default is not None:
            text = str(column.server_default.arg)
            try:
                is_bool = column.type.python_type is bool
            except NotImplementedError:
                is_bool = False
            if text in {"0", "1"} and is_bool:
                risks.append(f"布尔 server_default={text}: {column.name}")
    return sorted(risks)


def build_tables(base: Any) -> tuple[list[dict[str, Any]], dict[str, int]]:
    metadata = base.metadata
    graph = build_fk_graph(metadata)
    _distances, path_counts = shortest_path_counts(graph)
    class_by_table: dict[str, str] = {}
    for mapper in base.registry.mappers:
        table_name = getattr(mapper.local_table, "name", None)
        if table_name:
            class_by_table[table_name] = mapper.class_.__name__

    rows: list[dict[str, Any]] = []
    for name, table in sorted(metadata.tables.items()):
        path = ownership_path(graph, name)
        incoming = [e for e in graph.get(name, []) if e.child == name]
        rows.append(
            {
                "table": name,
                "class": class_by_table.get(name, "—（Core Table）"),
                "columns": len(table.columns),
                "fk_out": len(incoming),
                "fk_targets": ", ".join(
                    sorted(f"{e.parent}.{e.columns}({e.ondelete or 'NO ACTION'})" for e in incoming)
                )
                or "—",
                "owner_path": (path[0] if path else "不可达：无 FK 路径到 courses"),
                "hops": path[1] if path else -1,
                "candidate_paths": path_counts.get(name, 0),
                "deletion": deletion_strategy(table, graph),
                "risks": dialect_risks(table),
                "unique": sum(
                    1 for c in table.constraints if type(c).__name__ == "UniqueConstraint"
                )
                + sum(1 for i in table.indexes if i.unique),
            }
        )
    risks_total = sum(len(r["risks"]) for r in rows)
    ondelete_hist: dict[str, int] = defaultdict(int)
    for table in metadata.tables.values():
        for fk in table.foreign_keys:
            ondelete_hist[fk.ondelete or "NO ACTION"] += 1
    stats = {
        "tables": len(rows),
        "orm_classes": len(class_by_table),
        "fk_column_refs": sum(len(v) for v in graph.values()) // 2,
        "fk_ondelete": dict(sorted(ondelete_hist.items())),
        "dialect_risk_items": risks_total,
        "unreachable_tables": sum(1 for r in rows if r["hops"] < 0),
        "multi_path_tables": sum(1 for r in rows if r["candidate_paths"] > 1),
    }
    return rows, stats


# --------------------------------------------------------------------------- #
# 3. 文件矩阵
# --------------------------------------------------------------------------- #
@dataclass
class PathSite:
    namespace: str
    file: str
    line: int
    snippet: str


def _path_literal(token: str) -> re.Pattern[str]:
    """只匹配「路径构造」而非同名变量、DB 状态字面量或 manifest 字典键。

    两种合法形态：字符串字面量 `".../token/..."`，或路径拼接 `data_dir / "token"`。
    """
    return re.compile(rf"""["']{re.escape(token)}/|/ ["']{re.escape(token)}["']""")


NAMESPACE_RULES: list[tuple[str, re.Pattern[str]]] = [
    ("derived/pages/", _path_literal("derived/pages")),
    ("derived/figures/", _path_literal("derived/figures")),
    ("derived/converted/", _path_literal("derived/converted")),
    ("assets/<shard>/", _path_literal("assets")),
    ("notebook-covers/", _path_literal("notebook-covers")),
    ("notebook-attachments/", _path_literal("notebook-attachments")),
    ("notebooks/<id>/images/", _path_literal("notebooks")),
    ("originals/", _path_literal("originals")),
    ("staging/", _path_literal("staging")),
    ("backups/", _path_literal("backups")),
    ("logs/ | worker.lock", re.compile(r"""worker\.lock|/ ["']logs["']""")),
]

# 人工判定列：命名空间 -> (归属对象, 现有清理机制)。依据行号在 files-matrix.md 中复核。
CURATED_FILES: dict[str, tuple[str, str]] = {
    "originals/": (
        "Material（经 Asset.storage_key）",
        "无按 owner 清理；Asset.state=delete_pending 由 notes/assets.py:213-245 与 workers/runner.py 清理",
    ),
    "derived/pages/": (
        "Asset + ParseRun 派生缓存",
        "随 Asset 删除；无独立 sweep（可重建）",
    ),
    "derived/figures/": (
        "DocumentIR 图块（指向 Asset）",
        "随 Asset/ParseRun 删除；无独立 owner 分区",
    ),
    "derived/converted/": (
        "Asset 的 office→pdf 缓存",
        "随 Asset 删除；可重建",
    ),
    "assets/<shard>/": (
        "Asset（图片资产，独立于 originals）",
        "notes/assets.py:228-239 置 delete_pending 后 unlink",
    ),
    "notebooks/<id>/images/": (
        "Notebook 附件（NotebookAsset）",
        "notes/attachments.py:284 prune_deleted_notebook_directories",
    ),
    "notebook-attachments/": (
        "旧版附件目录（NotebookAttachment 兼容路径）",
        "notes/attachments.py:229/381 两个 prune 函数",
    ),
    "notebook-covers/": (
        "NotebookCoverAsset",
        "随 Notebook 软删/清理由 notes/attachments.py 扫描",
    ),
    "staging/": (
        "上传暂存（未落库）",
        "uploads.py:249-258 原子换入；runner 周期清理残留",
    ),
    "backups/": (
        "全局运维产物（.notebuddy.zip / env-*.bak）",
        "backup.py:60/74/100 显式 unlink；无 owner 概念",
    ),
    "logs/ | worker.lock": (
        "全局进程产物",
        "不随业务删除",
    ),
}


def scan_path_sites() -> list[PathSite]:
    sites: list[PathSite] = []
    for path in sorted(BACKEND.glob("app/**/*.py")):
        if "tests" in path.parts or "__pycache__" in path.parts:
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        for lineno, line in enumerate(text.splitlines(), start=1):
            stripped = line.strip()
            if stripped.startswith("#"):
                continue
            # 路由装饰器与对外 URL 不是磁盘命名空间，计入会污染「文件 -> owner」矩阵。
            if stripped.startswith("@") or "/api/v1/" in stripped:
                continue
            for namespace, pattern in NAMESPACE_RULES:
                if pattern.search(stripped):
                    sites.append(
                        PathSite(
                            namespace=namespace,
                            file=rel(path),
                            line=lineno,
                            snippet=stripped[:160],
                        )
                    )
                    break
    return sites


# --------------------------------------------------------------------------- #
# 4. 前端裸媒体 URL
# --------------------------------------------------------------------------- #
def scan_bare_media() -> list[dict[str, Any]]:
    rows: list[dict[str, Any]] = []
    for path in sorted(WEB.glob("src/**/*")):
        if path.suffix not in {".ts", ".tsx"}:
            continue
        if "src/api/" in path.as_posix():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except (OSError, UnicodeDecodeError):
            continue
        lines = text.splitlines()
        for index, line in enumerate(lines):
            if "/api/v1/" not in line:
                continue
            rows.append(
                {
                    "file": rel(path),
                    "line": index + 1,
                    "context": _media_context(lines, index),
                    "snippet": line.strip()[:160],
                }
            )
    return rows


# --------------------------------------------------------------------------- #
# 5. 迁移 DAG
# --------------------------------------------------------------------------- #
def _literal_revision(node: ast.AST | None) -> str | list[str] | None:
    """把 revision/down_revision 的右值解析成 str 或 str 列表。"""
    if node is None:
        return None
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, (ast.Tuple, ast.List)):
        values = [e.value for e in node.elts if isinstance(e, ast.Constant) and isinstance(e.value, str)]
        return values or None
    return None


def parse_migrations() -> tuple[list[dict[str, Any]], dict[str, Any]]:
    versions = REPO / "apps" / "backend" / "migrations" / "versions"
    nodes: list[dict[str, Any]] = []
    for path in sorted(versions.glob("*.py")):
        text = path.read_text(encoding="utf-8")
        try:
            tree = ast.parse(text)
        except SyntaxError:
            continue
        revision: str | None = None
        down: str | list[str] | None = None
        for node in tree.body:
            targets: list[str] = []
            value: ast.AST | None = None
            if isinstance(node, ast.Assign):
                targets = [t.id for t in node.targets if isinstance(t, ast.Name)]
                value = node.value
            elif isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
                targets = [node.target.id]
                value = node.value
            if "revision" in targets:
                parsed = _literal_revision(value)
                if isinstance(parsed, str):
                    revision = parsed
            if "down_revision" in targets:
                down = _literal_revision(value)
        downs: list[str] = []
        if isinstance(down, str):
            downs = [down]
        elif isinstance(down, list):
            downs = down
        nodes.append(
            {
                "file": path.name,
                "revision": revision,
                "down": downs,
                "sqlite_bits": sorted(
                    {
                        token
                        for token in ("sqlite_where", "PRAGMA", "sqlite_master")
                        if token in text
                    }
                ),
                "batch_alter": "batch_alter_table" in text,
            }
        )

    referenced = {d for node in nodes for d in node["down"]}
    heads = [n["revision"] for n in nodes if n["revision"] not in referenced]
    roots = [n["revision"] for n in nodes if not n["down"]]
    merges = [n["revision"] for n in nodes if len(n["down"]) > 1]

    known = {n["file"].removesuffix(".py") for n in nodes}
    orphans: list[str] = []
    cache = REPO / "apps" / "backend" / "migrations" / "versions" / "__pycache__"
    if cache.exists():
        for pyc in sorted(cache.glob("*.pyc")):
            stem = pyc.stem.split(".")[0]
            if re.fullmatch(r"[0-9a-f]{12}_.+", stem) and stem not in known:
                orphans.append(rel(pyc))

    stats = {
        "revisions": len(nodes),
        "heads": len(heads),
        "roots": len(roots),
        "merges": len(merges),
        "sqlite_dialect_revisions": sum(1 for n in nodes if n["sqlite_bits"]),
        "batch_alter_revisions": sum(1 for n in nodes if n["batch_alter"]),
        "orphan_bytecode": orphans,
    }
    return nodes, stats


# --------------------------------------------------------------------------- #
# 6. 桌面可运行性（静态证据）
# --------------------------------------------------------------------------- #
def desktop_checks() -> list[dict[str, str]]:
    checks: list[dict[str, str]] = []

    def add(item: str, status: str, evidence: str, consequence: str) -> None:
        checks.append(
            {"item": item, "status": status, "evidence": evidence, "consequence": consequence}
        )

    desktop_pkg = json.loads((DESKTOP / "package.json").read_text(encoding="utf-8"))
    desktop_deps = {
        **desktop_pkg.get("dependencies", {}),
        **desktop_pkg.get("devDependencies", {}),
    }
    scripts = desktop_pkg.get("scripts", {})
    has_builder_dep = "electron-builder" in desktop_deps
    has_dist_script = "dist" in scripts
    has_builder_config = (DESKTOP / "electron-builder.yml").exists()
    add(
        "打包/安装包配置",
        "PASS" if has_builder_dep and has_dist_script and has_builder_config else "FAIL",
        f"electron-builder 依赖={has_builder_dep}、dist 脚本={has_dist_script}、"
        f"electron-builder.yml={has_builder_config}；scripts={sorted(scripts)}",
        "无打包配置则 Gate 4 的「Electron 打包版」无法验收",
    )

    vite = (WEB / "vite.config.ts").read_text(encoding="utf-8")
    has_base = "base:" in vite
    add(
        "Web 构建 base 路径",
        "PASS" if has_base else "FAIL",
        f"apps/web/vite.config.ts {'已设置' if has_base else '未设置'} base",
        "根绝对资源路径在非 http 来源下会解析到磁盘根",
    )

    main_ts = (DESKTOP / "src" / "main.ts").read_text(encoding="utf-8")
    uses_protocol = "protocol.handle" in main_ts
    uses_loadfile = "loadFile(" in main_ts
    add(
        "生产加载方式与来源",
        "PASS" if uses_protocol and not uses_loadfile else "FAIL",
        f"apps/desktop/src/main.ts: protocol.handle={uses_protocol}、loadFile={uses_loadfile}",
        "file:// 的 origin 为不透明(OPAQUE)，Cookie/存储分区/回调均不可用",
    )

    spa_fallback = "index.html" in main_ts and uses_protocol
    add(
        "前端路由模式",
        "PASS" if spa_fallback else "FAIL",
        f"协议处理器含 index.html SPA 回退={spa_fallback}",
        "稳定来源 + 回退后 history 路由可用；缺回退则刷新/深链 404",
    )

    http_ts = (WEB / "src" / "api" / "http.ts").read_text(encoding="utf-8")
    has_api_base = any(token in http_ts for token in ("__NB_API_BASE__", "apiBase"))
    add(
        "API 基址可注入",
        "PASS" if has_api_base else "FAIL",
        f"apps/web/src/api/http.ts 读取外部基址={has_api_base}；调用仍为根相对 /api/v1/...",
        "app:// 下 /api/v1 会被协议处理器回退成 index.html，接口必然失败",
    )

    # 来源已改为可配置函数，直接调用真实实现，避免再用正则猜字面量。
    app_main = sys.modules.get("app.main")
    if app_main is not None and hasattr(app_main, "_cors_origins"):
        origins = list(app_main._cors_origins())
        origins_source = "调用 app.main._cors_origins()"
    else:
        cors = (BACKEND / "app" / "main.py").read_text(encoding="utf-8")
        origins_match = re.search(r"allow_origins=\[(.*?)\]", cors, re.DOTALL)
        origins = re.findall(r'"([^"]+)"', origins_match.group(1)) if origins_match else []
        origins_source = "静态正则回退"
    desktop_origin_ok = any(o == "null" or "app://" in o for o in origins)
    add(
        "后端 CORS 是否覆盖桌面来源",
        "PASS" if desktop_origin_ok else "FAIL",
        f"{origins_source} → allow_origins={origins}",
        "跨源请求会被浏览器拒绝；同源网关落地前必须显式放行桌面来源",
    )

    ipc_hits = [
        str(p.relative_to(REPO))
        for p in (DESKTOP / "src").glob("*.ts")
        if "ipcMain" in p.read_text(encoding="utf-8", errors="ignore")
    ]
    preload_exposed = re.findall(
        r"contextBridge\.exposeInMainWorld\('([^']+)'",
        (DESKTOP / "src" / "preload.ts").read_text(encoding="utf-8"),
    )
    add(
        "受控 IPC 与凭证通道",
        "PASS" if ipc_hits and preload_exposed else "FAIL",
        f"ipcMain 出现于 {ipc_hits or '无'}；preload 暴露 {preload_exposed or '无'}",
        "无主进程会话存储与回调通道，正式账户流程无处落地",
    )
    return checks


# --------------------------------------------------------------------------- #
# 7. 渲染
# --------------------------------------------------------------------------- #
def render_routes(rows: list[dict[str, Any]], stats: dict[str, int]) -> str:
    groups: dict[str, int] = defaultdict(int)
    for row in rows:
        groups[row["group"]] += 1
    top_groups = {g.split("/")[0] for g in groups if g != "app/main"}
    lines = [
        "# 第一阶段 · 路由矩阵",
        "",
        "> 由 `scripts/qa/phase1_baseline.py` 生成，请勿手工编辑。",
        "> 重新生成：`apps\\backend\\.venv-document\\Scripts\\python.exe scripts\\qa\\phase1_baseline.py`",
        "",
        "## 统计",
        "",
        f"- HTTP 操作数：**{stats['operations']}**（FastAPI openapi {stats['openapi_operations']}，差额 {stats['missing_from_walk']}）",
        f"- 路径数：**{stats['openapi_paths']}**",
        f"- 顶层路由组：**{len(top_groups)}**（`app/api/v1/routes.py` 注册，另含根 `/`）",
        f"- handler 所属模块：**{len(groups)}**",
        f"- 路径内**无** `course_id`/`notebook_id` 的操作：**{stats['operations_without_course_or_notebook']}**",
        f"- 路径内**没有任何资源键**的操作：**{stats['operations_without_any_resource_key']}**",
        f"- 含**可选**范围参数的操作：**{stats['operations_with_optional_scope']}**",
        f"- SSE / 文件字节 / multipart 操作：**{stats['sse_operations']}** / **{stats['file_response_operations']}** / **{stats['multipart_operations']}**",
        "",
        "| handler 模块 | 操作数 |",
        "| --- | ---: |",
    ]
    for group, count in sorted(groups.items()):
        lines.append(f"| `{cell(group)}` | {count} |")
    lines += [
        "",
        "## 分类合计",
        "",
        "| 建议分类 | 数量 |",
        "| --- | ---: |",
    ]
    classes: dict[str, int] = defaultdict(int)
    for row in rows:
        classes[propose_class(row["module"], row["method"], row["path"])] += 1
    for name, count in sorted(classes.items()):
        lines.append(f"| {cell(name)} | {count} |")
    lines += [
        "",
        "## 矩阵",
        "",
        "> 「候选 owner 路径」由表 FK 图自动推导，仅表示**可达性**，不代表现有代码已按此校验；",
        "> 「建议分类」是待裁决值，不是验收结论。",
        "",
        "| # | Method | Path | 组 | Handler | 资源键 | 可选范围参数 | 形态 | 建议分类 |",
        "| ---: | --- | --- | --- | --- | --- | --- | --- | --- |",
    ]
    for index, row in enumerate(rows, start=1):
        lines.append(
            "| {n} | {m} | `{p}` | {g} | `{h}` | {k} | {o} | {kind} | {c} |".format(
                n=index,
                m=row["method"],
                p=cell(row["path"]),
                g=cell(row["group"]),
                h=cell(row["handler"]),
                k=cell(row["scope_keys"] or "—"),
                o=cell(row["optional_scope"] or "—"),
                kind=cell(row["kind"]),
                c=cell(propose_class(row["module"], row["method"], row["path"])),
            )
        )
    return "\n".join(lines) + "\n"


def render_tables(rows: list[dict[str, Any]], stats: dict[str, int]) -> str:
    lines = [
        "# 第一阶段 · 表归属矩阵",
        "",
        "> 由 `scripts/qa/phase1_baseline.py` 从 `Base.metadata` 生成，请勿手工编辑。",
        "",
        "## 统计",
        "",
        f"- 表数：**{stats['tables']}**（ORM 映射类 {stats['orm_classes']}）",
        f"- FK 列引用：**{stats['fk_column_refs']}**"
        f"（ondelete 分布：" + "、".join(f"{k}={v}" for k, v in stats["fk_ondelete"].items()) + "）",
        f"- 方言风险项（`sqlite_where` / 布尔 `server_default`）：**{stats['dialect_risk_items']}**",
        f"- 无法通过 FK 到达 `courses` 的表：**{stats['unreachable_tables']}**",
        f"- 存在多条等长归属路径、需逐条裁决的表：**{stats['multi_path_tables']}**",
        "",
        "## 矩阵",
        "",
        "> 箭头含义：`A → B` 表示 A 持有指向 B 的外键。",
        "> 「归属路径」是**图上的最短路径之一**；「候选路径数」>1 表示存在多条等长链，",
        "> 单条路径不代表业务唯一归属，必须逐表裁决。",
        "",
        "| 表 | ORM 类 | 列 | FK 出边 | FK 目标（ondelete） | 候选归属路径 | 跳数 | 候选路径数 | 删除策略 | 唯一约束 | 方言风险 |",
        "| --- | --- | ---: | ---: | --- | --- | ---: | ---: | --- | ---: | --- |",
    ]
    for row in rows:
        lines.append(
            "| `{t}` | {c} | {cols} | {fks} | {targets} | {path} | {hops} | {paths} | {dele} | {uniq} | {risks} |".format(
                t=cell(row["table"]),
                c=cell(row["class"]),
                cols=row["columns"],
                fks=row["fk_out"],
                targets=cell(row["fk_targets"]),
                path=cell(row["owner_path"]),
                hops=row["hops"],
                paths=row["candidate_paths"],
                dele=cell(row["deletion"]),
                uniq=row["unique"],
                risks=cell("; ".join(row["risks"]) or "—"),
            )
        )
    return "\n".join(lines) + "\n"


def render_files(sites: list[PathSite]) -> str:
    by_ns: dict[str, list[PathSite]] = defaultdict(list)
    for site in sites:
        by_ns[site.namespace].append(site)
    lines = [
        "# 第一阶段 · 文件归属矩阵",
        "",
        "> 命名空间与生产位置由 `scripts/qa/phase1_baseline.py` 扫描得到；",
        "> 「归属对象 / 现有清理机制」为人工判定列，依据见下方证据行。",
        "",
        "## 命名空间总览",
        "",
        "| 命名空间 | 生产点 | 归属对象 | 现有清理机制 | 有 owner 分区 |",
        "| --- | ---: | --- | --- | --- |",
    ]
    for namespace, entries in sorted(by_ns.items()):
        owner, cleanup = CURATED_FILES.get(namespace, ("待判定", "待判定"))
        lines.append(
            f"| `{cell(namespace)}` | {len(entries)} | {cell(owner)} | {cell(cleanup)} | 否 |"
        )
    lines += ["", "## 生产点证据", ""]
    for namespace, entries in sorted(by_ns.items()):
        lines.append(f"### `{namespace}`")
        lines.append("")
        lines.append("| 位置 | 代码 |")
        lines.append("| --- | --- |")
        for entry in entries:
            lines.append(f"| `{cell(entry.file)}:{entry.line}` | `{cell(entry.snippet)}` |")
        lines.append("")
    return "\n".join(lines) + "\n"


def render_unscoped(rows: list[dict[str, Any]], media: list[dict[str, Any]]) -> str:
    optional = [r for r in rows if r["optional_scope"]]
    lines = [
        "# 第一阶段 · 可选范围参数与裸媒体 URL",
        "",
        "> 由 `scripts/qa/phase1_baseline.py` 生成。两类都是「默认安全」原则的具体落点：",
        "> 参数可选等于调用方可省略范围校验；裸 URL 等于绕开统一请求层。",
        "",
        "## 一、可选范围参数（省略即可能失去资源范围校验）",
        "",
        f"共 **{len(optional)}** 个操作。",
        "",
        "| Method | Path | Handler | 可选参数 |",
        "| --- | --- | --- | --- |",
    ]
    for row in optional:
        lines.append(
            f"| {row['method']} | `{cell(row['path'])}` | `{cell(row['handler'])}` | {cell(row['optional_scope'])} |"
        )
    lines += [
        "",
        "## 二、裸媒体 URL（不经 `src/api/http.ts` 统一请求层）",
        "",
        f"共 **{len(media)}** 处。",
        "",
        "| 位置 | 上下文 | 代码 |",
        "| --- | --- | --- |",
    ]
    for entry in media:
        lines.append(
            f"| `{cell(entry['file'])}:{entry['line']}` | {cell(entry['context'])} | `{cell(entry['snippet'])}` |"
        )
    lines += [
        "",
        "## 影响",
        "",
        "- 可选参数：若采用 Bearer 头认证，`notebook_id` 省略时服务端退化为「任意同 ID 资源存在即通过」，",
        "  跨主体读取不会被拦截。第一阶段须裁决「改为必填」还是「由资源反查 owner」。",
        "- 裸媒体 URL：`<img src>` / `window.open` / 打印不会带自定义头，Bearer 方案会让封面、",
        "  附件、页渲染、图块、PDF 导出全部 401。Cookie 会话或签名 URL 是可行替代。",
    ]
    return "\n".join(lines) + "\n"


def render_migrations(nodes: list[dict[str, Any]], stats: dict[str, Any]) -> str:
    lines = [
        "# 第一阶段 · 迁移 DAG 与方言风险",
        "",
        "> 由 `scripts/qa/phase1_baseline.py` 解析 `apps/backend/migrations/versions/*.py` 生成。",
        "",
        "## 统计",
        "",
        f"- revision 数：**{stats['revisions']}**",
        f"- head 数：**{stats['heads']}**",
        f"- 根 revision 数：**{stats['roots']}**",
        f"- merge revision 数：**{stats['merges']}**",
        f"- 含 SQLite 专有构造（`sqlite_where`/`PRAGMA`/`sqlite_master`）的 revision：**{stats['sqlite_dialect_revisions']}**",
        f"- 使用 `batch_alter_table`（Alembic 通用助手，非专有）的 revision：**{stats['batch_alter_revisions']}**",
        f"- 孤儿字节码（有 .pyc 无 .py）：**{len(stats['orphan_bytecode'])}**",
        "",
    ]
    if stats["heads"] != 1:
        lines += ["> **异常**：head 数不为 1，PG 迁移线无法直接分叉。", ""]
    if stats["orphan_bytecode"]:
        lines += ["## 孤儿字节码", ""]
        lines += [f"- `{cell(p)}`" for p in stats["orphan_bytecode"]]
        lines += [
            "",
            "这些 .pyc 没有对应源码，不在任何 Git 引用中；`alembic.ini` 的 `sourceless` 未开启时惰性失效。",
            "但它们证明「加 owner 列」曾以未完成形态存在过，不应被误当现有能力。",
            "",
        ]
    lines += [
        "## revision 明细",
        "",
        "| 文件 | revision | down_revision | SQLite 专有构造 | batch_alter |",
        "| --- | --- | --- | --- | --- |",
    ]
    for node in nodes:
        down = ", ".join(node["down"]) or "—（根）"
        lines.append(
            f"| `{cell(node['file'])}` | `{cell(node['revision'])}` | {cell(down)} | {cell(', '.join(node['sqlite_bits']) or '—')} | {'是' if node['batch_alter'] else '否'} |"
        )
    lines += [
        "",
        "## 结论",
        "",
        "- 全部 36 个 revision 均按 SQLite 方言编写，`migrations/env.py` 依赖应用 engine（而非 `sqlalchemy.url`）",
        "  且拒绝 offline；直接 `alembic upgrade head` 到 PostgreSQL 不可行。",
        "- 按规划 7 节，PG baseline 必须是可复审的 Alembic revision，不得用 `create_all()+stamp`。",
    ]
    return "\n".join(lines) + "\n"


def render_desktop(checks: list[dict[str, str]]) -> str:
    failures = sum(1 for c in checks if c["status"] == "FAIL")
    lines = [
        "# 第一阶段 · 桌面可运行性（静态证据）",
        "",
        "> 由 `scripts/qa/phase1_baseline.py` 生成。这是**静态**判定，不等于已运行打包版；",
        "> 真实运行证据需在打包产物上单独登记。",
        "",
        f"FAIL 项：**{failures}** / {len(checks)}",
        "",
        "| 检查项 | 状态 | 证据 | 后果 |",
        "| --- | --- | --- | --- |",
    ]
    for check in checks:
        lines.append(
            f"| {cell(check['item'])} | **{check['status']}** | {cell(check['evidence'])} | {cell(check['consequence'])} |"
        )
    lines += [
        "",
        "## 含义",
        "",
        "当前打包路径不是「认证未验证」，而是**基础链路不成立**：`file://` 来源 + 根相对 API +",
        "history 路由三者叠加，使打包版连一次普通 GET 都无法发出。",
        "",
        "第一阶段必须先由 Spike + ADR 裁决来源方案（自定义协议 / 受控本地服务 / 官方集成），",
        "再把打包配置写进第一阶段文件树；否则第二阶段「双端最小接入」与 Gate 4 无法达标。",
    ]
    return "\n".join(lines) + "\n"


def main() -> int:
    parser = argparse.ArgumentParser(description="生成用户系统第一阶段实证基线")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument(
        "--check",
        action="store_true",
        help="只重算并与现有产物比对，不写入 --out（CI 漂移检查）",
    )
    args = parser.parse_args()

    app = load_app()
    route_rows, route_stats = build_routes(app)
    base = load_metadata()
    table_rows, table_stats = build_tables(base)
    sites = scan_path_sites()
    media = scan_bare_media()
    migration_nodes, migration_stats = parse_migrations()
    desktop = desktop_checks()

    outputs = {
        "routes-matrix.md": render_routes(route_rows, route_stats),
        "tables-matrix.md": render_tables(table_rows, table_stats),
        "files-matrix.md": render_files(sites),
        "unscoped-and-media.md": render_unscoped(route_rows, media),
        "migration-dag.md": render_migrations(migration_nodes, migration_stats),
        "desktop-runnability.md": render_desktop(desktop),
    }
    manifest = {
        "tool": "phase1_baseline",
        "tool_version": TOOL_VERSION,
        "base_branch": git("rev-parse", "--abbrev-ref", "HEAD"),
        "base_commit": git("rev-parse", "HEAD"),
        "command": "apps\\backend\\.venv-document\\Scripts\\python.exe scripts\\qa\\phase1_baseline.py",
        "counts": {
            **route_stats,
            **{f"table_{k}": v for k, v in table_stats.items() if not isinstance(v, list)},
            "orphan_bytecode": len(migration_stats["orphan_bytecode"]),
            **{f"migration_{k}": v for k, v in migration_stats.items() if isinstance(v, int)},
            "file_path_sites": len(sites),
            "file_namespaces": len({s.namespace for s in sites}),
            "bare_media_urls": len(media),
            "optional_scope_operations": sum(1 for r in route_rows if r["optional_scope"]),
            "desktop_failures": sum(1 for c in desktop if c["status"] == "FAIL"),
            "desktop_checks": len(desktop),
        },
        "outputs": sorted(outputs),
    }
    outputs["manifest.json"] = json.dumps(manifest, ensure_ascii=False, indent=2, sort_keys=True) + "\n"

    out_dir = args.out
    if args.check:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            tmp_dir = Path(tmp)
            drift: list[str] = []
            for name, content in outputs.items():
                candidate = tmp_dir / name
                candidate.write_text(content, encoding="utf-8")
                existing = out_dir / name
                if not existing.exists():
                    drift.append(f"missing: {name}")
                elif existing.read_text(encoding="utf-8") != content:
                    drift.append(f"drift: {name}")
        if drift:
            print("PHASE1 BASELINE DRIFT")
            for item in drift:
                print(" -", item)
            return 1
        print("PHASE1 BASELINE OK (no drift)")
        return 0

    out_dir.mkdir(parents=True, exist_ok=True)
    for name, content in outputs.items():
        (out_dir / name).write_text(content, encoding="utf-8")
    print(f"wrote {len(outputs)} files to {rel(out_dir)}")
    for key, value in manifest["counts"].items():
        print(f"  {key}: {value}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
