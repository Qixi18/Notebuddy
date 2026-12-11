import type { VineCourseGeometry } from '../src/features/tree/TreeVines'

export function vineTestCourse(notebookId: string, x: number, y: number): VineCourseGeometry {
  return { x, y, branches: new Map([[notebookId, { x: 0, y: 0 }]]) }
}
