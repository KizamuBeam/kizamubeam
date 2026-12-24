// Workspace tags: which built-in workspace shows which function. Every toolbar action, toolbox tile and tagged
// menu entry has one deliberate entry here (npm run test:workspaces checks this). A tag has a level (basic =
// part of the Beginner workspace) and an optional focus (deco or tech); without a focus a function belongs to
// both. Keys that are not listed (menu structure, windows list, settings, contextual sketch bars) are always shown.
// Plugins the user installed never get a tag: they are always visible (only what KizamuBeam ships is filtered).
// No DOM, so the tests run in Node.

export type Focus = 'deco' | 'tech';
export type Level = 'basic' | 'advanced';
export interface Tag {
  level: Level;
  focus?: Focus;
}

const B: Tag = { level: 'basic' };
const A: Tag = { level: 'advanced' };
const AD: Tag = { level: 'advanced', focus: 'deco' };
const AT: Tag = { level: 'advanced', focus: 'tech' };

const group = (tag: Tag, ids: string): Record<string, Tag> => Object.fromEntries(ids.split(/\s+/).filter(Boolean).map((id) => [id, tag]));

/** Tags by action id, menu key or toolbox tile id */
export const TAGS: Readonly<Record<string, Tag>> = {
  // Beginner: the way from a first shape or picture to a first job
  ...group(B, `
    new open save saveas import export undo redo cut copy paste paste-in-place duplicate delete selectall
    group ungroup mirrorh mirrorv rotccw rotcw alignl alignhc alignr alignt alignvc alignb disth distv
    zoomin zoomout zoompage zoomsel grid snap-toggle theme control:snap-options
    tool:select tool:node tool:line tool:rect tool:ellipse tool:polygon tool:text tool:measure
    grp:select grp:draw grp:transform grp:align grp:zoom
    preview start frame setup devsettings devices materialtest focustest fonts apps help preferences
    qr adjust cmdsearch workspaces learnpath
  `),
  // Advanced, for both decorative and technical work
  ...group(A, `
    tolines closepath join breakapart reverse corners union subtract intersect boolopts outline offset contouroffset
    gridarray circarray grp:bool grp:contour grp:path grp:array tool:trim tool:extend tool:start tool:fillet
    tool:lasso tool:pencil tool:curvature tool:arc tool:shaper vectorfit isolate path-islands freehand-edit
    shape-builder shape-builder-guided addpage prevpage nextpage contour framerepeat laserpos gcode testphoto
    printcut passthrough rotary packs sync wire gridsettings camera-overlays export-dxf export-pdf export-ai print
    barcode vartext series newtemplate filltemplate workpiece jigfill nest tofront forward backward toback
    agents nolaser remote fluidnc tabsopts guides
  `),
  // Advanced, decorative focus: pictures, effects and artwork
  ...group(AD, 'trace bgremove imageedit savebitmap warp fx patternfill multilayer textpath'),
  // Advanced, technical focus: construction, fitting and checking
  ...group(AT, `
    sketch sketchconv lidhinge hinge slots slotplace check calibrate axiscal view3d export-3d tool:joint grp:relate
    grp:gen savetemplate showif markcenters centermarks jobgraph
  `),
};

/** Toolbox groups, for tiles that bring no tag of their own (generators of the core plugin) */
export const GROUP_TAGS: Readonly<Record<string, Tag>> = {
  mech: AT, box: AT, model3d: AT, cad: AT, join: AT,
  arrange: A, text: A, image: AD, laser: A, measure: A,
  decor: AD, games: AD, signs: AD,
};

/** Windows that a built-in workspace starts with hidden (the user can show them again: Window menu) */
export const HIDDEN_WINDOWS: Readonly<Record<string, readonly string[]>> = {
  beginner: ['history', 'params', 'notes', 'check', 'view3d', 'fx'],
  deco: ['params', 'check', 'view3d'],
  tech: ['fx'],
  all: [],
};

/** Tag of a key: own entry, then relations (rel:*), then the toolbox group of a generator; null = always shown */
export function tagOf(key: string, generatorGroup?: (id: string) => string | undefined): Tag | null {
  const own = TAGS[key];
  if (own) return own;
  if (key.startsWith('rel:')) return AT;
  const g = generatorGroup?.(key);
  return g ? GROUP_TAGS[g] ?? A : null;
}
