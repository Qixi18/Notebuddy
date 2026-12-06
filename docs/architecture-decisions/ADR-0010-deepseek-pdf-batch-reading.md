# ADR-0010　DeepSeek 批量读取 PDF

> 此试点已由 [ADR-0011](ADR-0011-deepseek-original-file-reading.md) 的原文件直读方案替代。以下为历史记录。

**状态**　Proposed，待协作者技术审查。

本记录描述历史试点。当前分支的新上传默认采用原文件直读，PDF 批读入口已从新快照构建中移除。历史快照的执行代码用于续跑和兼容。[ADR-0011](ADR-0011-deepseek-original-file-reading.md)

## 现状与决定

`hybrid.py` 对可靠 PDF 页保留本地正文，对可疑页尝试 MinerU 或由主模型逐页识别。本次为官方 `deepseek-flash` 的 AI 增强 PDF 增加可关闭的试点。可靠文字与空白页仍在本地判定。缺少正文的扫描页分组调用 DeepSeek 独立 OCR，明确存在公式、图表等视觉风险的页面以及 OCR 未读全的页面使用原图。视觉路径允许在一次请求中发多张原图，并按输入原页标记分别验证输出和回退。

## 边界与回滚

Document Processing 通过独立适配器访问 DeepSeek OCR，复用现有 Asset、ParseRun、ProcessingStep、用量表和生成 Worker。OCR 按页记录用量，已提交且远端结果未知的请求不自动重复。页号始终由后端根据子 PDF 的页序映射至原页，OCR 检查点复用时重建 ParseRun 内来源 ID。公开路由、DocumentIR 格式、生成输入及正文 revision/CAS 写入契约延续现状，无数据库迁移。

`NOTEBOOK_DEEPSEEK_PDF_BATCH_ENABLED` 默认关闭。开关开启并满足官方连接条件时，新 AI 增强快照记录试点策略。旧快照保持原策略。关停阻止新批量请求，已验证的页结果可继续使用，剩余页面回到现有混合读取。网页、录音和 Files 文件预览另行评估。

## 验证

使用合成 PDF 和模拟供应商验证原页映射、截断、取消、恢复、跨资源隔离、账本及正文回归。真实费用、准确率、吞吐和队列延迟通过另行授权的对照试点验证。实施细节见 [执行方案](../superpowers/plans/2026-11-24-deepseek-document-processing.md)。
