import { getExpectedUserId } from '../../api/http'
import type { CourseTree } from '../../types'
import type { ForestCourse, NotebookRelation } from './types'

type ForestOwnerCache = {
  courses?: ForestCourse[]
  trees: Record<string, CourseTree>
  relations?: NotebookRelation[]
}

const caches = new Map<string, ForestOwnerCache>()

function enabled(): boolean {
  const env = import.meta.env as { MODE?: string; VITEST?: unknown } | undefined
  return env?.MODE !== 'test' && !env?.VITEST
}

function ownerBucket(): ForestOwnerCache | null {
  if (!enabled()) return null
  const key = getExpectedUserId()
  if (!key) return null
  let bucket = caches.get(key)
  if (!bucket) {
    bucket = { trees: {} }
    caches.set(key, bucket)
  }
  return bucket
}

export function readCachedForestCourses(): ForestCourse[] | undefined {
  return ownerBucket()?.courses
}

export function writeCachedForestCourses(courses: ForestCourse[]): void {
  const bucket = ownerBucket()
  if (bucket) bucket.courses = courses
}

export function readCachedCourseTrees(): Record<string, CourseTree> {
  const bucket = ownerBucket()
  return bucket ? { ...bucket.trees } : {}
}

export function writeCachedCourseTree(courseId: string, tree: CourseTree): void {
  const bucket = ownerBucket()
  if (bucket) bucket.trees[courseId] = tree
}

export function readCachedForestRelations(): NotebookRelation[] | undefined {
  return ownerBucket()?.relations
}

export function writeCachedForestRelations(relations: NotebookRelation[]): void {
  const bucket = ownerBucket()
  if (bucket) bucket.relations = relations
}
