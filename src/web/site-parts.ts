// What a show can need of the site's own beyond the viewer: xLights' meshes
// (builtin-meshes.ts) and the Label fonts (label-fonts.ts). One chunk of the
// build, which only a show that needs one of them loads (player.ts), and the
// demo as soon as it is asked for (demo/index.ts).

export { lateBounds, lateMeshes, planDmxMeshes, prefetchBuiltins, readDmxMeshes } from './builtin-meshes.ts';
export { loadLabelFonts, prefetchLabelFonts } from './label-fonts.ts';
