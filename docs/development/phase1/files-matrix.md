# 第一阶段 · 文件归属矩阵

> 命名空间与生产位置由 `scripts/qa/phase1_baseline.py` 扫描得到；
> 「归属对象 / 现有清理机制」为人工判定列，依据见下方证据行。

## 命名空间总览

| 命名空间 | 生产点 | 归属对象 | 现有清理机制 | 有 owner 分区 |
| --- | ---: | --- | --- | --- |
| `assets/<shard>/` | 1 | Asset（图片资产，独立于 originals） | notes/assets.py:228-239 置 delete_pending 后 unlink | 否 |
| `backups/` | 1 | 全局运维产物（.notebuddy.zip / env-*.bak） | backup.py:60/74/100 显式 unlink；无 owner 概念 | 否 |
| `derived/figures/` | 4 | DocumentIR 图块（指向 Asset） | 随 Asset/ParseRun 删除；无独立 owner 分区 | 否 |
| `derived/pages/` | 1 | Asset + ParseRun 派生缓存 | 随 Asset 删除；无独立 sweep（可重建） | 否 |
| `logs/ \| worker.lock` | 1 | 全局进程产物 | 不随业务删除 | 否 |
| `notebook-attachments/` | 4 | 旧版附件目录（NotebookAttachment 兼容路径） | notes/attachments.py:229/381 两个 prune 函数 | 否 |
| `notebook-covers/` | 1 | NotebookCoverAsset | 随 Notebook 软删/清理由 notes/attachments.py 扫描 | 否 |
| `notebooks/<id>/images/` | 10 | Notebook 附件（NotebookAsset） | notes/attachments.py:284 prune_deleted_notebook_directories | 否 |
| `originals/` | 16 | Material（经 Asset.storage_key） | 无按 owner 清理；Asset.state=delete_pending 由 notes/assets.py:213-245 与 workers/runner.py 清理 | 否 |
| `staging/` | 5 | 上传暂存（未落库） | uploads.py:249-258 原子换入；runner 周期清理残留 | 否 |

## 生产点证据

### `assets/<shard>/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/services/image_assets.py:143` | `storage_key = f"assets/{asset_id[:2]}/{asset_id}{extension}"` |

### `backups/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/core/config.py:61` | `return self.data_dir / "backups"` |

### `derived/figures/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/document_processing/adapters/image.py:45` | `key = f"derived/figures/{context.asset_id}/{context.parse_run_id}/original-{digest}{extension}"` |
| `apps/backend/app/document_processing/adapters/mineru.py:550` | `key = f"derived/figures/{asset_id}/{run_id}/{digest}{suffix}"` |
| `apps/backend/app/document_processing/service.py:517` | `key = f"derived/figures/{asset_id}/{run_id}/p{page_number}-{digest}{suffix.lower()}"` |
| `apps/backend/app/generation/figures.py:67` | `prefix = f"derived/figures/{run.asset_id}/{run.id}/"` |

### `derived/pages/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/document_processing/service.py:500` | `key = f"derived/pages/{asset_id}/{run_id}/p{page_number}.png"` |

### `logs/ | worker.lock`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/workers/runner.py:230` | `with exclusive_runner_lock(settings.data_dir / "worker.lock"):` |

### `notebook-attachments/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/notes/attachments.py:222` | `legacy_base = (settings.data_dir / "notebook-attachments").resolve()` |
| `apps/backend/app/notes/attachments.py:287` | `base = (settings.data_dir / "notebook-attachments").resolve()` |
| `apps/backend/app/notes/attachments.py:304` | `prefix = f"notebook-attachments/{directory.name}/"` |
| `apps/backend/app/notes/attachments.py:384` | `base = (settings.data_dir / "notebook-attachments").resolve()` |

### `notebook-covers/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/services/notebook_resources.py:217` | `storage_key=f"notebook-covers/{notebook_id}/{asset_id}{extension}", byte_size=len(data),` |

### `notebooks/<id>/images/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/generation/figures.py:95` | `created.append(settings.data_dir / "notebooks" / notebook_id / "images" /` |
| `apps/backend/app/notes/attachments.py:145` | `return settings.data_dir / "notebooks" / notebook_id / "images"` |
| `apps/backend/app/notes/attachments.py:166` | `base = (settings.data_dir / "notebooks").resolve()` |
| `apps/backend/app/notes/attachments.py:191` | `storage_key=f"notebooks/{notebook_id}/images/{stored_name}",` |
| `apps/backend/app/notes/attachments.py:216` | `base = (settings.data_dir / "notebooks").resolve()` |
| `apps/backend/app/notes/attachments.py:331` | `notebooks_root = (settings.data_dir / "notebooks").resolve()` |
| `apps/backend/app/notes/attachments.py:353` | `prefix = f"notebooks/{notebook_dir.name}/images/"` |
| `apps/backend/app/notes/attachments.py:409` | `notebooks_root = (settings.data_dir / "notebooks").resolve()` |
| `apps/backend/app/services/notebook_resources.py:116` | `storage_key = f"notebooks/{notebook_id}/images/{inline_id}{extension}"` |
| `apps/backend/app/services/notebook_resources.py:118` | `base = (settings.data_dir / "notebooks" / notebook_id / "images").resolve()` |

### `originals/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/core/config.py:53` | `return self.data_dir / "originals"` |
| `apps/backend/app/db/checkpoint.py:80` | `originals = destination / "originals"` |
| `apps/backend/app/db/checkpoint.py:99` | `source = data_dir / "originals" / name` |
| `apps/backend/app/db/checkpoint.py:168` | `path = checkpoint / "originals" / name` |
| `apps/backend/app/db/checkpoint.py:174` | `if (checkpoint / "originals" / name).exists():` |
| `apps/backend/app/db/checkpoint.py:202` | `shutil.copytree(checkpoint / "originals", destination / "originals", dirs_exist_ok=True)` |
| `apps/backend/app/migration/document_backfill.py:51` | `Asset.storage_key == f"originals/{material.stored_filename}",` |
| `apps/backend/app/services/backup.py:139` | `originals_dir = data_dir / "originals"` |
| `apps/backend/app/services/backup.py:174` | `archive.write(originals_dir / entry["name"], f"originals/{entry['name']}")` |
| `apps/backend/app/services/backup.py:228` | `originals_dir = database.parent / "originals"` |
| `apps/backend/app/services/backup.py:283` | `archive_names = {name.removeprefix("originals/") for name in names if name.startswith("originals/") and not name.endswith("/")}` |
| `apps/backend/app/services/backup.py:287` | `member = f"originals/{entry['name']}"` |
| `apps/backend/app/services/backup.py:372` | `(destination / "originals").mkdir()` |
| `apps/backend/app/services/backup.py:374` | `if info.filename.startswith("originals/") and not info.is_dir():` |
| `apps/backend/app/services/uploads.py:298` | `storage_key = f"originals/{destination.name}"` |
| `apps/backend/app/workers/material_worker.py:147` | `Asset.storage_key == f"originals/{material.stored_filename}",` |

### `staging/`

| 位置 | 代码 |
| --- | --- |
| `apps/backend/app/services/image_assets.py:48` | `staging = _safe_path(f"staging/{asset_id}.upload")` |
| `apps/backend/app/services/image_assets.py:65` | `staging = _safe_path(f"staging/{asset.id}.upload")` |
| `apps/backend/app/services/uploads.py:147` | `stage = _safe_data_path(f"staging/{asset.id}.upload")` |
| `apps/backend/app/services/uploads.py:258` | `with NamedTemporaryFile(dir=settings.data_dir / "staging", prefix="upload-", suffix=".tmp", delete=False) as output:` |
| `apps/backend/app/services/uploads.py:293` | `staging_path = settings.data_dir / "staging" / f"{material_id}.upload"` |

