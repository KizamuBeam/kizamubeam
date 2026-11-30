// Stage 3 of Issue #449: conservative parametric board-thickness adaptation for imported STEP assemblies.
// Detects orthogonal (90°) contacts between flat plates sharing a common thickness and adjusts:
//   1. Interior rectangular through-slots (tab-and-slot / Zapfenlöcher)
//   2. Edge cross-halving / U-notches (Halbschlitze / Kreuzschlitze)
//   3. Edge finger joints & corner tabs/notches (Fingerzinken / Eckzapfen)
// Oblique contacts, curved joints, non-flat parts, or geometries that would self-intersect are left
// untouched and reported as warnings. Pure TypeScript, zero DOM dependencies.
import ClipperLib from 'clipper-lib';
import type { Node, Pt, SubPath } from '../model';
import { sampleSubPath, v3Cross, v3Dot, v3Norm } from './geom2d';
import type { AnalyzedFlatPart, ImportedFlatModel, PartAdaptReport, ThicknessRefMode, Vec3Tuple } from './types';

const SCALE = 1000;
const ORTHO_TOL = 0.03; // ~1.7° from 90°
const PARALLEL_TOL = 0.97; // ~14° from parallel
const THICK_MATCH_TOL = 0.15; // mm tolerance for common thickness membership
const SLOT_WIDTH_TOL = 0.6; // mm tolerance for recognizing existing slot width (allows existing clearance)
const EDGE_ALIGN_TOL = 0.35; // mm tolerance for finger-joint edge alignment with neighbor slab

export interface AdaptRequest {
  enabled: boolean;
  targetThickness: number;
  clearance: number;
  referenceMode: ThicknessRefMode;
}

interface PlateMeta {
  part: AnalyzedFlatPart;
  /** 3D AABB [minX, minY, minZ, maxX, maxY, maxZ] */
  bbox3d: [number, number, number, number, number, number];
  /** Target slab bounds along part.frame3d.n: [orig0, orig1, target0, target1] */
  slabOrig: [number, number];
  slabTarget: [number, number];
}

function partPoint3D(p: AnalyzedFlatPart, px: number, py: number, z: number): Vec3Tuple {
  const lx = px + p.localOffset[0];
  const ly = -(py + p.localOffset[1]);
  const { o, u, v, n } = p.frame3d;
  return [
    o[0] + lx * u[0] + ly * v[0] + z * n[0],
    o[1] + lx * u[1] + ly * v[1] + z * n[1],
    o[2] + lx * u[2] + ly * v[2] + z * n[2],
  ];
}

function computePartBBox3D(p: AnalyzedFlatPart): [number, number, number, number, number, number] {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity,
    maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity;
  for (const sp of p.subs) {
    for (const q of sampleSubPath(sp, 4)) {
      for (const z of [0, p.thickness]) {
        const w = partPoint3D(p, q.x, q.y, z);
        if (w[0] < minX) minX = w[0];
        if (w[1] < minY) minY = w[1];
        if (w[2] < minZ) minZ = w[2];
        if (w[0] > maxX) maxX = w[0];
        if (w[1] > maxY) maxY = w[1];
        if (w[2] > maxZ) maxZ = w[2];
      }
    }
  }
  return [minX, minY, minZ, maxX, maxY, maxZ];
}

function partExtentAlong(p: AnalyzedFlatPart, axis: Vec3Tuple): [number, number] {
  let lo = Infinity,
    hi = -Infinity;
  for (const sp of p.subs) {
    for (const q of sampleSubPath(sp, 4)) {
      for (const z of [0, p.thickness]) {
        const w = partPoint3D(p, q.x, q.y, z);
        const val = v3Dot(w, axis);
        if (val < lo) lo = val;
        if (val > hi) hi = val;
      }
    }
  }
  return [lo, hi];
}

function boxesOverlap3D(a: [number, number, number, number, number, number], b: [number, number, number, number, number, number], tol: number): boolean {
  return (
    a[0] <= b[3] + tol &&
    b[0] <= a[3] + tol &&
    a[1] <= b[4] + tol &&
    b[1] <= a[4] + tol &&
    a[2] <= b[5] + tol &&
    b[2] <= a[5] + tol
  );
}

/** Check whether a 2D SubPath is a clean polygon (all straight segments) */
function isStraightSub(sp: SubPath): boolean {
  return sp.closed && sp.nodes.length >= 3 && sp.nodes.every((n) => !n.cin && !n.cout);
}

/** Project a 2D point on plate A into (s along nB, t along nA × nB) */
interface Frame2D {
  d: [number, number];
  d0: number;
  t: [number, number];
  t0: number;
}

function buildContactFrame2D(A: AnalyzedFlatPart, B: AnalyzedFlatPart): Frame2D {
  const nA = A.frame3d.n;
  const nB = B.frame3d.n;
  const tVec = v3Norm(v3Cross(nA, nB));
  const { o, u, v } = A.frame3d;
  const [ox, oy] = A.localOffset;

  const dRaw: [number, number] = [v3Dot(u, nB), -v3Dot(v, nB)];
  const dLen = Math.hypot(dRaw[0], dRaw[1]) || 1;
  const d: [number, number] = [dRaw[0] / dLen, dRaw[1] / dLen];
  const d0 = v3Dot(o, nB) + ox * v3Dot(u, nB) - oy * v3Dot(v, nB);

  const tRaw: [number, number] = [v3Dot(u, tVec), -v3Dot(v, tVec)];
  const tLen = Math.hypot(tRaw[0], tRaw[1]) || 1;
  const t: [number, number] = [tRaw[0] / tLen, tRaw[1] / tLen];
  const t0 = v3Dot(o, tVec) + ox * v3Dot(u, tVec) - oy * v3Dot(v, tVec);

  return { d, d0, t, t0 };
}

const evalS = (f: Frame2D, p: Pt) => p.x * f.d[0] + p.y * f.d[1] + f.d0;
const evalT = (f: Frame2D, p: Pt) => p.x * f.t[0] + p.y * f.t[1] + f.t0;

/**
 * Per-vertex displacement accumulator that merges orthogonal shifts without double-counting
 * shifts along the same axis (e.g. if two coplanar neighbor walls touch the same edge).
 */
interface VertexShift {
  axes: { dir: [number, number]; delta: number }[];
}

function recordShift(map: Map<string, VertexShift>, subIdx: number, nodeIdx: number, dir: [number, number], delta: number) {
  if (Math.abs(delta) < 1e-6) return;
  const key = `${subIdx}:${nodeIdx}`;
  let entry = map.get(key);
  if (!entry) {
    entry = { axes: [] };
    map.set(key, entry);
  }
  const existing = entry.axes.find((a) => Math.abs(a.dir[0] * dir[0] + a.dir[1] * dir[1]) > 0.99);
  if (existing) {
    // Keep the shift of larger magnitude along this axis (avoids double-applying)
    const sign = existing.dir[0] * dir[0] + existing.dir[1] * dir[1] >= 0 ? 1 : -1;
    if (Math.abs(delta) > Math.abs(existing.delta)) {
      existing.delta = delta * sign;
    }
    return;
  }
  entry.axes.push({ dir, delta });
}

function applyShiftsToSubs(subs: SubPath[], shifts: Map<string, VertexShift>): SubPath[] {
  return subs.map((sp, si) => ({
    closed: sp.closed,
    nodes: sp.nodes.map((n, ni): Node => {
      const sh = shifts.get(`${si}:${ni}`);
      if (!sh) return { ...n, ...(n.cin ? { cin: { ...n.cin } } : {}), ...(n.cout ? { cout: { ...n.cout } } : {}) };
      let dx = 0,
        dy = 0;
      for (const a of sh.axes) {
        dx += a.dir[0] * a.delta;
        dy += a.dir[1] * a.delta;
      }
      return {
        x: n.x + dx,
        y: n.y + dy,
        ...(n.cin ? { cin: { x: n.cin.x + dx, y: n.cin.y + dy } } : {}),
        ...(n.cout ? { cout: { x: n.cout.x + dx, y: n.cout.y + dy } } : {}),
        ...(n.smooth ? { smooth: true } : {}),
      };
    }),
  }));
}

/** Validate that adjusted SubPaths remain non-self-intersecting with positive area and preserved contour count */
function validateAdjustedSubs(origSubs: SubPath[], nextSubs: SubPath[]): boolean {
  if (origSubs.length !== nextSubs.length) return false;
  const toClip = (subs: SubPath[]) =>
    subs.map((sp) => sampleSubPath(sp, 6).map((p) => ({ X: Math.round(p.x * SCALE), Y: Math.round(p.y * SCALE) })));
  const origPaths = toClip(origSubs);
  const nextPaths = toClip(nextSubs);

  const areaOf = (paths: ClipperLib.Paths) => {
    const c = new ClipperLib.Clipper();
    c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
    const out: ClipperLib.Paths = [];
    c.Execute(ClipperLib.ClipType.ctUnion, out, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);
    return {
      count: out.length,
      area: out.reduce((s, p) => s + Math.abs(ClipperLib.Clipper.Area(p)), 0) / (SCALE * SCALE),
    };
  };

  // Every individual ring must still have positive area and no zero-length collapsed edges
  for (const sp of nextSubs) {
    const pts = sampleSubPath(sp, 4);
    if (pts.length < 3) return false;
    let signed = 0;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) signed += pts[j].x * pts[i].y - pts[i].x * pts[j].y;
    if (Math.abs(signed) / 2 < 0.05) return false;
  }

  const origInfo = areaOf(origPaths);
  const nextInfo = areaOf(nextPaths);
  if (nextInfo.area < 0.5) return false;
  // Topology check: simplifying must not split the plate into extra unintended islands (self-intersection)
  if (nextInfo.count > origInfo.count) return false;
  return true;
}

/**
 * Adapt orthogonal wood joints across an imported flat-part assembly when the user changes material thickness.
 * Returns one PartAdaptReport per part (in the same order as `model.parts`).
 */
export function adaptAssemblyThickness(model: ImportedFlatModel, req: AdaptRequest): PartAdaptReport[] {
  const passthrough = () =>
    model.parts.map((p): PartAdaptReport => ({
      partId: p.id,
      adjustedFeatures: 0,
      warnings: [],
      subs: p.subs,
    }));

  if (!req.enabled || model.commonThickness === null) return passthrough();
  const origTh = model.commonThickness;
  const targetTh = req.targetThickness;
  const clearance = req.clearance;
  if (Math.abs(targetTh - origTh) < 1e-4 && Math.abs(clearance) < 1e-4) return passthrough();

  // Identify eligible flat parts sharing the common board thickness
  const eligible = new Set(
    model.parts
      .filter((p) => p.isFlat && Math.abs(p.thickness - origTh) <= THICK_MATCH_TOL)
      .map((p) => p.id),
  );

  const metas = new Map<string, PlateMeta>();
  for (const p of model.parts) {
    const bbox3d = computePartBBox3D(p);
    const b0 = v3Dot(p.frame3d.o, p.frame3d.n);
    const b1 = b0 + p.thickness;
    metas.set(p.id, {
      part: p,
      bbox3d,
      slabOrig: [b0, b1],
      slabTarget: [b0, b1],
    });
  }

  // Compute each eligible plate's target slab [b0', b1'] along its own normal
  const eligibleParts = model.parts.filter((p) => eligible.has(p.id));
  for (const p of eligibleParts) {
    const m = metas.get(p.id)!;
    const [b0, b1] = m.slabOrig;
    const mid = (b0 + b1) / 2;

    if (req.referenceMode === 'outer' && eligibleParts.length >= 2) {
      // Check assembly bounds along p.frame3d.n
      let asmMin = Infinity,
        asmMax = -Infinity;
      for (const other of eligibleParts) {
        const [lo, hi] = partExtentAlong(other, p.frame3d.n);
        if (lo < asmMin) asmMin = lo;
        if (hi > asmMax) asmMax = hi;
      }
      const atLowOuter = Math.abs(b0 - asmMin) <= 0.35;
      const atHighOuter = Math.abs(b1 - asmMax) <= 0.35;
      if (atLowOuter && !atHighOuter) {
        m.slabTarget = [b0, b0 + targetTh];
      } else if (atHighOuter && !atLowOuter) {
        m.slabTarget = [b1 - targetTh, b1];
      } else {
        m.slabTarget = [mid - targetTh / 2, mid + targetTh / 2];
      }
    } else {
      m.slabTarget = [mid - targetTh / 2, mid + targetTh / 2];
    }
  }

  const reports: PartAdaptReport[] = [];

  for (const A of model.parts) {
    if (!eligible.has(A.id)) {
      const warnings: string[] = [];
      if (!A.isFlat) warnings.push('non-flat-unchanged');
      else if (Math.abs(A.thickness - origTh) > THICK_MATCH_TOL) warnings.push('different-thickness-unchanged');
      reports.push({ partId: A.id, adjustedFeatures: 0, warnings, subs: A.subs });
      continue;
    }

    const metaA = metas.get(A.id)!;
    const shifts = new Map<string, VertexShift>();
    const warnings = new Set<string>();
    let adjustedFeatures = 0;

    for (const B of model.parts) {
      if (B.id === A.id) continue;
      const metaB = metas.get(B.id)!;
      if (!boxesOverlap3D(metaA.bbox3d, metaB.bbox3d, 0.5)) continue;

      const dotN = Math.abs(v3Dot(A.frame3d.n, B.frame3d.n));
      if (dotN > PARALLEL_TOL) continue; // parallel plates (coplanar or stacked) - no orthogonal joint

      if (dotN >= ORTHO_TOL) {
        warnings.add(`oblique:${B.name}`);
        continue;
      }
      if (!eligible.has(B.id)) {
        warnings.add(`unmatched-neighbor:${B.name}`);
        continue;
      }

      const f = buildContactFrame2D(A, B);
      const tVec = v3Norm(v3Cross(A.frame3d.n, B.frame3d.n));
      const [tMinB, tMaxB] = partExtentAlong(B, tVec);
      const [zMinB, zMaxB] = partExtentAlong(B, A.frame3d.n);
      const [zMinA, zMaxA] = metaA.slabOrig;
      if (zMaxB < zMinA - 0.5 || zMinB > zMaxA + 0.5) continue;

      const [b0, b1] = metaB.slabOrig;
      const [b0New, b1New] = metaB.slabTarget;
      const bMid = (b0 + b1) / 2;

      // Measure A's own (s, t) extent
      let sMinA = Infinity,
        sMaxA = -Infinity,
        tMinA = Infinity,
        tMaxA = -Infinity;
      for (const sp of A.subs) {
        for (const p of sampleSubPath(sp, 4)) {
          const s = evalS(f, p),
            t = evalT(f, p);
          if (s < sMinA) sMinA = s;
          if (s > sMaxA) sMaxA = s;
          if (t < tMinA) tMinA = t;
          if (t > tMaxA) tMaxA = t;
        }
      }
      if (sMaxA < b0 - 0.5 || sMinA > b1 + 0.5 || tMaxA < tMinB - 0.5 || tMinA > tMaxB + 0.5) continue;

      let contactMatched = 0;

      // --- Family 1: Interior rectangular through-slots (hole SubPaths, index >= 1) ---
      for (let si = 1; si < A.subs.length; si++) {
        const hole = A.subs[si];
        if (!isStraightSub(hole)) continue;
        const ns = hole.nodes;
        let hs0 = Infinity,
          hs1 = -Infinity,
          ht0 = Infinity,
          ht1 = -Infinity;
        for (const q of ns) {
          const s = evalS(f, q),
            t = evalT(f, q);
          if (s < hs0) hs0 = s;
          if (s > hs1) hs1 = s;
          if (t < ht0) ht0 = t;
          if (t > ht1) ht1 = t;
        }
        const width = hs1 - hs0;
        const hMid = (hs0 + hs1) / 2;
        if (Math.abs(width - origTh) > SLOT_WIDTH_TOL) continue;
        if (Math.abs(hMid - bMid) > SLOT_WIDTH_TOL) continue;
        if (ht1 < tMinB - 0.5 || ht0 > tMaxB + 0.5) continue;

        // Verify all edges of the hole are axis-aligned to (d, t)
        let aligned = true;
        for (let i = 0; i < ns.length; i++) {
          const p0 = ns[i],
            p1 = ns[(i + 1) % ns.length];
          const ds = Math.abs(evalS(f, p1) - evalS(f, p0));
          const dt = Math.abs(evalT(f, p1) - evalT(f, p0));
          const len = Math.hypot(ds, dt);
          if (len > 1e-4 && ds > len * 0.04 && dt > len * 0.04) {
            aligned = false;
            break;
          }
        }
        if (!aligned) continue;

        const targetLow = b0New - clearance / 2;
        const targetHigh = b1New + clearance / 2;
        if (targetHigh - targetLow < 0.2) continue;

        for (let ni = 0; ni < ns.length; ni++) {
          const s = evalS(f, ns[ni]);
          if (Math.abs(s - hs0) <= 0.1) recordShift(shifts, si, ni, f.d, targetLow - s);
          else if (Math.abs(s - hs1) <= 0.1) recordShift(shifts, si, ni, f.d, targetHigh - s);
        }
        contactMatched++;
      }

      // --- Family 2 & 3 on outer boundary (sub index 0) ---
      const outer = A.subs[0];
      if (outer && outer.closed && outer.nodes.length >= 4) {
        const ns = outer.nodes;
        const m = ns.length;
        const edgeIsStraight = (i: number) => !ns[i].cout && !ns[(i + 1) % m].cin;

        // Family 2: Cross-halving / U-slot pocket (3 consecutive straight edges: side at b0, floor across d, side at b1)
        const usedSlotEdges = new Set<number>();
        for (let i = 0; i < m; i++) {
          const iPrev = (i - 1 + m) % m;
          const iNext = (i + 1) % m;
          if (!edgeIsStraight(iPrev) || !edgeIsStraight(i) || !edgeIsStraight(iNext)) continue;
          const pA = ns[iPrev],
            pB = ns[i],
            pC = ns[iNext],
            pD = ns[(iNext + 1) % m];

          const sA = evalS(f, pA),
            sB = evalS(f, pB),
            sC = evalS(f, pC),
            sD = evalS(f, pD);
          const tA = evalT(f, pA),
            tB = evalT(f, pB),
            tC = evalT(f, pC),
            tD = evalT(f, pD);

          // Floor edge (pB -> pC): parallel to d, length ≈ origTh, centered near bMid, t inside B
          const floorDs = Math.abs(sC - sB);
          const floorDt = Math.abs(tC - tB);
          if (floorDt > 0.1 || Math.abs(floorDs - origTh) > SLOT_WIDTH_TOL) continue;
          const floorMidS = (sB + sC) / 2;
          if (Math.abs(floorMidS - bMid) > SLOT_WIDTH_TOL) continue;
          const floorT = (tB + tC) / 2;
          if (floorT < tMinB - 0.5 || floorT > tMaxB + 0.5) continue;

          // Side walls (pA -> pB) and (pC -> pD): parallel to t, significant depth (>= 0.5 mm), going in opposite t directions (U-shape)
          const wall1Ds = Math.abs(sB - sA),
            wall1Dt = tB - tA;
          const wall2Ds = Math.abs(sD - sC),
            wall2Dt = tD - tC;
          if (wall1Ds > 0.1 || wall2Ds > 0.1) continue;
          if (Math.abs(wall1Dt) < 0.5 || Math.abs(wall2Dt) < 0.5) continue;
          if (Math.sign(wall1Dt) === Math.sign(wall2Dt)) continue; // must be a U-pocket, not a Z-step

          // Ensure pocket opens TOWARD the exterior (i.e., pA and pD are closer to the edge along t than pB/pC, and not protruding tab)
          // Check via midpoint of (pA, pD) vs (pB, pC): for a concave U-notch on a plate, B overlaps the notch region between pB and pA
          const slotTMin = Math.min(tA, tB, tC, tD);
          const slotTMax = Math.max(tA, tB, tC, tD);
          if (slotTMax < tMinB - 0.5 || slotTMin > tMaxB + 0.5) continue;

          // Verify this is an interior/cross-halving notch (plate A extends on BOTH sides of B's slab along d)
          const extendsBothSides = sMinA < b0 - 0.5 && sMaxA > b1 + 0.5;
          if (!extendsBothSides) continue;

          const targetLow = b0New - clearance / 2;
          const targetHigh = b1New + clearance / 2;
          if (targetHigh - targetLow < 0.2) continue;

          const lowIsB = sB < sC;
          const deltaB = (lowIsB ? targetLow : targetHigh) - sB;
          const deltaC = (lowIsB ? targetHigh : targetLow) - sC;
          recordShift(shifts, 0, iPrev, f.d, deltaB);
          recordShift(shifts, 0, i, f.d, deltaB);
          recordShift(shifts, 0, iNext, f.d, deltaC);
          recordShift(shifts, 0, (iNext + 1) % m, f.d, deltaC);
          usedSlotEdges.add(iPrev);
          usedSlotEdges.add(i);
          usedSlotEdges.add(iNext);
          contactMatched++;
        }

        // Family 3: Edge finger joints / corner tabs & notches along an outer boundary of A meeting B
        const bAtLowEdgeOfA = Math.abs(sMinA - b0) <= 0.5 && sMaxA > b1 + 0.5;
        const bAtHighEdgeOfA = Math.abs(sMaxA - b1) <= 0.5 && sMinA < b0 - 0.5;
        if (bAtLowEdgeOfA || bAtHighEdgeOfA) {
          const edgesAtB0: number[] = [];
          const edgesAtB1: number[] = [];
          for (let i = 0; i < m; i++) {
            if (usedSlotEdges.has(i) || !edgeIsStraight(i)) continue;
            const p0 = ns[i],
              p1 = ns[(i + 1) % m];
            const s0 = evalS(f, p0),
              s1 = evalS(f, p1);
            const t0 = evalT(f, p0),
              t1 = evalT(f, p1);
            const ds = Math.abs(s1 - s0);
            const dt = Math.abs(t1 - t0);
            if (ds > 0.1 || dt < 0.2) continue; // must be parallel to t (perpendicular to d)
            if (Math.max(t0, t1) < tMinB - 1.0 || Math.min(t0, t1) > tMaxB + 1.0) continue;
            const sAvg = (s0 + s1) / 2;
            if (Math.abs(sAvg - b0) <= EDGE_ALIGN_TOL) edgesAtB0.push(i);
            else if (Math.abs(sAvg - b1) <= EDGE_ALIGN_TOL) edgesAtB1.push(i);
          }

          if (edgesAtB0.length > 0 && edgesAtB1.length > 0) {
            const delta0 = b0New - b0;
            const delta1 = b1New - b1;
            for (const ei of edgesAtB0) {
              recordShift(shifts, 0, ei, f.d, delta0);
              recordShift(shifts, 0, (ei + 1) % m, f.d, delta0);
            }
            for (const ei of edgesAtB1) {
              recordShift(shifts, 0, ei, f.d, delta1);
              recordShift(shifts, 0, (ei + 1) % m, f.d, delta1);
            }
            contactMatched++;
          }
        }
      }

      if (contactMatched > 0) {
        adjustedFeatures += contactMatched;
      } else {
        // Orthogonal plates actually penetrate/interlock (not just butt-touch on a flat face) without recognized joint -> warn!
        const sOverlap = Math.min(sMaxA, b1) - Math.max(sMinA, b0);
        const zOverlap = Math.min(zMaxA, zMaxB) - Math.max(zMinA, zMinB);
        if (sOverlap > 0.3 && zOverlap > 0.3) {
          warnings.add(`unrecognized-joint:${B.name}`);
        }
      }
    }

    if (shifts.size === 0) {
      reports.push({ partId: A.id, adjustedFeatures, warnings: [...warnings], subs: A.subs });
      continue;
    }

    const candidateSubs = applyShiftsToSubs(A.subs, shifts);
    if (validateAdjustedSubs(A.subs, candidateSubs)) {
      reports.push({ partId: A.id, adjustedFeatures, warnings: [...warnings], subs: candidateSubs });
    } else {
      warnings.add('invalid-after-adjust');
      reports.push({ partId: A.id, adjustedFeatures: 0, warnings: [...warnings], subs: A.subs });
    }
  }

  return reports;
}
