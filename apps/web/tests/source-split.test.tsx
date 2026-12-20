import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'
import { SourceSplitHandle } from '../src/features/notebook-workspace/SourceSplitHandle'
afterEach(cleanup)
test('分隔线支持键盘调整和重置', () => {
  const { container, unmount } = render(<div><SourceSplitHandle /></div>)
  const handle = screen.getByRole('separator')
  fireEvent.keyDown(handle, {key:'ArrowRight'})
  expect(handle.getAttribute('aria-valuenow')).toBe('52')
  expect(container.firstElementChild?.getAttribute('style')).toContain('52%')
  fireEvent.keyDown(handle, {key:'End'})
  expect(handle.getAttribute('aria-valuenow')).toBe('70')
  fireEvent.doubleClick(handle)
  expect(handle.getAttribute('aria-valuenow')).toBe('50')
  unmount()
})
