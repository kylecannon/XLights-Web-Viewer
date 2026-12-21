// The meshes xLights ships in its resources/meshobjects folder that the
// viewer ships too (src/web/meshobjects, the same bytes): the ones a DMX
// Moving Head Adv draws, by default (SimpleMovingHead) and after a legacy
// DmxMovingHead3D is migrated to one (MovingHead3D, with the older head,
// MovingHead3D_Head.obj, which only a model that names it draws), the DMX
// Skull's (Skull, with the texture its head and jaw .mtl name), and the
// enclosure a Controller view object draws (controller). A layout names them
// by a path into the resources folder of the machine that saved it, so they
// are found by that path's tail or, as a last resort, by file name, as
// xLights' FixFile finds them.
//
// Browser-safe: no node: imports.

// Paths under meshobjects/, each an .obj with the .mtl its mtllib names (and
// any texture the .mtl names).
export const BUILTIN_MESH_FILES: readonly string[] = [
  'SimpleMovingHead/MovingHeadBase.obj',
  'SimpleMovingHead/MovingHeadBase.mtl',
  'SimpleMovingHead/MovingHeadYoke.obj',
  'SimpleMovingHead/MovingHeadYoke.mtl',
  'SimpleMovingHead/MovingHead.obj',
  'SimpleMovingHead/MovingHead.mtl',
  'MovingHead3D/MovingHead3D_Base.obj',
  'MovingHead3D/MovingHead3D_Base.mtl',
  'MovingHead3D/MovingHead3DX_Head.obj',
  'MovingHead3D/MovingHead3D_Head.obj',
  'MovingHead3D/MovingHead3D_Head.mtl',
  'Skull/SkullHead.obj',
  'Skull/SkullHead.mtl',
  'Skull/SkullHead/Stone_Brushed_Khaki.jpg',
  'Skull/SkullJaw.obj',
  'Skull/SkullJaw.mtl',
  'Skull/SkullJaw/Stone_Brushed_Khaki.jpg',
  'Skull/Eyeball.obj',
  'Skull/Eyeball.mtl',
  'controller/controller.obj',
  'controller/controller.mtl',
];

// The enclosure every Controller view object draws
// (src-core/models/ControllerObject.cpp:139), under meshobjects/.
export const CONTROLLER_MESH = 'controller/controller.obj';

// xLights' resources folder as the viewer writes it into a path xLights
// would build from FileUtils::GetResourcesDir(): the meshes a model makes
// for itself (DmxMovingHeadAdv.cpp:75, DmxSkull.cpp:38) and the head a
// migrated 3D head gets.
export const RESOURCES_DIR = '';

const MESH_DIR = '/meshobjects/';

// The file name, after the last / or \ (FileUtils GetFilenameFromPath).
export function fileNameOf(path: string): string {
  return path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
}

// port of src-core/utils/FileUtils.cpp:314 (FixFileImpl): a path with
// "/meshobjects/" in it is that file of the resources folder, whatever
// folder the path began with. The built-in it names, as a path under
// meshobjects/, or null when the path has no such part or names a file the
// viewer does not ship (xLights would look in its own resources folder for it).
export function builtinMeshByPath(path: string): string | null {
  const at = path.indexOf(MESH_DIR);
  if (at < 0) return null;
  const rel = path.slice(at + MESH_DIR.length);
  return BUILTIN_MESH_FILES.includes(rel) ? rel : null;
}

// Where a mesh file a layout names is looked for, in order, as xLights'
// FixFileImpl looks (src-core/utils/FileUtils.cpp:308): a path with
// "/meshobjects/" in it is that built-in and nothing else; any other is the
// show folder's file first and then, for an .obj or .mtl, the built-in of its
// name. The player (src/web/builtin-meshes.ts findDmxMesh) and the oracle
// test both look in this order.
export type MeshPlace = { builtin: string } | { show: string };
export function meshPlaces(path: string): MeshPlace[] {
  const byPath = builtinMeshByPath(path);
  if (byPath !== null) return [{ builtin: byPath }];
  const named = builtinMeshByName(path);
  return named === null ? [{ show: path }] : [{ show: path }, { builtin: named }];
}

// port of src-core/utils/FileUtils.cpp:276 FindBundledMeshObjectFile, which
// FixFileImpl (:451) tries last for an .obj or .mtl found nowhere else: the
// bundled file of that name. The .obj and .mtl names the viewer ships are all different, so
// which folder the search reaches first does not matter.
export function builtinMeshByName(path: string): string | null {
  const name = fileNameOf(path);
  const dot = name.lastIndexOf('.');
  const ext = dot < 0 ? '' : name.slice(dot).toLowerCase();
  if (ext !== '.obj' && ext !== '.mtl') return null;
  return BUILTIN_MESH_FILES.find((f) => fileNameOf(f) === name) ?? null;
}
