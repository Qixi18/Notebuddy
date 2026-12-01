import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, test } from 'vitest'

import { AssistantThread } from '../src/features/assistant/AssistantThread'
import type { ConversationMessage } from '../src/types'

afterEach(cleanup)

const answer: ConversationMessage = {
  id: 'm1',
  conversation_id: 'c1',
  role: 'assistant',
  content: '这是回答正文。',
  status: 'completed',
  created_at: '2026-10-30T00:00:00Z',
  evidence: [],
  mode: null,
  sources: [],
}

test('答疑回答保留复制入口，移除反馈按钮和反馈原因', () => {
  render(
    <AssistantThread
      ready
      busy={false}
      messages={[answer]}
      conversationId="c1"
      personaName="沃雅妮莎"
      starters={[]}
      onStarter={() => {}}
    />,
  )
  expect(screen.getByRole('button', { name: '复制' })).toBeTruthy()
  expect(screen.queryByRole('button', { name: '有帮助' })).toBeNull()
  expect(screen.queryByRole('button', { name: '需改进' })).toBeNull()
  expect(screen.queryByRole('group', { name: '选择不理想的原因' })).toBeNull()
})
