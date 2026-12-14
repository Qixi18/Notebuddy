import type { TreeRelation } from '../forest/types'
import { compareRelationImportance } from '../forest/relationPresentation'

export type VineGroup = {
  id: string
  courses: [string, string]
  notebooks: [string, string]
  relations: TreeRelation[]
}

/** A stem has exactly one owning Notebook on each course tree. */
export function groupForestVines(relations: TreeRelation[]): VineGroup[] {
  const groups = new Map<string, VineGroup>()
  const seen = new Set<string>()
  for (const relation of [...relations].sort(compareRelationImportance)) {
    const { source_course_id, target_course_id, source_notebook_id, target_notebook_id } = relation
    if (seen.has(relation.id) || relation.status !== 'confirmed' || relation.stale || source_course_id === target_course_id
      || !source_notebook_id || !target_notebook_id) continue
    seen.add(relation.id)
    const forward = source_course_id.localeCompare(target_course_id) < 0
    const courses: VineGroup['courses'] = forward ? [source_course_id, target_course_id] : [target_course_id, source_course_id]
    const notebooks: VineGroup['notebooks'] = forward ? [source_notebook_id, target_notebook_id] : [target_notebook_id, source_notebook_id]
    const id = JSON.stringify([courses, notebooks])
    const group = groups.get(id) ?? { id, courses, notebooks, relations: [] }
    group.relations.push(relation)
    groups.set(id, group)
  }
  return [...groups.values()].sort((a, b) => a.id.localeCompare(b.id))
}

export type VineLink = { branchId: string; records: TreeRelation[] }
type VineRoute = { id: string; group: VineGroup; order: number; links: VineLink[]; allLinks: VineLink[] }

const SINGLE_STEM_LIMIT = 6
const VISIBLE_LINK_LIMIT = 8

const compareLinks = (a: VineLink, b: VineLink) => compareRelationImportance(a.records[0], b.records[0])

function branchLinks(group: VineGroup): VineLink[] {
  const links = new Map<string, VineLink>()
  for (const row of group.relations) {
    const ends = [row.source_block_id, row.target_block_id]
    if (row.source_course_id !== group.courses[0]) ends.reverse()
    const key = JSON.stringify(ends)
    const link = links.get(key)
    if (link) link.records.push(row)
    else links.set(key, { branchId: group.id, records: [row] })
  }
  return [...links.values()]
}

/** Allocate one leaf per pair of knowledge points and up to two physical routes per course pair. */
export function selectVineGroups(
  groups: VineGroup[], availableAnchors: ReadonlySet<string>, locatedRelationId?: string,
  canSplit: (first: VineGroup, second: VineGroup) => boolean = () => true,
): VineRoute[] {
  const pairs = new Map<string, VineGroup[]>()
  for (const group of groups) {
    const key = JSON.stringify(group.courses)
    const pair = pairs.get(key)
    if (pair) pair.push(group)
    else pairs.set(key, [group])
  }
  return [...pairs.values()].flatMap(pair => {
    const ranked = pair.map(group => ({ group, links: branchLinks(group) }))
      .sort((a, b) => b.links.length - a.links.length || a.group.id.localeCompare(b.group.id))
    const allLinks = ranked.flatMap(item => item.links).sort(compareLinks)
    const anchors = ranked.filter(item => availableAnchors.has(item.group.id)).map(item => item.group)
    const [primary] = anchors
    if (!primary) return []
    const located = locatedRelationId ? allLinks.find(link => link.records.some(row => row.id === locatedRelationId)) : undefined
    const locatedAnchor = anchors.find(group => group.id === located?.branchId)
    const ordered = locatedAnchor && located ? [located, ...allLinks.filter(link => link !== located)] : allLinks
    const links = ordered.slice(0, VISIBLE_LINK_LIMIT)
    const candidates = locatedAnchor && locatedAnchor !== primary ? [locatedAnchor] : anchors.slice(1)
    const secondAnchor = links.length > SINGLE_STEM_LIMIT
      ? candidates.find(candidate => canSplit(primary, candidate))
      : undefined
    if (!secondAnchor) {
      const group = locatedAnchor ?? primary
      return [{ id: group.id, group, order: 0, links: links.sort(compareLinks), allLinks }]
    }
    const first: VineRoute = { id: primary.id, group: primary, order: 0, links: [], allLinks }
    const second: VineRoute = { id: secondAnchor.id, group: secondAnchor, order: 1, links: [], allLinks }
    const firstCapacity = Math.ceil(links.length / 2)
    const secondCapacity = links.length - firstCapacity
    // Reserve the exact branch for explicit location even if its normal leaf is on the other route.
    for (const link of links) {
      const belongsToSecond = link.branchId === secondAnchor.id
      const useSecond = first.links.length === firstCapacity || (belongsToSecond && second.links.length < secondCapacity)
      ;(useSecond ? second : first).links.push(link)
    }
    first.links.sort(compareLinks)
    second.links.sort(compareLinks)
    return [first, second]
  })
}
