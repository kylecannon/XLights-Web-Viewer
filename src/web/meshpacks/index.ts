// Made by tools/mesh-packs.ts from src/web/meshobjects, xLights' own meshes:
// what the page fetches in place of them. Run the tool again rather than
// changing this file.

export interface MeshPack {
  url: URL;
  bytes: number; // the length of the file at url
  kind: 'text' | 'faces'; // how mesh-unpack.ts reads it
  what: string; // what the page calls it while it loads
  // What parseObj gives as the mesh's bounds: known before the pack is here.
  bounds: { min: [number, number, number]; max: [number, number, number] };
  textures: readonly string[]; // the pictures its materials name, in MESH_TEXTURES
}

// By path under meshobjects/. Each address is written out so the build ships
// each file as an asset of its own.
export const MESH_PACKS: Readonly<Record<string, MeshPack>> = {
  'SimpleMovingHead/MovingHeadBase.obj': {
    url: new URL('./SimpleMovingHead/MovingHeadBase.mesh', import.meta.url),
    bytes: 31564,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-16.263200759887695, -7.341360092163086, -12.312000274658203], max: [15.827400207519531, 1.8180899620056152, 13.217499732971191] },
    textures: [],
  },
  'SimpleMovingHead/MovingHeadYoke.obj': {
    url: new URL('./SimpleMovingHead/MovingHeadYoke.mesh', import.meta.url),
    bytes: 1234,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-13.242500305175781, 1.8180899620056152, -8.089570045471191], max: [13.521300315856934, 21.306299209594727, 7.825789928436279] },
    textures: [],
  },
  'SimpleMovingHead/MovingHead.obj': {
    url: new URL('./SimpleMovingHead/MovingHead.mesh', import.meta.url),
    bytes: 8717,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-10.689399719238281, -12.009900093078613, -5.575789928436279], max: [11.380399703979492, 12.269800186157227, 5.7923197746276855] },
    textures: [],
  },
  'MovingHead3D/MovingHead3D_Base.obj': {
    url: new URL('./MovingHead3D/MovingHead3D_Base.mesh', import.meta.url),
    bytes: 909,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-10.051600456237793, -16.752899169921875, -19.83340072631836], max: [10.003700256347656, 4.774740219116211, 19.700700759887695] },
    textures: [],
  },
  'MovingHead3D/MovingHead3DX_Head.obj': {
    url: new URL('./MovingHead3D/MovingHead3DX_Head.mesh', import.meta.url),
    bytes: 13585,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-15.266599655151367, -13.535000801086426, -13.206199645996094], max: [15.399300575256348, 12.784300804138184, 13.375100135803223] },
    textures: [],
  },
  'MovingHead3D/MovingHead3D_Head.obj': {
    url: new URL('./MovingHead3D/MovingHead3D_Head.mesh', import.meta.url),
    bytes: 14844,
    kind: 'text',
    what: 'moving head',
    bounds: { min: [-13.206199645996094, -13.53499984741211, -15.399299621582031], max: [13.375100135803223, 12.784299850463867, 15.266599655151367] },
    textures: [],
  },
  'Skull/SkullHead.obj': {
    url: new URL('./Skull/SkullHead.mesh', import.meta.url),
    bytes: 339375,
    kind: 'faces',
    what: 'skull',
    bounds: { min: [-2.4881999492645264, 1.9145100116729736, -3.433000087738037], max: [2.48799991607666, 8.020509719848633, 3.9993999004364014] },
    textures: ['Skull/SkullHead/Stone_Brushed_Khaki.jpg'],
  },
  'Skull/SkullJaw.obj': {
    url: new URL('./Skull/SkullJaw.mesh', import.meta.url),
    bytes: 161399,
    kind: 'faces',
    what: 'skull',
    bounds: { min: [-2.251199960708618, 0.3269059956073761, 0.164000004529953], max: [2.250999927520752, 3.5077099800109863, 3.9058001041412354] },
    textures: ['Skull/SkullJaw/Stone_Brushed_Khaki.jpg'],
  },
  'Skull/Eyeball.obj': {
    url: new URL('./Skull/Eyeball.mesh', import.meta.url),
    bytes: 20330,
    kind: 'text',
    what: 'skull',
    bounds: { min: [-0.47158199548721313, -0.47158199548721313, -0.4631649851799011], max: [0.47158199548721313, 0.47158199548721313, 0.47999998927116394] },
    textures: [],
  },
  'controller/controller.obj': {
    url: new URL('./controller/controller.mesh', import.meta.url),
    bytes: 2036,
    kind: 'text',
    what: 'controller',
    bounds: { min: [-50, -35, -12.5], max: [50, 30, 13.699999809265137] },
    textures: [],
  },
};

// The pictures the materials name, the files in meshobjects/ themselves.
export const MESH_TEXTURES: Readonly<Record<string, { url: URL; bytes: number }>> = {
  'Skull/SkullHead/Stone_Brushed_Khaki.jpg': { url: new URL('../meshobjects/Skull/SkullHead/Stone_Brushed_Khaki.jpg', import.meta.url), bytes: 12381 },
  'Skull/SkullJaw/Stone_Brushed_Khaki.jpg': { url: new URL('../meshobjects/Skull/SkullJaw/Stone_Brushed_Khaki.jpg', import.meta.url), bytes: 12381 },
};

// The .mtl files, as their lines: 4 KB between them, so none is fetched on its own.
export const MESH_MTLS: Readonly<Record<string, readonly string[]>> = {
  'SimpleMovingHead/MovingHeadBase.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_006', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl FrontColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 1.000000 1.000000 1.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_005', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_008', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Translucent_Glass_Gray', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.501961 0.501961 0.501961', 'Ks 0.330000 0.330000 0.330000', 'd 0.500000', '', 'newmtl Color_007', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.227451 0.227451 0.227451', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_M06', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_009', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl ForegroundColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'SimpleMovingHead/MovingHeadYoke.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_006', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_M06', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl ForegroundColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'SimpleMovingHead/MovingHead.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_008', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_M08', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.880000 0.880000 0.880000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_M06', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.337255 0.337255 0.337255', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl ForegroundColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'MovingHead3D/MovingHead3D_Base.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_M07', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.227451 0.227451 0.227451', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl ForegroundColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'MovingHead3D/MovingHead3D_Head.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_M04', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.556863 0.556863 0.556863', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl ForegroundColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Color_H03', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.396078 1.000000 1.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'Skull/SkullHead.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Color_M00', 'Ka 0.000000 0.000000 0.000000', 'Kd 1.000000 1.000000 1.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl Stone_Brushed_Khaki', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.886275 0.772549 0.521569', 'Ks 0.330000 0.330000 0.330000', 'map_Kd SkullHead/Stone_Brushed_Khaki.jpg', '', ''],
  'Skull/SkullJaw.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl Stone_Brushed_Khaki', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.886275 0.772549 0.521569', 'Ks 0.330000 0.330000 0.330000', 'map_Kd SkullJaw/Stone_Brushed_Khaki.jpg', '', 'newmtl Color_M00', 'Ka 0.000000 0.000000 0.000000', 'Kd 1.000000 1.000000 1.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'Skull/Eyeball.mtl': ['#', '## Alias OBJ Material File', '#', '', 'newmtl FrontColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 1.000000 1.000000 1.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl EyeColor', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.500000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', 'newmtl M_0137_Black', 'Ka 0.000000 0.000000 0.000000', 'Kd 0.000000 0.000000 0.000000', 'Ks 0.330000 0.330000 0.330000', '', ''],
  'controller/controller.mtl': ['# xLights generic controller enclosure', 'newmtl body', 'Ka 0.096 0.102 0.114', 'Kd 0.320 0.340 0.380', 'Ks 0.100 0.100 0.100', 'Ns 16', 'd 1.0', 'illum 2', '', 'newmtl lid', 'Ka 0.066 0.069 0.081', 'Kd 0.220 0.230 0.270', 'Ks 0.160 0.160 0.160', 'Ns 32', 'd 1.0', 'illum 2', '', 'newmtl port', 'Ka 0.039 0.039 0.045', 'Kd 0.130 0.130 0.150', 'Ks 0.050 0.050 0.050', 'Ns 8', 'd 1.0', 'illum 2', '', ''],
};
