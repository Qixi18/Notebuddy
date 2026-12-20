import { afterEach, expect, test } from 'vitest'
import { setExpectedUserId } from '../src/api/http'
import { readRecentNotebooks, recordRecentNotebook } from '../src/features/workspace/recentNotebooks'
afterEach(() => { localStorage.clear(); setExpectedUserId(undefined) })
test('最近记录按账户隔离并对笔记去重', () => {
  setExpectedUserId('a'); recordRecentNotebook('one','c'); recordRecentNotebook('two'); recordRecentNotebook('one','c')
  expect(readRecentNotebooks().map(n => n.notebookId)).toEqual(['one','two'])
  setExpectedUserId('b'); expect(readRecentNotebooks()).toEqual([])
  setExpectedUserId(undefined); recordRecentNotebook('guest'); expect(readRecentNotebooks()).toEqual([])
})
test('损坏的记录安全降级', () => {
  setExpectedUserId('a'); localStorage.setItem('notebuddy.recent.a','{')
  expect(readRecentNotebooks()).toEqual([])
  recordRecentNotebook('one'); expect(readRecentNotebooks()).toHaveLength(1)
})
