import { describe, expect, test } from 'vitest'
import { CURRENT_SCHEMA_VERSION, decodeCanvas, encodeCanvasData, validateCanvas } from '../src/features/ai-canvas/domain/codec'
import { createBrokenLinksCanvas, createMultiRootCanvas, createSmallV1Canvas } from './fixtures/ai-canvas/fixtures'

describe('ai-canvas domain/codec', () => {
  test('decodes v1 canvas with deterministic message IDs and preserves all fields across roundtrip', () => {
    const v1 = createSmallV1Canvas()
    const decoded = decodeCanvas(v1 as unknown as Record<string, unknown>, {
      id: v1.id,
      title: v1.title,
      revision: 3,
    })
    expect(decoded.revision).toBe(3)
    expect(decoded.nodes['root'].role).toBe('material')
    expect(decoded.nodes['n-def'].role).toBe('topic')
    expect(decoded.chats['n-def'][0].id).toBe(`legacy-${v1.id}-n-def-0`)
    expect(decoded.chats['n-def'][1].id).toBe(`legacy-${v1.id}-n-def-1`)
    expect(decoded.note).toBe(v1.note)
    expect(decoded.mindmap?.nodes).toHaveLength(2)

    decoded.nodes['n-def'].display = 'compact'
    decoded.nodes['n-def'].collapsed = true
    const encoded = encodeCanvasData(decoded)
    expect(encoded.schemaVersion).toBe(CURRENT_SCHEMA_VERSION)
    const redecoded = decodeCanvas(encoded, { id: decoded.id, title: decoded.title, revision: 4 })
    expect(redecoded.nodes['n-def'].display).toBe('compact')
    expect(redecoded.nodes['n-def'].collapsed).toBe(true)
    expect(redecoded.chats['n-def'][0].id).toBe(decoded.chats['n-def'][0].id)
    expect(redecoded.mindmap?.edges).toHaveLength(1)
  })

  test('marks future schemaVersion as read-only without downgrading', () => {
    const future = decodeCanvas({
      id: 'future-1',
      title: '未来版本画布',
      schemaVersion: 99,
      nodes: {},
      chats: {},
      view: { x: 0, y: 0, scale: 1 },
    })
    expect(future.readOnlyReason).toBeTruthy()
    expect(future.schemaVersion).toBe(99)
  })

  test('handles broken links, NaN coordinates, duplicate children and cycles safely', () => {
    const broken = createBrokenLinksCanvas()
    const report = validateCanvas(broken)
    expect(report.orphanIds).toContain('orphan')
    expect(report.invalidCoordIds).toContain('orphan')
    expect(report.duplicateChildParents).toContain('orphan')
    expect(report.cycleIds).toEqual(expect.arrayContaining(['cyc-a', 'cyc-b']))

    const decoded = decodeCanvas(broken as unknown as Record<string, unknown>)
    expect(decoded.nodes['orphan'].parent).toBeNull()
    expect(Number.isFinite(decoded.nodes['orphan'].x)).toBe(true)
    expect(decoded.nodes['orphan'].children).toEqual(['dup-child'])
    expect(decoded.readOnlyReason).toBeTruthy()
  })

  test('normalizes transient streaming messages on decode and strips streaming on encode', () => {
    const c = createMultiRootCanvas()
    c.chats['a1'] = [{ who: 'ai', text: '正在生成中...', streaming: true }]
    const decoded = decodeCanvas(c as unknown as Record<string, unknown>)
    expect(decoded.chats['a1'][0].streaming).toBe(false)
    expect(decoded.chats['a1'][0].status).toBe('stopped')

    decoded.chats['a1'][0].streaming = true
    const encoded = encodeCanvasData(decoded)
    const encodedMsg = (encoded.chats as Record<string, Array<{ streaming?: boolean; status?: string }>>)['a1'][0]
    expect(encodedMsg.streaming).toBeUndefined()
    expect(encodedMsg.status).toBe('stopped')
  })
})
