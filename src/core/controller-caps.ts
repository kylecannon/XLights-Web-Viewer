// What the viewer needs of xLights' controller capabilities (resources/controllers,
// loaded as ControllerCaps) when a show opens:
//   - every vendor, model and variant name, with each variant's old names
//     (AltVariantNames) and its model's old names (AltNames), for the names
//     Controller::SearchForNewVendor gives a controller saved under older ones;
//   - what ModelManager::ReworkStartChannel and ControllerEthernet::SetChannelSize
//     read: whether the controller puts DMX after its pixel ports, whether
//     serial outputs need a whole universe, whether it takes a universe per
//     string, and whether it has no ports at all;
//   - which controllers run FPP, for Send to lights (src/core/ddp.ts).
//
// test/xlights-oracle.test.ts checks this table against what xLights' own
// ControllerCaps gives every variant it ships, and resolveControllerVendor
// against what xLights makes of a set of old names
// (test/fixtures/xlights-oracle/caps/controller-caps.json, written by
// tools/xlights-oracle/run.sh from the pinned commit).

export interface ReworkCaps {
  dmxAfterPixels: boolean; // ControllerCaps.cpp:440 DMXAfterPixels
  needsFullUniverseForDMX: boolean; // ControllerCaps.cpp:539 NeedsFullUniverseForDMX
  supportsUniversePerString: boolean; // ControllerCaps.cpp:435 SupportsUniversePerString
  // GetMaxPixelPort, GetMaxSerialPort, GetMaxLEDPanelMatrixPort and
  // GetMaxVirtualMatrixPort (ControllerCaps.cpp:591-667) all 0
  noPorts: boolean;
}

const DMX_AFTER_PIXELS = 1;
const NEEDS_FULL_UNIVERSE = 2;
const UNIVERSE_PER_STRING = 4;
const NO_PORTS = 8;

// A variant: its name alone (no capabilities, no old names), or
// [name, flags, AltVariantNames, AltNames of its model].
type CapsVariant = string | readonly [string, number, (readonly string[])?, (readonly string[])?];
// A model: its name alone (one variant, '', with nothing), or [name, variants].
type CapsModel = string | readonly [string, readonly CapsVariant[]];

// Vendors, their models and the models' variants, each in the order of
// resources/controllers (the files by name, then as written).
export const CONTROLLER_CAPS: readonly (readonly [string, readonly CapsModel[]])[] = [
  [
    'RGB2Go',
    [
      ['RGB2Go-Solo2Go', ['Base', 'w/ Differential Module']],
      ['RGB2Go-Duo2Go', ['2.x (ESP32)', '1.x (ESP8266)']],
      ['RGB2Go-Tetra2Go', ['Base', 'w/ Differential Module']],
      'RGB2Go-Octa2Go',
    ],
  ],
  [
    'Twinkly',
    [
      ['Twinkly Strings', ['250 RGB+W', '400 RGB+W', '600 RGB+W', '100 RGB', '250 RGB', '400 RGB', '600 RGB']],
      ['Twinkly Festoon', ['20 RGB', '40 RGB']],
      ['Twinkly Cluster', ['400 RGB']],
      ['Twinkly Icicle', ['190 RGB+W']],
      ['Twinkly Spritzer', ['200 RGB']],
      ['Twinkly Dots', ['60 RGB', '200 RGB', '400 RGB']],
      ['Twinkly Squares', ['5+1']],
      ['Twinkly Curtain', ['210 RGB+W']],
      ['Twinkly Light Wall Tree', ['2m 70 RGB+W']],
      ['Twinkly Light Tree', ['2m 300 RGB+W', '3m 450 RGB+W', '4m 750 RGB+W']],
    ],
  ],
  [
    'Advatek',
    [
      ['PixLite E4-S Mk3', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite E16-S Mk3', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite T8-S Mk3', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 4', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 4 MkII', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 16', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 16 Long Range', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 16 MkII', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
      ['PixLite 16 MkII Long Range', [['Normal', NEEDS_FULL_UNIVERSE], ['Expanded', NEEDS_FULL_UNIVERSE]]],
    ],
  ],
  ['Entec', ['Pixelator Mini PX1-8D', 'OCTO', 'Pixel OCTO', 'Pixel TRITON', 'Pixelator', 'Pixelator Mini', 'Pixel Port', 'Pixie Driver']],
  [
    'ForkInEye',
    [
      ['ESPixelStickV3', ['Pixel']],
      [
        'ESPixelStickV4',
        [
          'ESP8266',
          'ESP32',
          'Bong69',
          'BreakdanceV2',
          'ESP32_CAM',
          'D1_MINI_ETH',
          'D1_MINI',
          'DEVKITC',
          'DEVKITV_ETH',
          'DEUXQuattro_DMX',
          'KA_4',
          'KA',
          'kr_lights_msm',
          'M5Stack_Atom',
          'MH_ET_LIVE_MiniKit',
          'Octa2go_ETH',
          'Octa2go',
          'Olimex_Gateway',
          'QUINLED_Dig-Octa',
          'QUINLED_QUAD_AE_Plus_8',
          'QUINLED_QUAD',
          'QUINLED_QUAD_AE_Plus',
          'QUINLED_UNO',
          'QUINLED_UNO_AE_Plus',
          'QUINLED_UNO_ESPSV3',
          'RELAY_BOARD_x8',
          'SOLO2GO',
          'SOLO2GO_ETH',
          'TETRA2GO_ETH',
          'TETRA2GO',
          'TTGO_T8',
          'TWILIGHTLORD_ETH',
          'TWILIGHTLORD',
          'Wasatch',
          'ESP01S',
          'ESP32S3_DEVKITC',
          'ESP32S3_FH4R2',
          'ESP32S3_SEEED_XAIO',
        ],
      ],
    ],
  ],
  ['Experience Lights', ['Genius Pixel 8', 'Genius Pixel 16', 'Genius Long Range', 'Genius Pro 16 Port', 'Genius Pro 32 Port']],
  [
    'Falcon',
    [
      ['F4V2', ['No Expansion Board', 'One Expansion Board']],
      ['F4V3', ['No Expansion Board', 'One Expansion Board']],
      ['F16V2', ['No Expansion Boards', 'One Expansion Board']],
      ['F16V2R', ['No Expansion Boards', 'No Expansion + Serial Port Remotes', 'One Expansion Board']],
      ['F16V3', ['No Expansion Boards', 'No Expansion + Serial Port Remotes', 'One Expansion Board', 'One Expansion + Serial Port Remotes', 'Two Expansion Boards']],
      'F48',
      [
        'F16V4',
        [
          '16 Local Ports',
          '16 Local Ports + 2 Smart Receiver Chains',
          '16 + 16 Local Ports',
          '16 + 16 Local Ports + 2 Smart Receiver Chains',
          '16 Local Ports + 4 Smart Receiver Chains',
          '16 Local Ports + 4 + 2 Smart Receiver Chains',
          '16 + 16 + 16 Local Ports',
          '16 + 16 Local Ports + 4 Smart Receiver Chains',
          '16 + 4 Smart Receiver Chains + 16 Local Ports',
          '16 Local Ports + 4 + 4 Smart Receiver Chains',
        ],
      ],
      ['F48V4', ['4 + 4 + 4 Smart Receiver Chains', '4 + 4 Smart Receiver Chains']],
      ['F16V5', ['16 Local Ports + 4 Smart Receiver Chains']],
      ['F48V5', ['4 + 4 + 4 Smart Receiver Chains', '4 + 4 Smart Receiver Chains']],
      'PiCap V2',
      'F-Prop',
    ],
  ],
  [
    'FPP',
    [
      'FPP',
      'LED Panels',
      'Virtual Matrix',
      ['Pi4/Pi5 Virtual Matrix', [['', 0, [], ['Pi4 Virtual Matrix']]]],
      ['Pi Hat', ['2 Output RPIWS281X', '2 Output DPI', '24 Output DPI']],
      'Octoscroller',
      'RGBCape24',
      ['RGBCape48', ['Revision C', 'Revision F']],
      'F4-B',
      ['F16-B', ['No Expansion (8 Serial)', '32 Outputs (8 Serial)', '48 outputs (No Serial)']],
      ['Mirage', ['No Receivers', 'One Receiver', 'Two Receivers', 'Three Receivers', 'Four Receivers', 'Five Receivers']],
      ['FPP Player Only', [['', NO_PORTS]]],
      ['FPP Video Playing Remote Only', [['', NO_PORTS]]],
    ],
  ],
  [
    'Hanson Electronics',
    [
      'DMX18',
      'DMX2-18',
      'DMX2-24',
      'DMX36',
      'DMX36MK2',
      ['rPi-28D', ['rPi-28D', 'rPi-28D-DPIPixels', 'rPi-28D-DPIPixels-4']],
      'rPi-MFC',
      ['HE123', ['No Expansions', 'One Expansion', 'Two Expansions']],
      'HE123D',
      'rPi-P10',
      'Octoscrolla',
      'oPi8',
      'USB Dongle',
    ],
  ],
  [
    'HinksPix',
    [
      ['EasyLights Pix16', [['', DMX_AFTER_PIXELS]]],
      ['PRO V1/V2', [['', DMX_AFTER_PIXELS | UNIVERSE_PER_STRING, [], ['PRO']]]],
      ['PRO V3', [['', DMX_AFTER_PIXELS | UNIVERSE_PER_STRING, [], ['PRO80']]]],
    ],
  ],
  [
    'HolidayCoro',
    [
      ['AlphaPix 4', [['', NEEDS_FULL_UNIVERSE]]],
      ['AlphaPix 16', [['', NEEDS_FULL_UNIVERSE]]],
      'AlphaPix Flex',
    ],
  ],
  ['ILightThat', ['Baldrick 8 Port v1', 'Baldrick8', 'Baldrick17', 'BaldrickInput8', 'BaldrickSwitchy', 'BaldrickDMX', 'BaldrickEmbed', 'BaldrickScene']],
  ['J1Sys', ['P2', 'P12D', ['P12R', ['', '3.4+']], 'P12S']],
  [
    'KulpLights',
    [
      ['F32-B', ['4 Serial', '8 Serial', 'No Serial']],
      ['F40D-PB', ['4 Serial', '8 Serial', 'No Serial']],
      ['F8-B', ['4 Serial', '8 Serial', 'No Serial', '4 Serial w/Expansion', '8 Serial w/Expansion', 'No Serial w/ Expansion']],
      ['K8', ['K8-Max', 'K8-Pro', 'K8', 'K8-B', 'K8-B w/Expansion', 'K8-PB', 'K8-PB w/Expansion', 'K8-B-Scroller', 'K8-Pi', 'K8-Pi w/Expansion']],
      [
        'K16',
        [
          ['K16A-B 1.x', 0, ['K16A-B']],
          ['K16A-B 1.x w/ Expansion', 0, ['K16A-B w/ Expansion']],
          'K16A-B 2.x/3.x',
          'K16A-B 2.x/3.x w/ Expansion',
          'K16-Max',
          'K16-Pro',
          'K16',
        ],
      ],
      ['K32', ['K32A-B', 'K32-Max', 'K32-Pro', 'K32']],
      'K4-PB',
      'K40D-PB',
      'K64D-B',
      'K128D-B',
      ['K2-Pi0', ['No Expansion']],
      ['K2-Pi-Servo', ['No Expansion']],
      'OctoPlus',
      'PocketScroller',
    ],
  ],
  [
    'LOR',
    [
      ['PixCon 16', [['', NEEDS_FULL_UNIVERSE]]],
      'Pixie 2',
      'Pixie 4',
      'Pixie 8',
      'Pixie 16',
      'CTB32',
      'CTB16PC',
      'DIO32 DMX',
      'CTB08',
      'CTB04PC',
      'LOR160x',
      'LOR800',
      'Cosmic Color',
      ['PixieLink', [['', UNIVERSE_PER_STRING]]],
    ],
  ],
  ['Mattos Designs', ['Dragon 8']],
  ['MICROCYB', ['M4-PI', 'M8-PI', 'M16-PI']],
  ['Minleon', ['RGB NDB', 'RGB NDB Plus', 'RGB NDB 4', 'NDB Pro', 'WEC']],
  ['PowerDMX', ['PowerDMX-7', 'PowerDMX-49']],
  ['SanDevices', ['E6804', 'E682', 'E681', 'E680']],
  [
    'ScottNation',
    [
      ['PB16', ['No Expansion', 'Expansion', 'PI W']],
      ['PB16v2', ['No Expansion', 'Expansion', 'PI W']],
      ['BBB16', ['No Expansion', 'Expansion']],
      ['BBB16v2', ['No Expansion', 'w/Expansion']],
      'BBB16-Flex',
      'BBB16-Exp',
      'PB8DMX',
      'Pi_Zero_W_16',
      'Pi_Zero_24_Diff',
      'Pi_Zero_Expansion',
      'Pi_Expansion',
    ],
  ],
  ['Wallys Lights', ['WB1616', 'WB48']],
  ['Wasatch Pixels', ['Advanced Eight', 'Advanced Duo', ['Quad', ['Base', 'w/ Differential']]]],
  [
    'WLED',
    [
      ['WLED', ['Generic ESP8266', 'Generic ESP32']],
      'QuinLED-Dig-Octa',
      ['QuinLED-Dig-Quad', ['ESP32', 'ESP32-AE+', 'ESP8266']],
      ['QuinLED-Dig-Uno', ['ESP8266', 'ESP32', 'ESP32-AE+']],
      'QuinLED-Dig2GO',
      'E1-WiFi',
      ['E2-WiFi', ['V3']],
      ['E8-WiFi', ['E8-WiFi', 'E8-WiFi Plus']],
      'ESP3DEUXQuattro',
      ['Bong69', ['8-Port Distro (PCB v1)', '8-Port Distro (PCB v2/v3)']],
    ],
  ],
  ['Your Pixel Store', ['VIVID 8']],
];

// The controllers xLights sets up through FPP (ControllerCaps.cpp:881
// GetConfigDriver gives "FPP", from the FPP variant each is based on), so ones
// that run FPP and can be playing a show of their own: 'all' the vendor's
// models, or the ones named.
const RUNS_FPP: Readonly<Record<string, 'all' | readonly string[]>> = {
  Falcon: ['PiCap V2'],
  FPP: 'all',
  'Hanson Electronics': ['rPi-28D', 'rPi-MFC', 'HE123', 'HE123D', 'rPi-P10', 'Octoscrolla', 'oPi8'],
  KulpLights: 'all',
  MICROCYB: 'all',
  ScottNation: 'all',
  'Wallys Lights': 'all',
};

// Whether a controller of these (resolved) names runs FPP.
export function runsFpp(vendor: string, model: string): boolean {
  const models = Object.hasOwn(RUNS_FPP, vendor) ? RUNS_FPP[vendor] : [];
  return models === 'all' || models.includes(model);
}

// One variant as ControllerCaps holds it.
export interface CapsVariantRow {
  vendor: string;
  model: string;
  variant: string;
  altVariants: readonly string[]; // ControllerCaps.cpp:915 GetAlternativeVariantNames
  altNames: readonly string[]; // ControllerCaps.cpp:911 GetAlternativeNames
  flags: number;
}

// Every variant, in the order CONTROLLER_CAPS lists them.
export function capsRows(): CapsVariantRow[] {
  const rows: CapsVariantRow[] = [];
  for (const [vendor, models] of CONTROLLER_CAPS) {
    for (const m of models) {
      const [model, variants] = typeof m === 'string' ? [m, ['']] : m;
      for (const v of variants) {
        if (typeof v === 'string') rows.push({ vendor, model, variant: v, altVariants: [], altNames: [], flags: 0 });
        else rows.push({ vendor, model, variant: v[0], altVariants: v[2] ?? [], altNames: v[3] ?? [], flags: v[1] });
      }
    }
  }
  return rows;
}

// std::string's operator<, which orders ControllerCaps::__controllers: by
// byte, which for these names (all ASCII) is by code unit.
function stdLess(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// port of src-core/controllers/ControllerCaps.cpp:27 ControllerCaps::__controllers:
// a std::map of vendor to a std::map of model to the variants in file order.
let index: Map<string, Map<string, CapsVariantRow[]>> | undefined;
function capsIndex(): Map<string, Map<string, CapsVariantRow[]>> {
  if (index !== undefined) return index;
  const byVendor = new Map<string, Map<string, CapsVariantRow[]>>();
  for (const r of capsRows()) {
    let models = byVendor.get(r.vendor);
    if (models === undefined) byVendor.set(r.vendor, (models = new Map()));
    const variants = models.get(r.model);
    if (variants === undefined) models.set(r.model, [r]);
    else variants.push(r);
  }
  const sorted = new Map<string, Map<string, CapsVariantRow[]>>();
  for (const v of [...byVendor.keys()].sort(stdLess)) {
    const models = byVendor.get(v) as Map<string, CapsVariantRow[]>;
    sorted.set(v, new Map([...models.keys()].sort(stdLess).map((m) => [m, models.get(m) as CapsVariantRow[]])));
  }
  index = sorted;
  return index;
}

// port of src-core/controllers/ControllerCaps.cpp:32 FindVariant
function findVariant(variants: readonly CapsVariantRow[], variant: string): CapsVariantRow | undefined {
  if (variants.length === 1 && variant === '') return variants[0];
  return variants.find((r) => r.variant === variant) ?? variants.find((r) => r.altVariants.includes(variant));
}

// port of src-core/controllers/ControllerCaps.cpp:269 ControllerCaps::GetControllerConfig
function getControllerConfig(vendor: string, model: string, variant: string): CapsVariantRow | undefined {
  const variants = capsIndex().get(vendor)?.get(model);
  return variants === undefined ? undefined : findVariant(variants, variant);
}

// port of src-core/controllers/ControllerCaps.cpp:326 ControllerCaps::GetControllerConfigByModel
function getControllerConfigByModel(model: string, variant: string): CapsVariantRow | undefined {
  for (const models of capsIndex().values()) {
    const variants = models.get(model);
    if (variants === undefined) continue;
    const f = findVariant(variants, variant);
    if (f !== undefined) return f;
  }
  return undefined;
}

// port of src-core/controllers/ControllerCaps.cpp:341 ControllerCaps::GetControllerConfigByAlternateName
function getControllerConfigByAlternateName(vendor: string, model: string, variant: string): CapsVariantRow | undefined {
  const models = capsIndex().get(vendor);
  if (models === undefined) return undefined;
  for (const variants of models.values()) {
    for (const r of variants) {
      if (r.altNames.includes(model) && r.variant === variant) return r;
    }
  }
  // did not find new model/variant, see if the model itself has become a variant
  if (model !== '') {
    for (const variants of models.values()) {
      for (const r of variants) {
        if (r.variant === model) return r;
      }
    }
  }
  return undefined;
}

// port of src-core/outputs/Controller.cpp:411 Controller::SearchForNewVendor,
// which every controller runs as it loads (Controller.cpp:133). It is called
// with the controller's own vendor, model and variant by reference, so the
// old-name lookup sees what the lookup across vendors wrote.
// Returns [vendor, model, variant] as xLights then has them.
export function resolveControllerVendor(vendor: string, model: string, variant: string): [string, string, string] {
  let v = vendor;
  let m = model;
  let va = variant;
  const cap = getControllerConfig(v, m, va);
  if (cap !== undefined) {
    // it may have resolved through a variant that has since been renamed
    if (va !== '' && cap.variant !== va) va = cap.variant;
    return [v, m, va];
  }
  // look for controller in other "vendors" if branding changes
  const newcap = getControllerConfigByModel(m, va);
  if (newcap !== undefined && v !== newcap.vendor) [v, m, va] = [newcap.vendor, newcap.model, newcap.variant];
  const newcap2 = getControllerConfigByAlternateName(v, m, va);
  if (newcap2 !== undefined && m !== newcap2.model) [v, m, va] = [newcap2.vendor, newcap2.model, newcap2.variant];
  return [v, m, va];
}

// Whether xLights' controller list has a controller of these (resolved)
// names (GetControllerConfig finds one), whatever its capabilities.
export function controllerListed(vendor: string, model: string, variant: string): boolean {
  return getControllerConfig(vendor, model, variant) !== undefined;
}

// The capabilities ReworkStartChannel reads of a controller with these
// (resolved) names, through GetControllerConfig. undefined when xLights has
// none, or none of the four.
export function controllerCaps(vendor: string, model: string, variant: string): ReworkCaps | undefined {
  const found = getControllerConfig(vendor, model, variant);
  if (found === undefined || found.flags === 0) return undefined;
  const flags = found.flags;
  return {
    dmxAfterPixels: (flags & DMX_AFTER_PIXELS) !== 0,
    needsFullUniverseForDMX: (flags & NEEDS_FULL_UNIVERSE) !== 0,
    supportsUniversePerString: (flags & UNIVERSE_PER_STRING) !== 0,
    noPorts: (flags & NO_PORTS) !== 0,
  };
}
