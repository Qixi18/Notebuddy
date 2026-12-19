import { cleanup, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, expect, test, vi } from 'vitest'
import { ApiError, request } from '../src/api/http'
import { UserSystemAdminPage } from '../src/features/auth/UserSystemAdminPage'

vi.mock('../src/api/http', async importOriginal => ({
  ...await importOriginal<typeof import('../src/api/http')>(), request: vi.fn(),
}))
afterEach(() => { cleanup(); vi.resetAllMocks() })

test.each([[403, '权限不足'], [404, '管理功能未启用']] as const)('admin access %i hides policy and queues', async (status, heading) => {
  vi.mocked(request).mockRejectedValue(new ApiError('拒绝访问', status))
  render(<MemoryRouter><UserSystemAdminPage /></MemoryRouter>)
  expect(await screen.findByRole('heading', { name: heading })).toBeTruthy()
  expect(screen.queryByText('账户与 Worker 策略')).toBeNull()
})

test('a read error never exposes an editable fallback policy', async () => {
  vi.mocked(request).mockRejectedValue(new Error('连接中断'))
  render(<MemoryRouter><UserSystemAdminPage /></MemoryRouter>)
  expect(await screen.findByRole('button', { name: '重新读取' })).toBeTruthy()
  expect(screen.queryByText('账户与 Worker 策略')).toBeNull()
  expect(screen.queryByText('正在读取用户系统…')).toBeNull()
})
