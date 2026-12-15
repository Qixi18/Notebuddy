/** NoteBuddy vine geometry. Pure, deterministic, DOM/React-free; world coordinates. */
export type Point = { x: number; y: number };
export type VineExclusionZone = { center: Point; radius: number } | { rect: { x: number; y: number; width: number; height: number } };
export type Cubic = [Point, Point, Point, Point];
export type VineInput = {
  id: string; start: Point; end: Point; order: number; relationIds: string[];
  /** Keep relationship leaves inside the open corridor between tree crowns. */
  leafRange?: [number, number];
  stemHitRange?: [number, number];
  /** Optional world-space departure directions from the actual notebook branches. */
  startTangent?: Point; endTangent?: Point;
  /** An optional clearance waypoint for a third tree in a triangular grove. */
  midpoint?: Point;
  /** Multi-row forests cross the upper root line through a gap beside the lower crown. */
  staggered?: boolean;
  crossing?: Point;
  /** Root beds and course controls are hard no-cross areas for the whole stem. */
  routeExclusions?: VineExclusionZone[];
};
export type RelationLeaf = {
  relationId: string; t: number; base: Point; center: Point; angle: number;
  transform: string;
  petiole: string; variant: number; hit: { center: Point; minScreenSize: 44; radius: number };
};
export type VineGeometry = {
  id: string; order: number; secondary?: boolean; curves: Cubic[]; centerline: string; outline: string;
  grain: string[]; tendrils: string[]; leaves: RelationLeaf[];
  hit: { centerline: string; minScreenWidth: 44; fromT: number; toT: number };
};
const p = (x: number, y: number): Point => ({ x, y });
const add = (a: Point, b: Point) => p(a.x + b.x, a.y + b.y);
const sub = (a: Point, b: Point) => p(a.x - b.x, a.y - b.y);
const mul = (a: Point, n: number) => p(a.x * n, a.y * n);
const mix = (a: Point, b: Point, n: number) => add(mul(a, 1 - n), mul(b, n));
const unit = (a: Point) => mul(a, 1 / (Math.hypot(a.x, a.y) || 1));
const norm = (a: Point) => p(-a.y, a.x);
const fmt = (n: number) => Number(n.toFixed(3));
const xy = (a: Point) => `${fmt(a.x)},${fmt(a.y)}`;
const poly = (a: Point[], close = false) => 'M' + a.map(xy).join(' L') + (close ? ' Z' : '');
export function stableHash(s: string): number {
  let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0;
}
function at(c: Cubic, t: number): Point {
  const u = 1 - t;
  return add(add(mul(c[0], u*u*u), mul(c[1], 3*u*u*t)), add(mul(c[2], 3*u*t*t), mul(c[3], t*t*t)));
}
function tangent(c: Cubic, t: number): Point {
  const u = 1-t;
  return unit(add(add(mul(sub(c[1],c[0]),3*u*u),mul(sub(c[2],c[1]),6*u*t)),mul(sub(c[3],c[2]),3*t*t)));
}
export function vinePoint(curves: Cubic[], t: number): Point {
  const q=Math.max(0,Math.min(1,t))*curves.length,i=Math.min(curves.length-1,Math.floor(q)); return at(curves[i],q-i);
}
function direction(curves: Cubic[], t: number): Point {
  const q=Math.max(0,Math.min(1,t))*curves.length,i=Math.min(curves.length-1,Math.floor(q)); return tangent(curves[i],q-i);
}
const path = (cs: Cubic[]) => 'M'+xy(cs[0][0])+cs.map(c=>' C'+xy(c[1])+' '+xy(c[2])+' '+xy(c[3])).join('');

function hangingArc(a: Point, b: Point, mid: Point): Cubic[] {
  const control = sub(mul(mid, 2), mul(add(a, b), .5));
  return [[a, mix(a, control, 2 / 3), mix(b, control, 2 / 3), b]];
}

function clearCoursePanels(input: VineInput, curves: Cubic[], mid: Point): Cubic[] {
  const contains = (q: Point, r: { x: number; y: number; width: number; height: number }, padding = 0) =>
    q.x >= r.x - padding && q.x <= r.x + r.width + padding && q.y >= r.y - padding && q.y <= r.y + r.height + padding;
  // A graft is authoritative. A mismeasured panel containing it cannot be
  // avoided without detaching that endpoint, so it is not a routing obstacle.
  const panels = (input.routeExclusions ?? []).flatMap(zone => 'rect' in zone ? [zone.rect] : [])
    .filter(r => r.width > 0 && r.height > 0 && !contains(input.start, r) && !contains(input.end, r));
  if (!panels.length) return curves;
  // Reserve tendrils and the 44px middle hit corridor down to interactive zoom.
  // Only the non-interactive graft tips taper their clearance toward the stem.
  const clearance = (t: number) => 8 + 76 * Math.min(1, t / .18, (1 - t) / .18);
  if (!Array.from({ length: 241 }, (_, i) => i / 240).some(t => panels.some(r => contains(vinePoint(curves, t), r, clearance(t))))) return curves;
  const arc = hangingArc(input.start, input.end, mid);
  let upperY = mid.y;
  for (let i = 1; i < 240; i++) {
    const t = i / 240, q = vinePoint(arc, t), padding = clearance(t);
    for (const r of panels) {
      if (q.x < r.x - padding || q.x > r.x + r.width + padding) continue;
      // A quadratic through its midpoint has y(t) = lerp(a,b,t) +
      // 4t(1-t)(mid.y - mean(a.y,b.y)). Solve the upper clearance bound;
      // x is independent of the chosen midpoint height.
      const ceiling = r.y - padding - 8 - input.order * 18;
      const limit = (input.start.y + input.end.y) / 2
        + (ceiling - ((1 - t) * input.start.y + t * input.end.y)) / (4 * t * (1 - t));
      upperY = Math.min(upperY, limit);
    }
  }
  return hangingArc(input.start, input.end, p(mid.x, upperY));
}

function distanceToZone(point: Point, zone: VineExclusionZone): number {
  if ('center' in zone) return Math.hypot(point.x - zone.center.x, point.y - zone.center.y) - zone.radius;
  const { x, y, width, height } = zone.rect;
  return Math.hypot(Math.max(x - point.x, 0, point.x - x - width), Math.max(y - point.y, 0, point.y - y - height));
}

// A fixed seed keeps the low point and the small lift at the grafts stable across redraws.
function vineCurves(input: VineInput, obstacles: VineExclusionZone[]): Cubic[] {
  const { start, end, order, midpoint, crossing } = input;
  if (!input.id || !Number.isInteger(order) || order < 0 || order > 3) throw new RangeError('Invalid vine profile.');
  if (![start.x, start.y, end.x, end.y, midpoint?.x ?? 0, midpoint?.y ?? 0, crossing?.x ?? 0, crossing?.y ?? 0].every(Number.isFinite)) throw new Error('Finite endpoints required.');
  const span = Math.hypot(end.x - start.x, end.y - start.y);
  if (span < 30) throw new RangeError('Vine endpoints need a visible separation.');
  if (midpoint) return clearCoursePanels(input, hangingArc(start, end, midpoint), midpoint);

  const seed = stableHash(input.id);
  const along = unit(sub(end, start));
  const offset = .39 + (seed % 23) / 100;
  const depth = Math.min(span * (.105 + (seed % 9) / 100), 148);
  const lift = Math.min(70, span * .10);
  const reach = Math.min(130, span * .17);
  const shoulder = mul(along, Math.min(145, span * .16));
  const left = add(start, mul(unit(input.startTangent ?? along), reach));
  const right = sub(end, mul(unit(input.endTangent ?? along), reach));
  left.y -= lift * (.4 + (seed % 11) / 10);
  right.y -= lift * (1.3 - (seed % 9) / 10);

  // Prefer a gravity-shaped route. Try a shallower or higher pass around dense crowns.
  let best: Cubic[] = [];
  let bestCost = Infinity;
  const variations = crossing ? [0, 85, -85, 155, -155] : [1, .5, 1.45, -.4, -1.2];
  for (const drop of variations) {
    let candidate: Cubic[];
    if (crossing) {
      const gap = p(crossing.x + drop, crossing.y);
      const turn = p(60, Math.sign(end.y - start.y) * 126);
      const depart = mix(start, gap, .44), arrive = mix(end, gap, .44);
      depart.y = start.y + (start.y < gap.y ? -lift : lift) * .65;
      arrive.y = end.y + (end.y < gap.y ? -lift : lift) * .65;
      candidate = [[start, depart, sub(gap, turn), gap], [gap, add(gap, turn), arrive, end]];
    } else {
      const middle = mix(start, end, offset);
      middle.y += depth * drop;
      candidate = [[start, left, sub(middle, shoulder), middle], [middle, add(middle, shoulder), right, end]];
      // Only a single ground plane has an unbounded clear sky above all panels.
      if (!input.staggered) candidate = clearCoursePanels(input, candidate, middle);
    }
    let cost = crossing ? Math.abs(drop) / 45 : Math.abs(1 - drop) * 3;
    for (let i = 1; i < 40 && cost < bestCost; i++) {
      const point = vinePoint(candidate, i / 40);
      for (const zone of obstacles) {
        if ('rect' in zone) cost += Math.max(0, 58 - distanceToZone(point, zone)) * 4;
        if ('center' in zone && Math.abs(zone.center.x - point.x) < zone.radius + 12) {
          cost += Math.max(0, 12 - distanceToZone(point, zone)) / 30;
        }
      }
    }
    if (cost < bestCost) {
      bestCost = cost;
      best = candidate;
    }
    if (!cost) break;
  }
  return best;
}

function layoutLeaves(input: VineInput, curves: Cubic[], obstacles: VineExclusionZone[], occupied: Point[]) {
  const { relationIds, order } = input;
  const count = relationIds.length;
  const [from, to] = input.leafRange ?? [.15, .85];
  const span = Math.hypot(input.end.x - input.start.x, input.end.y - input.start.y);
  const size = Math.max(.68, Math.min(1, span * (to - from) / (count * 62)));
  const phase = stableHash(input.id) % 2;
  return relationIds.map((relationId, index): RelationLeaf => {
    const seed = stableHash(relationId + ':leaf');
    const leafScale = size * (.84 + (seed % 22) / 100);
    const ideal = from + (to - from) * (index + .5 + ((seed % 9) - 4) * .035) / count;
    const preferredSide = (index + phase + order) % 2 ? 1 : -1;
    const reach = 21 + seed % 14 + (count >= 4 && index % 3 === 1 ? 15 : 0);
    let bestCost = Infinity;
    let best!: { t: number; base: Point; center: Point; angle: number; joint: Point; control: Point };
    // Try both sides and several attachment points before reducing the pointer target.
    for (const shift of [0, -.04, .04, -.09, .09, -.16, .16, -.25, .25, -.34, .34, -.42, .42, -.5, .5, -.6, .6]) {
      const t = ideal + shift;
      if (t < from || t > to) continue;
      const joint = vinePoint(curves, t);
      const tangent = direction(curves, t);
      const normal = norm(tangent);
      for (const side of [preferredSide, -preferredSide]) {
        for (const extension of [0, 25, 53]) {
          const length = (reach + extension) * leafScale;
          const base = add(joint, add(mul(normal, side * length), mul(tangent, 7)));
          const angle = Math.atan2(tangent.y, tangent.x) * 180 / Math.PI
            + (side < 0 ? -32 : 153) + seed % 43 - 21;
          const radians = angle * Math.PI / 180;
          const center = add(base, p(24 * leafScale * Math.sin(radians), -24 * leafScale * Math.cos(radians)));
          let cost = Math.abs(shift) * 65 + (side === preferredSide ? 0 : 4) + extension * .14;
          if (cost >= bestCost) continue;
          for (const zone of obstacles) {
            if ('center' in zone && Math.abs(center.x - zone.center.x) > zone.radius + 46) continue;
            const gap = distanceToZone(center, zone);
            cost += Math.max(0, 46 - gap) + 12 * Math.max(0, 35 - gap);
            if (cost >= bestCost) break;
          }
          if (cost >= bestCost) continue;
          for (const other of occupied) {
            if (Math.abs(center.x - other.x) > 90) continue;
            const gap = Math.hypot(center.x - other.x, center.y - other.y);
            cost += Math.max(0, 90 - gap) * .6 + 10 * Math.max(0, 52 - gap);
          }
          if (cost < bestCost) {
            bestCost = cost;
            const control = add(joint, add(mul(normal, side * length * .63), mul(tangent, -length * .24)));
            best = { t, base, center, angle, joint, control };
          }
        }
      }
      if (bestCost === 0) break;
    }
    const { t, base, center, angle, joint, control } = best;
    occupied.push(center);
    return {
      relationId, t, base, center, angle,
      transform: `translate(${xy(base)}) rotate(${fmt(angle)}) scale(${fmt(leafScale)})`,
      petiole: `M${xy(joint)} Q${xy(control)} ${xy(base)}`, variant: stableHash(relationId) % 4,
      hit: { center, minScreenSize: 44, radius: Math.max(13, 18 * leafScale) },
    };
  });
}

function paintVine(input: VineInput, curves: Cubic[], obstacles: VineExclusionZone[], occupied: Point[]): VineGeometry {
  const { order } = input;
  const secondary = Boolean(order || input.midpoint || (input.staggered && Math.abs(input.end.x - input.start.x) > 1600));
  const weight = (input.relationIds.length < 4 ? .75 : 1) * (secondary ? .77 : 1);
  const radius = (t: number) => weight * (1.2 + 1.85 * Math.pow(Math.sin(Math.PI*t), .58) + .23 * Math.sin(t*17+order));
  const samples=Array.from({length:121},(_,i)=>{const t=i/120;return {q:vinePoint(curves,t),n:norm(direction(curves,t)),r:radius(t)}});
  const edge=(s:number)=>samples.map(v=>add(v.q,mul(v.n,s*v.r)));
  const grain=[-.4,.33].map((offset,j)=>poly(samples.filter((_,i)=>i>3&&i<116).map((v,i)=>add(v.q,mul(v.n,(offset+.07*Math.sin(i*.11+j))*v.r)))));
  const leaves = layoutLeaves(input, curves, obstacles, occupied);
  const tendrils: string[] = [];
  const seed = stableHash(input.id + ':curl');
  for (const t of [.28 + seed % 12 / 100, .74 - seed % 9 / 100, .51]) {
    if (tendrils.length >= (leaves.length < 4 ? 1 : 2)) break;
    const joint = vinePoint(curves, t);
    const tangent = direction(curves, t);
    const normal = norm(tangent);
    const side = (seed + tendrils.length) % 2 ? 1 : -1;
    const tip = add(joint, mul(normal, side * 32));
    if (occupied.some(point => Math.hypot(point.x - tip.x, point.y - tip.y) < 39)
      || obstacles.some(zone => distanceToZone(tip, zone) < 18)) continue;
    const curl = Array.from({ length: 36 }, (_, k) => {
      const s = k / 35, theta = s * Math.PI * 2.3, radius = 14 * (1 - s * .77);
      return add(joint, add(mul(tangent, radius * Math.sin(theta)), mul(normal, side * (s * 30 + radius * (1 - Math.cos(theta))))));
    });
    tendrils.push(poly(curl));
  }
  // Only the open middle segment is a stem target: never cover the tree crown.
  const [fromT,toT]=input.stemHitRange??[.19,.81];
  const hitLine=poly(Array.from({length:61},(_,i)=>vinePoint(curves,fromT+(toT-fromT)*i/60)));
  return {id:input.id,order,secondary,curves,centerline:path(curves),outline:poly([...edge(1),...edge(-1).reverse()],true),grain,tendrils,leaves,
    hit:{centerline:hitLine,minScreenWidth:44,fromT,toT}};
}

// Keep placements in world coordinates so panning, zooming and selecting never reshuffle the foliage.
export function buildVines(inputs: VineInput[], exclusions: VineExclusionZone[] = []): VineGeometry[] {
  const occupied: Point[] = [];
  const stems: VineExclusionZone[][] = [];
  const routes = inputs.map(input => {
    if (new Set(input.relationIds).size !== input.relationIds.length) throw new Error('Relation IDs must be unique within a vine.');
    const zones = input.routeExclusions ?? exclusions;
    // Include the entire lateral route search and the petiole on the outside of a bend.
    const margin = input.crossing ? 400 : 200;
    const left = Math.min(input.start.x, input.end.x, input.crossing?.x ?? Infinity) - margin;
    const right = Math.max(input.start.x, input.end.x, input.crossing?.x ?? -Infinity) + margin;
    const within = (zone: VineExclusionZone) => 'center' in zone
      ? zone.center.x + zone.radius >= left && zone.center.x - zone.radius <= right
      : zone.rect.x + zone.rect.width >= left && zone.rect.x <= right;
    const nearby = zones.filter(within);
    const curves = vineCurves(input, nearby.concat(stems.flatMap(stem => stem.filter(within))));
    const points = Array.from({ length: 25 }, (_, index) => ({ center: vinePoint(curves, index / 24), radius: 9 }));
    stems.push(points);
    return { input, curves, nearby, within };
  });
  return routes.map(({ input, curves, nearby, within }, index) => {
    const obstacles = nearby.concat(stems.flatMap((stem, other) => index === other ? [] : stem.filter(within)));
    return paintVine(input, curves, obstacles, occupied);
  });
}

export function buildVine(input: VineInput): VineGeometry {
  return buildVines([input])[0];
}

/** Prefer a generous hit target where it fits. All leaves are still painted and keyboard accessible. */
export function resolveVineLod(vines: VineGeometry[], scale: number, exclusions: VineExclusionZone[] = []): {
  visible: string[]; hidden: string[]; covered: string[]; radii: Map<string, number>; hitRadius: number; decorations: boolean;
} {
  if (!Number.isFinite(scale) || scale <= 0) throw new RangeError('Positive screen/world scale required.');
  const candidates = vines.flatMap(vine => vine.leaves).sort((a, b) => a.center.x - b.center.x);
  const visible: string[] = [], hidden: string[] = [], covered: string[] = [];
  const hitRadius = Math.max(27, 22 / scale);
  const radii = new Map<string, number>();
  // Split the space between neighbouring leaves. An enlarged hit target must never
  // swallow the centre of a smaller one, even if the larger circle is painted last.
  for (const [index, leaf] of candidates.entries()) {
    const { center, relationId } = leaf;
    let radius = radii.get(relationId) ?? hitRadius;
    for (let i = index + 1; i < candidates.length; i++) {
      const other = candidates[i];
      if (other.center.x - center.x > hitRadius * 2) break;
      const half = Math.hypot(center.x - other.center.x, center.y - other.center.y) / 2;
      radius = Math.min(radius, half);
      radii.set(other.relationId, Math.min(radii.get(other.relationId) ?? hitRadius, half));
    }
    for (const zone of exclusions) {
      if ('center' in zone && Math.abs(zone.center.x - center.x) > zone.radius + radius + 4 / scale) continue;
      const gap = distanceToZone(center, zone);
      if (gap <= 0) {
        covered.push(relationId);
        radius = leaf.hit.radius;
        break;
      }
      radius = Math.min(radius, Math.max(gap / 2, gap - 4 / scale));
    }
    radii.set(relationId, radius);
    if (radius >= hitRadius) visible.push(relationId);
    else hidden.push(relationId);
  }
  return { visible, hidden, covered, radii, hitRadius, decorations: scale >= .35 };
}

export type RelationGroupInput = { id: string; sourceNotebookId: string; targetNotebookId: string };
/** Stable notebook-pair clustering; over-cap notebook groups merge into lane 4 without dropping any ID. */
export function clusterRelations(relations: RelationGroupInput[], maxVines=4): { key: string; relationIds: string[] }[] {
  if(!Number.isInteger(maxVines)||maxVines<1||maxVines>4) throw new RangeError('maxVines must be 1–4.');
  const map=new Map<string,string[]>(),seen=new Set<string>();
  for(const r of relations){if(seen.has(r.id))continue;seen.add(r.id);const key=JSON.stringify([r.sourceNotebookId,r.targetNotebookId]);map.set(key,[...(map.get(key)||[]),r.id]);}
  const groups=[...map.entries()].sort(([a],[b])=>a.localeCompare(b)).map(([key,relationIds])=>({key,relationIds}));
  if(groups.length<=maxVines)return groups;
  return [...groups.slice(0,maxVines-1),{key:'overflow-notebook-pairs',relationIds:groups.slice(maxVines-1).flatMap(g=>g.relationIds)}];
}
