"""User-visible progress derived from durable parsing and generation jobs."""

_ASSET_JOB_STAGES = {
    "pending": ("等待处理", 0),
    "completed": ("资料处理完成", 100),
    "completed_with_warnings": ("处理完成（有提醒）", 100),
    "failed": ("资料处理失败", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}
_ASSET_PROCESSING_LABELS = {"parse": "正在解析资料", "ai_read": "AI 正在读取资料"}
_GENERATION_JOB_STAGES = {
    "pending": ("等待生成", 0),
    "processing": ("正在生成笔记", None),
    "completed": ("笔记生成完成", 100),
    "failed": ("笔记生成失败", None),
    "conflict": ("笔记已更新，等待重新生成", None),
    "cancel_requested": ("正在取消", None),
    "cancelled": ("已取消", None),
}


def asset_job_progress(
    status: str, phase: str, completed_pages: int, total_pages: int,
) -> tuple[str | None, int | None]:
    if status != "processing":
        return _ASSET_JOB_STAGES.get(status, (None, None))
    label = _ASSET_PROCESSING_LABELS.get(phase, "正在处理资料")
    percent = min(99, max(0, completed_pages * 100 // total_pages)) if total_pages > 0 else None
    return label, percent


def generation_job_progress(status: str) -> tuple[str | None, int | None]:
    return _GENERATION_JOB_STAGES.get(status, (None, None))
