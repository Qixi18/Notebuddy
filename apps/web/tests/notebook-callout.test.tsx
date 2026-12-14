import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import { NotebookEditor } from '../src/features/notebook-editor/NotebookEditor'

it('only marks the generated review warning red and follows title edits', async () => {
  const { container } = render(<NotebookEditor initialContent={{
    type: 'doc',
    content: ['本段待核对', '注意条件', '本段待核对'].map((title, index) => ({
      type: 'callout', attrs: { title, tone: index === 2 ? 'note' : 'warning', blockId: 'card-' + index },
      content: [{ type: 'paragraph' }],
    })),
  }} onChange={vi.fn()} onUploadImage={async () => null} />)
  const titles = await screen.findAllByLabelText('提示标题')
  expect(container.querySelectorAll('[data-review="pending"]')).toHaveLength(1)
  expect(titles[0].closest('[data-review="pending"]')).toBeTruthy()
  fireEvent.change(titles[0], { target: { value: '注意边界条件' } })
  await waitFor(() => expect(container.querySelector('[data-review="pending"]')).toBeNull())
})
