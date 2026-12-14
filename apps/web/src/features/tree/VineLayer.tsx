import { memo, useCallback, useEffect, useId, useMemo, useRef, useSyncExternalStore } from 'react';
import type { FocusEvent, PointerEvent, KeyboardEvent } from 'react';
import { buildVines, resolveVineLod, stableHash, vinePoint } from './vineGeometry';
import type { VineInput, RelationLeaf, VineGeometry, Point, VineExclusionZone } from './vineGeometry';
import { growthLedger, treeGrowthEnabled } from './growth/ledger';
import { useGrowthBlocked } from './growth/useGrowthPlayback';
import { playVineGrowth } from './growth/paint';
import { growthVisible } from './growth/visibility';
import { playVineFlow, type VineFlow } from './motion/vineFlow';
import { attachVinePointerBreeze } from './motion/vinePointerBreeze';

/** Layer is an SVG child. Parent owns camera transform, panel, tooltip and note routing. */
export type VineLayerProps = {
  groups: VineInput[];
  flowByRelation?: ReadonlyMap<string, VineFlow>;
  leafIdByRecord?: ReadonlyMap<string, string>;
  /** Actual CSS pixels per world unit, including all ancestor transforms. */
  screenScale: number;
  selectedRelationId?: string;
  selectedGroupId?: string;
  locatedRelationId?: string;
  onRelation: (relationId: string) => void;
  onGroup: (groupId: string) => void;
  relationLabel?: (relationId: string) => string;
  groupLabel?: (groupId: string) => string;
  groupMembers?: (groupId: string) => string;
  previewId?: string;
  previewItemId?: string;
  onLocatedRoute?: (relationId: string, points: Point[]) => void;
  leafExclusions?: VineExclusionZone[];
  stemHitWidth?: number;
  onPreview?: (item: { kind: 'relation' | 'group'; id: string; target: SVGGraphicsElement; pointer?: Point } | null) => void;
};

const VINE_ART = '/assets/forest/painted-vine.webp';
const LEAF_CROPS = [
  { x: 327, y: 148, width: 155, height: 214, root: [466, 354], rotation: 26, scale: .228 },
  { x: 690, y: 374, width: 190, height: 175, root: [700, 398], rotation: -130, scale: .218 },
  { x: 1328, y: 57, width: 206, height: 224, root: [1357, 271], rotation: -38, scale: .2 },
  { x: 1753, y: 464, width: 137, height: 187, root: [1777, 469], rotation: -152, scale: .25 },
];

function VineDefinitions({ textureId }: { textureId: string }) {
  return <defs>
    <pattern id={textureId} patternUnits="userSpaceOnUse" width="54" height="16">
      <svg width="54" height="16" viewBox="1004 285 96 13" preserveAspectRatio="none" overflow="hidden">
        <image href={VINE_ART} width="2172" height="724" />
      </svg>
    </pattern>
  </defs>;
}

function VineLeafPaint({ leaf, groupId }: { leaf: RelationLeaf; groupId: string }) {
  const { x, y, width, height, root, rotation, scale } = LEAF_CROPS[leaf.variant];
  return <g transform={leaf.transform} pointerEvents="none" aria-hidden="true">
    <g data-growth-relation-leaf={leaf.relationId} data-growth-vine-group={groupId} data-growth-vine-t={leaf.t} data-growth-origin="0px 0px">
      <g className="vine-leaf-breeze" style={{ animationDelay: `${leaf.t * 2.8 - 4 - stableHash(groupId) % 5}s` }}>
        <g className="vine-leaf-art" transform={`rotate(${rotation}) scale(${scale}) translate(${-root[0]},${-root[1]})`}>
          <svg x={x} y={y} width={width} height={height} viewBox={`${x} ${y} ${width} ${height}`} overflow="hidden">
            <image href={VINE_ART} width="2172" height="724" />
          </svg>
        </g>
      </g>
    </g>
  </g>;
}

function VineStemPaint({ vine, textureId, details }: { vine: VineGeometry; textureId: string; details: boolean }) {
  return <g pointerEvents="none" aria-hidden="true">
    <g data-growth-vine-group={vine.id} data-growth-vine-path={vine.centerline}>
      <path className="vine-outline" d={vine.outline} />
      <path className="vine-texture" d={vine.outline} fill={`url(#${textureId})`} />
      {details && <path className="vine-grain" d={vine.grain[0]} />}
    </g>
    {details && vine.tendrils.map((d,i) => <path className="vine-tendril" data-growth-vine-tendril="true" data-growth-vine-group={vine.id} d={d} key={`tendril-${i}`} />)}
  </g>;
}

export const VineLayer = memo(function VineLayer({
  groups, flowByRelation, leafIdByRecord, screenScale, selectedRelationId, selectedGroupId, locatedRelationId,
  onRelation, onGroup, onPreview, relationLabel, groupLabel, groupMembers, previewId, previewItemId, onLocatedRoute, leafExclusions, stemHitWidth = 44
}: VineLayerProps) {
  const root = useRef<SVGGElement>(null);
  const activePlayback = useRef<(() => void) | null>(null);
  const activeFlows = useRef<{ id: string; playback: ReturnType<typeof playVineFlow> }[]>([]);
  const animatedStems = useRef(new Set<string>());
  const blocked = useGrowthBlocked();
  const ledgerVersion = useSyncExternalStore(growthLedger.subscribe, growthLedger.snapshot, () => 0);
  const growthEnabled = treeGrowthEnabled(import.meta.env.VITE_TREE_GROWTH_ENABLED);
  const textureId = `nb-vine-paint-${useId().replace(/:/g, '')}`;
  const vines = useMemo(() => {
    const populated=groups.filter(g=>g.relationIds.length>0);
    const ids=populated.flatMap(g=>g.relationIds);
    if(new Set(ids).size!==ids.length) throw new Error('A relationship must belong to exactly one vine.');
    return buildVines(populated, leafExclusions);
  }, [groups, leafExclusions]);
  const lod = useMemo(() => resolveVineLod(vines, screenScale, leafExclusions), [vines,screenScale,leafExclusions]);
  useEffect(() => {
    if (root.current) return attachVinePointerBreeze(root.current);
  }, [vines]);
  const locatedVine = useMemo(() => locatedRelationId ? vines.find(vine => vine.leaves.some(leaf => leaf.relationId === locatedRelationId)) : undefined, [vines, locatedRelationId]);
  const motionLayoutKey = useMemo(() => JSON.stringify([screenScale,
    vines.map(vine => [vine.id, vine.centerline, vine.leaves.map(leaf => [leaf.relationId, leaf.transform])]),
    flowByRelation ? [...flowByRelation] : [],
  ]), [vines, screenScale, flowByRelation]);
  const stopFlows = useCallback(() => {
    for (const flow of activeFlows.current) flow.playback.finish();
    activeFlows.current = [];
  }, []);
  const flow = useCallback((vine: VineGeometry, id: string, delay = 0, append = false) => {
    const element = root.current;
    if (!growthEnabled || blocked || !element || !growthVisible(element)) return;
    const matching = activeFlows.current.find(active => active.id === id);
    if (!append) {
      for (const active of activeFlows.current) if (active !== matching) active.playback.finish();
      activeFlows.current = matching ? [matching] : [];
    }
    if (matching) return;
    const playback = playVineFlow(element, vine, id, { ...(flowByRelation?.get(id) ?? { reverse: false }), screenScale, delay });
    const active = { id, playback };
    activeFlows.current.push(active);
    void playback.finished.then(() => { activeFlows.current = activeFlows.current.filter(candidate => candidate !== active); });
  }, [growthEnabled, blocked, flowByRelation, screenScale, stopFlows]);
  // Transient lights must never retain old coordinates after a layout/zoom change.
  useEffect(() => {
    const stop = () => { activePlayback.current?.(); stopFlows(); };
    if (blocked) stop();
    return stop;
  }, [motionLayoutKey, blocked, stopFlows]);
  useEffect(() => {
    if (!growthEnabled || !root.current || blocked || document.querySelector('[role="dialog"], .modal-backdrop')) return;
    // Consume only after a committed frame: StrictMode may cancel the first setup.
    const frame = requestAnimationFrame(() => {
      const element = root.current;
      if (!element || document.visibilityState === 'hidden' || document.querySelector('[role="dialog"], .modal-backdrop')) return;
      const pending = growthLedger.pending().filter(event => event.kind === 'relation');
      const pendingIds = new Set(pending.map(event => event.id));
      // A baseline relationship means this stem already existed before this update.
      for (const group of groups) if (group.relationIds.some(id => !pendingIds.has(id))) animatedStems.current.add(group.id);
      const visibleIds = new Set(pending.flatMap(event => {
        const displayId = leafIdByRecord?.get(event.id) ?? event.id;
        const leaf = [...element.querySelectorAll<SVGGElement>('[data-growth-relation-leaf]')]
          .find(candidate => candidate.dataset.growthRelationLeaf === displayId);
        const group = groups.find(group => group.relationIds.includes(displayId));
        const stem = group && [...element.querySelectorAll<SVGGElement>('[data-growth-vine-path]')]
          .find(candidate => candidate.dataset.growthVineGroup === group.id);
        return leaf && growthVisible(leaf) || stem && growthVisible(stem) ? [event.id] : [];
      }));
      if (!visibleIds.size) return;
      const stems = new Set(groups.filter(group => group.relationIds.some(id => visibleIds.has(id)) && !animatedStems.current.has(group.id)).slice(0, 2).map(group => group.id));
      const animatedIds = new Set(groups.filter(group => stems.has(group.id) || animatedStems.current.has(group.id))
        .flatMap(group => group.relationIds.filter(id => visibleIds.has(id))));
      for (const id of stems) animatedStems.current.add(id);
      activePlayback.current?.(); stopFlows();
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)');
      const guides = vines.filter(vine => stems.has(vine.id)).map(vine => ({ vine,
        relationId: vine.leaves.find(leaf => animatedIds.has(leaf.relationId))!.relationId,
        options: { ...(flowByRelation?.get(vine.leaves.find(leaf => animatedIds.has(leaf.relationId))!.relationId) ?? { reverse: false }), screenScale },
      }));
      const playback = reduced?.matches ? null : playVineGrowth(element, animatedIds, stems, guides);
      let cancelled = false;
      const finish = () => {
        cancelled = true;
        playback?.finish();
        element.removeEventListener('pointerdown', finish);
        element.removeEventListener('focusin', finish);
        reduced?.removeEventListener?.('change', finish);
        if (activePlayback.current === finish) activePlayback.current = null;
      };
      activePlayback.current = finish;
      element.addEventListener('pointerdown', finish, { once: true });
      element.addEventListener('focusin', finish, { once: true });
      reduced?.addEventListener?.('change', finish);
      void playback?.finished.then(() => {
        if (!cancelled) for (const vine of vines.filter(vine => !stems.has(vine.id) && vine.leaves.some(leaf => animatedIds.has(leaf.relationId))).slice(0, 2)) {
          const id = vine.leaves.find(leaf => animatedIds.has(leaf.relationId))!.relationId;
          flow(vine, id, 0, true);
        }
        finish();
      });
      if (!playback) finish();
      growthLedger.consume(pending.filter(event => event.kind === 'relation' && visibleIds.has(event.id)));
    });
    return () => cancelAnimationFrame(frame);
  }, [ledgerVersion, vines, lod, groups, growthEnabled, blocked, flow, stopFlows, flowByRelation, leafIdByRecord, screenScale]);
  useEffect(() => () => activePlayback.current?.(), []);
  useEffect(() => {
    if (!locatedRelationId || !locatedVine) return;
    onLocatedRoute?.(locatedRelationId, Array.from({ length: 17 }, (_, i) => vinePoint(locatedVine.curves, i / 16)));
  }, [locatedVine, locatedRelationId, onLocatedRoute]);
  const preview = (kind: 'relation'|'group', id: string) => (e: FocusEvent<SVGGElement> | PointerEvent<SVGGElement>) => {
    if ('pointerType' in e && e.pointerType === 'touch') return;
    const target = e.currentTarget.querySelector<SVGCircleElement>('[data-vine-preview-anchor]') ?? e.currentTarget;
    const pointer = kind === 'group' && 'clientX' in e ? { x: e.clientX, y: e.clientY } : undefined;
    onPreview?.({ kind, id, target, pointer });
    // Focus capture has just finished the old native effect; replace its receipt
    // synchronously instead of waiting for the finished promise's microtask.
    if (e.type === 'focus') stopFlows();
    const vine = vines.find(vine => kind === 'group' ? vine.id === id : vine.leaves.some(leaf => leaf.relationId === id));
    if (vine) {
      activePlayback.current?.();
      flow(vine, kind === 'relation' ? id : vine.leaves[0].relationId);
    }
  };
  const activate = (fn: () => void) => (e: KeyboardEvent<SVGGElement>) => {
    if (e.key==='Enter'||e.key===' ') { e.preventDefault();e.stopPropagation();fn(); }
  };
  return <g ref={root} className="nb-vines" data-od-id="grouped-vines">
    {vines.length > 0 && <VineDefinitions textureId={textureId} />}
    {/* All stem hit paths are below all leaf hit paths; no later stem masks a leaf. */}
    <g data-layer="stems">{vines.map(v => <g key={v.id}
      className={`vine-control kt-vine${selectedGroupId===v.id?' is-selected kt-vine-selected':''}`}
      data-vine-members={groupMembers?.(v.id)} data-vine-id={v.id} data-vine-leaf-count={v.leaves.length} data-forest-interactive="true"
      role="button" tabIndex={0} aria-label={groupLabel?.(v.id) || `查看关联组，共 ${v.leaves.length} 条关联`}
      aria-pressed={selectedGroupId===v.id} data-od-id={`vine-${stableHash(v.id)}`}
      aria-describedby={previewItemId===v.id?previewId:undefined}
      onClick={event => { event.stopPropagation();event.currentTarget.focus({ preventScroll: true });onGroup(v.id); }} onKeyDown={activate(() => onGroup(v.id))}
      onFocus={preview('group',v.id)} onPointerEnter={preview('group',v.id)}
      onBlur={() => onPreview?.(null)} onPointerLeave={() => onPreview?.(null)}>
      <title>{groupLabel?.(v.id)}</title>
      <g opacity={v.secondary ? .8 : 1}>
        <VineStemPaint vine={v} textureId={textureId} details={lod.decorations} />
      </g>
      {locatedVine?.id === v.id && <path className="vine-located-route" d={v.centerline} aria-hidden="true" />}
      <path className="vine-focus" d={v.centerline} />
      <path d={v.hit.centerline} fill="none" stroke="transparent" strokeWidth={stemHitWidth/screenScale} strokeLinecap="round" />
    </g>)}</g>
    <g data-layer="relations">{vines.flatMap(v => v.leaves.map(l => ({ l, groupId: v.id }))).map(({ l, groupId }) => {
      const hitRadius = lod.radii.get(l.relationId) ?? l.hit.radius;
      return <g key={l.relationId} className={`vine-leaf${selectedRelationId===l.relationId?' is-selected':''}`}
        role="button" tabIndex={0} aria-label={relationLabel?.(l.relationId) || `查看关联 ${l.relationId}`}
        aria-pressed={selectedRelationId===l.relationId} data-relation-id={l.relationId}
        data-forest-interactive="true" aria-describedby={previewItemId===l.relationId?previewId:undefined}
        data-od-id={`relation-${stableHash(l.relationId)}`}
        onClick={event => { event.stopPropagation();event.currentTarget.focus({ preventScroll: true });onRelation(l.relationId); }} onKeyDown={activate(() => onRelation(l.relationId))}
        onFocus={preview('relation',l.relationId)} onPointerEnter={preview('relation',l.relationId)}
        onBlur={() => onPreview?.(null)} onPointerLeave={() => onPreview?.(null)}>
        <title>{relationLabel?.(l.relationId)}</title>
        <path className="vine-petiole" data-growth-relation-petiole={l.relationId} data-growth-vine-group={groupId} d={l.petiole} pointerEvents="none" />
        <VineLeafPaint leaf={l} groupId={groupId} />
        <circle data-vine-preview-anchor="true" cx={l.center.x} cy={l.center.y} r={hitRadius} fill="transparent" pointerEvents={lod.covered.includes(l.relationId) ? 'none' : undefined} />
        <circle className="relation-leaf-focus" cx={l.center.x} cy={l.center.y} r={hitRadius+2/screenScale} pointerEvents="none" />
      </g>;
    })}</g>
  </g>;
});
