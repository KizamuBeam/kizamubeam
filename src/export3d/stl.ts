// Pure-TypeScript watertight STL exporter (binary & ASCII) for 3D parts.
// Works headlessly in Node and Browser without WebGL or OCCT WASM.
import * as THREE from 'three';
import ClipperLib from 'clipper-lib';
import type { Pt } from '../model';
import { Paths, SCALE } from '../clip';
import { cross, dot, Pose, V3 } from '../generators/pose';
import type { ExportPart } from './collect';
import { Export3dUnit, sanitizeFileName, StlFormat, uniqueFileNames, unitScale, unitSymbol } from './options';

interface Triangle {
  a: V3;
  b: V3;
  c: V3;
  n: V3;
}

const EPS = 1e-7;

function cleanRing(raw: Pt[]): Pt[] {
  const out: Pt[] = [];
  for (const q of raw) {
    const last = out[out.length - 1];
    if (!last || Math.hypot(q.x - last.x, q.y - last.y) > EPS) out.push(q);
  }
  while (out.length > 1 && Math.hypot(out[0].x - out[out.length - 1].x, out[0].y - out[out.length - 1].y) <= EPS) out.pop();
  return out;
}

function signedArea(ring: Pt[]): number {
  let s = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) s += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  return s / 2;
}

/** Decompose local 2D polygons into clean outer + holes islands via Clipper even-odd PolyTree */
function polyIslands(polys: Pt[][]): { outer: Pt[]; holes: Pt[][] }[] {
  const paths: Paths = [];
  for (const p of polys) {
    const cleaned = cleanRing(p);
    if (cleaned.length < 3) continue;
    paths.push(cleaned.map((q) => ({ X: Math.round(q.x * SCALE), Y: Math.round(q.y * SCALE) })));
  }
  if (!paths.length) return [];

  const c = new ClipperLib.Clipper();
  c.AddPaths(paths, ClipperLib.PolyType.ptSubject, true);
  const tree = new ClipperLib.PolyTree();
  c.Execute(ClipperLib.ClipType.ctUnion, tree, ClipperLib.PolyFillType.pftEvenOdd, ClipperLib.PolyFillType.pftEvenOdd);

  const out: { outer: Pt[]; holes: Pt[][] }[] = [];
  const toRing = (path: ClipperLib.IntPoint[], wantCcw: boolean): Pt[] => {
    const ring = cleanRing(path.map((q) => ({ x: q.X / SCALE, y: q.Y / SCALE })));
    if (ring.length < 3) return [];
    const a = signedArea(ring);
    if (Math.abs(a) < 1e-9) return [];
    if ((a > 0) !== wantCcw) ring.reverse();
    return ring;
  };
  const walk = (node: ClipperLib.PolyNode) => {
    for (const ch of node.Childs()) {
      if (ch.IsHole()) continue;
      const outer = toRing(ch.Contour(), true);
      if (outer.length >= 3) {
        const holes = ch
          .Childs()
          .map((h) => toRing(h.Contour(), false))
          .filter((h) => h.length >= 3);
        out.push({ outer, holes });
      }
      for (const hole of ch.Childs()) walk(hole);
    }
  };
  walk(tree);
  return out;
}

function worldPt(pose: Pose, x: number, y: number, z: number, scale: number): V3 {
  return [
    (pose.o[0] + pose.u[0] * x + pose.v[0] * y + pose.n[0] * z) * scale,
    (pose.o[1] + pose.u[1] * x + pose.v[1] * y + pose.n[1] * z) * scale,
    (pose.o[2] + pose.u[2] * x + pose.v[2] * y + pose.n[2] * z) * scale,
  ];
}

function triNormal(a: V3, b: V3, c: V3): V3 | null {
  const ab: V3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ac: V3 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const n = cross(ab, ac);
  const len = Math.hypot(n[0], n[1], n[2]);
  if (len <= 1e-12) return null;
  return [n[0] / len, n[1] / len, n[2] / len];
}

/** Build watertight outward-facing world-space triangles for one ExportPart */
export function triangulatePart(part: ExportPart, unit: Export3dUnit): Triangle[] {
  if (part.th <= 0) return [];
  const scale = unitScale(unit);
  const islands = polyIslands(part.polys);
  if (!islands.length) return [];

  // KizamuBeam's 2D canvas uses Y-down (v = -Y), so most Poses are left-handed (det < 0).
  // Flipping triangle winding when det < 0 keeps all face normals strictly outward.
  const flip = dot(cross(part.pose.u, part.pose.v), part.pose.n) < 0;
  const tris: Triangle[] = [];

  const pushTri = (p0: V3, p1: V3, p2: V3) => {
    const a = p0;
    const b = flip ? p2 : p1;
    const c = flip ? p1 : p2;
    const n = triNormal(a, b, c);
    if (n) tris.push({ a, b, c, n });
  };

  for (const { outer, holes } of islands) {
    const contourV2 = outer.map((q) => new THREE.Vector2(q.x, q.y));
    const holesV2 = holes.map((h) => h.map((q) => new THREE.Vector2(q.x, q.y)));
    const all2D: Pt[] = [...outer, ...holes.flat()];
    const botPts = all2D.map((q) => worldPt(part.pose, q.x, q.y, 0, scale));
    const topPts = all2D.map((q) => worldPt(part.pose, q.x, q.y, part.th, scale));

    // Top and bottom caps (share exact vertex coordinates with side walls -> 0 open edges)
    const faces = THREE.ShapeUtils.triangulateShape(contourV2, holesV2);
    for (const [i0, i1, i2] of faces) {
      // triangulateShape returns CCW triangles in (x, y): normal is +z (top cap)
      pushTri(topPts[i0], topPts[i1], topPts[i2]);
      // Bottom cap: reversed winding -> normal is -z
      pushTri(botPts[i0], botPts[i2], botPts[i1]);
    }

    // Side walls for outer ring (CCW -> outward right-hand rule along edge a->b, z 0->th) and holes (CW -> inward toward hole)
    let offset = 0;
    for (const ring of [outer, ...holes]) {
      const m = ring.length;
      for (let i = 0; i < m; i++) {
        const j = (i + 1) % m;
        const bi = botPts[offset + i];
        const bj = botPts[offset + j];
        const ti = topPts[offset + i];
        const tj = topPts[offset + j];
        // For CCW outer ring, (bi -> bj -> tj) has normal (edge × +z) pointing strictly OUTWARD
        pushTri(bi, bj, tj);
        pushTri(bi, tj, ti);
      }
      offset += m;
    }
  }

  return tris;
}

/** Encode triangles as standard binary STL (80-byte header + uint32 count + 50 bytes/triangle) */
export function encodeBinaryStl(tris: Triangle[], headerText = 'KizamuBeam STL'): Uint8Array {
  const bytes = new Uint8Array(84 + tris.length * 50);
  const enc = new TextEncoder().encode(headerText.slice(0, 79));
  bytes.set(enc, 0);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(80, tris.length, true);
  let o = 84;
  for (const t of tris) {
    dv.setFloat32(o, t.n[0], true);
    dv.setFloat32(o + 4, t.n[1], true);
    dv.setFloat32(o + 8, t.n[2], true);
    dv.setFloat32(o + 12, t.a[0], true);
    dv.setFloat32(o + 16, t.a[1], true);
    dv.setFloat32(o + 20, t.a[2], true);
    dv.setFloat32(o + 24, t.b[0], true);
    dv.setFloat32(o + 28, t.b[1], true);
    dv.setFloat32(o + 32, t.b[2], true);
    dv.setFloat32(o + 36, t.c[0], true);
    dv.setFloat32(o + 40, t.c[1], true);
    dv.setFloat32(o + 44, t.c[2], true);
    dv.setUint16(o + 48, 0, true);
    o += 50;
  }
  return bytes;
}

const fmtNum = (v: number) => (Math.abs(v) < 1e-10 ? '0' : Number(v.toPrecision(7)).toString());

function solidAsciiName(raw: string): string {
  // ASCII STL solid names should be single-line ASCII tokens without whitespace
  const ascii = sanitizeFileName(raw, 'part')
    .normalize('NFKD')
    .replace(/[^\x21-\x7e]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '');
  return ascii || 'part';
}

/** Encode named part groups as ASCII STL (one `solid <name> ... endsolid <name>` block per logical part) */
export function encodeAsciiStl(groups: { name: string; tris: Triangle[] }[]): Uint8Array {
  const lines: string[] = [];
  for (const g of groups) {
    if (!g.tris.length) continue;
    const nm = solidAsciiName(g.name);
    lines.push(`solid ${nm}`);
    for (const t of g.tris) {
      lines.push(`  facet normal ${fmtNum(t.n[0])} ${fmtNum(t.n[1])} ${fmtNum(t.n[2])}`);
      lines.push('    outer loop');
      lines.push(`      vertex ${fmtNum(t.a[0])} ${fmtNum(t.a[1])} ${fmtNum(t.a[2])}`);
      lines.push(`      vertex ${fmtNum(t.b[0])} ${fmtNum(t.b[1])} ${fmtNum(t.b[2])}`);
      lines.push(`      vertex ${fmtNum(t.c[0])} ${fmtNum(t.c[1])} ${fmtNum(t.c[2])}`);
      lines.push('    endloop');
      lines.push('  endfacet');
    }
    lines.push(`endsolid ${nm}`);
  }
  return new TextEncoder().encode(lines.join('\n') + '\n');
}

/** Group ExportParts by logical partKey (combining bent strips of one part together) */
function groupByLogicalPart(parts: ExportPart[]): { name: string; parts: ExportPart[] }[] {
  const map = new Map<string, { name: string; parts: ExportPart[] }>();
  for (const p of parts) {
    const entry = map.get(p.partKey);
    if (entry) entry.parts.push(p);
    else map.set(p.partKey, { name: p.name, parts: [p] });
  }
  return [...map.values()];
}

/** Build a single STL file (binary or ASCII) containing all parts */
export function buildSingleStl(parts: ExportPart[], unit: Export3dUnit, stlFormat: StlFormat): Uint8Array {
  const groups = groupByLogicalPart(parts).map((g) => ({
    name: g.name,
    tris: g.parts.flatMap((p) => triangulatePart(p, unit)),
  }));
  if (stlFormat === 'ascii') return encodeAsciiStl(groups);
  const allTris = groups.flatMap((g) => g.tris);
  return encodeBinaryStl(allTris, `KizamuBeam STL (${unitSymbol(unit)})`);
}

/** Build one STL file per logical part (with unique sanitized filenames) */
export function buildPerPartStl(parts: ExportPart[], unit: Export3dUnit, stlFormat: StlFormat): { name: string; bytes: Uint8Array }[] {
  const groups = groupByLogicalPart(parts);
  const fileNames = uniqueFileNames(
    groups.map((g) => g.name),
    'stl',
  );
  return groups.map((g, i) => {
    const tris = g.parts.flatMap((p) => triangulatePart(p, unit));
    const bytes =
      stlFormat === 'ascii'
        ? encodeAsciiStl([{ name: g.name, tris }])
        : encodeBinaryStl(tris, `KizamuBeam STL (${unitSymbol(unit)}): ${g.name}`);
    return { name: fileNames[i], bytes };
  });
}
