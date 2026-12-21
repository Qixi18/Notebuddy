/**
 * 批次 04 + 视觉规范 1：底部居中浮动胶囊控制条（Canvas Dock）。
 * 参考 Langflow CanvasControls 与 tldraw 紧凑工具条，收敛高频画布操作。
 */
import { memo } from 'react'
import {
  IconCompact,
  IconHand,
  IconLayout,
  IconMap,
  IconMaximize,
  IconMinus,
  IconPlus,
  IconRedo,
  IconSearch,
  IconSelectBox,
  IconUndo,
} from '../components/Icons'

interface CanvasDockProps {
  scale: number
  canUndo: boolean
  canRedo: boolean
  allCompact: boolean
  selectMode: boolean
  searchOpen: boolean
  minimapOpen: boolean
  selectedCount: number
  onUndo: () => void
  onRedo: () => void
  onToggleSelectMode: () => void
  onZoomOut: () => void
  onZoomReset: () => void
  onZoomIn: () => void
  onFitView: () => void
  onAutoLayout: () => void
  onToggleAllCompact: () => void
  onToggleSearch: () => void
  onToggleMinimap: () => void
}

export const CanvasDock = memo(function CanvasDock({
  scale,
  canUndo,
  canRedo,
  allCompact,
  selectMode,
  searchOpen,
  minimapOpen,
  selectedCount,
  onUndo,
  onRedo,
  onToggleSelectMode,
  onZoomOut,
  onZoomReset,
  onZoomIn,
  onFitView,
  onAutoLayout,
  onToggleAllCompact,
  onToggleSearch,
  onToggleMinimap,
}: CanvasDockProps) {
  return (
    <div className="ac-dock" role="toolbar" aria-label="画布控制栏">
      <div className="ac-dock-group">
        <button type="button" className="ac-dock-btn" disabled={!canUndo} onClick={onUndo} title="撤销 (Ctrl+Z)">
          <IconUndo size={15} />
        </button>
        <button type="button" className="ac-dock-btn" disabled={!canRedo} onClick={onRedo} title="重做 (Ctrl+Shift+Z)">
          <IconRedo size={15} />
        </button>
      </div>

      <span className="ac-dock-sep ac-dock-desktop-only" />

      <div className="ac-dock-group ac-dock-desktop-only">
        <button
          type="button"
          className={`ac-dock-btn${!selectMode ? ' is-active' : ''}`}
          onClick={() => selectMode && onToggleSelectMode()}
          title="平移画布（按住 Shift 拖动可临时框选）"
        >
          <IconHand size={15} />
        </button>
        <button
          type="button"
          className={`ac-dock-btn${selectMode ? ' is-active' : ''}`}
          onClick={() => !selectMode && onToggleSelectMode()}
          title="矩形框选多节点（按住 Space 拖动可临时平移）"
        >
          <IconSelectBox size={15} />
        </button>
      </div>

      <span className="ac-dock-sep" />

      <div className="ac-dock-group">
        <button type="button" className="ac-dock-btn" onClick={onZoomOut} title="缩小">
          <IconMinus size={14} />
        </button>
        <button type="button" className="ac-dock-zoom" onClick={onZoomReset} title="点击重置为 100%">
          {Math.round(scale * 100)}%
        </button>
        <button type="button" className="ac-dock-btn" onClick={onZoomIn} title="放大">
          <IconPlus size={14} />
        </button>
        <button type="button" className="ac-dock-btn" onClick={onFitView} title="适应全部节点 (Fit View)">
          <IconMaximize size={14} />
        </button>
      </div>

      <span className="ac-dock-sep" />

      <div className="ac-dock-group">
        <button type="button" className="ac-dock-btn ac-dock-btn--text" onClick={onAutoLayout} title="按父子层级一键整理全部节点（可撤销）">
          <IconLayout size={14} />
          <span>整理</span>
        </button>
        <button
          type="button"
          className={`ac-dock-btn${allCompact ? ' is-active' : ''}`}
          onClick={onToggleAllCompact}
          title={allCompact ? '展开全部卡片摘要' : '收起全部卡片为紧凑态（不移位）'}
        >
          <IconCompact size={15} />
        </button>
        <button
          type="button"
          className={`ac-dock-btn${searchOpen ? ' is-active' : ''}`}
          onClick={onToggleSearch}
          title="查找节点或对话 (Ctrl+F)"
        >
          <IconSearch size={14} />
        </button>
        <button
          type="button"
          className={`ac-dock-btn ac-dock-desktop-only${minimapOpen ? ' is-active' : ''}`}
          onClick={onToggleMinimap}
          title={minimapOpen ? '收起小地图' : '显示小地图'}
        >
          <IconMap size={14} />
        </button>
      </div>

      {selectedCount > 1 && (
        <>
          <span className="ac-dock-sep" />
          <span className="ac-dock-sel-badge">已选 {selectedCount} 项</span>
        </>
      )}
    </div>
  )
})
