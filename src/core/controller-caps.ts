// The part of a controller's capabilities (xLights' resources/controllers,
// loaded as ControllerCaps) that ModelManager::ReworkStartChannel and
// ControllerEthernet::SetChannelSize read when a show opens: whether the
// controller puts DMX after its pixel ports, whether serial outputs need a
// whole universe, whether it takes a universe per string, and whether it has
// no ports at all.
//
// A controller whose Vendor, Model and Variant name nothing, or name a variant
// with none of the four, behaves as the one with no capabilities in all of
// those, so only the models that have a variant with one of them are listed
// (every variant of such a model, since the variant name picks the row).
// test/xlights-oracle.test.ts checks this list against the capabilities
// xLights' own ControllerCaps gives every variant it ships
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

// [Vendor, Model, Variant, AltVariantNames, flags]
export type CapsRow = readonly [string, string, string, readonly string[], number];

export const CONTROLLER_CAPS: readonly CapsRow[] = [
  ['Advatek', 'PixLite E4-S Mk3', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite E4-S Mk3', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite E16-S Mk3', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite E16-S Mk3', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite T8-S Mk3', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite T8-S Mk3', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 4', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 4', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 4 MkII', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 4 MkII', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 Long Range', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 Long Range', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 MkII', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 MkII', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 MkII Long Range', 'Normal', [], NEEDS_FULL_UNIVERSE],
  ['Advatek', 'PixLite 16 MkII Long Range', 'Expanded', [], NEEDS_FULL_UNIVERSE],
  ['FPP', 'FPP Player Only', '', [], NO_PORTS],
  ['FPP', 'FPP Video Playing Remote Only', '', [], NO_PORTS],
  ['HinksPix', 'EasyLights Pix16', '', [], DMX_AFTER_PIXELS],
  ['HinksPix', 'PRO V1/V2', '', [], DMX_AFTER_PIXELS | UNIVERSE_PER_STRING],
  ['HinksPix', 'PRO V3', '', [], DMX_AFTER_PIXELS | UNIVERSE_PER_STRING],
  ['HolidayCoro', 'AlphaPix 4', '', [], NEEDS_FULL_UNIVERSE],
  ['HolidayCoro', 'AlphaPix 16', '', [], NEEDS_FULL_UNIVERSE],
  ['LOR', 'PixCon 16', '', [], NEEDS_FULL_UNIVERSE],
  ['LOR', 'PixieLink', '', [], UNIVERSE_PER_STRING],
];

// port of src-core/controllers/ControllerCaps.cpp:269 GetControllerConfig with
// :32 FindVariant: the model's variants in file order; the only variant when
// the name is empty, else the one of that name, else the one that lists the
// name as an old one. undefined when xLights has none, or none of the four.
export function controllerCaps(vendor: string, model: string, variant: string): ReworkCaps | undefined {
  const variants = CONTROLLER_CAPS.filter((r) => r[0] === vendor && r[1] === model);
  if (variants.length === 0) return undefined;
  const found =
    variants.length === 1 && variant === ''
      ? variants[0]
      : (variants.find((r) => r[2] === variant) ?? variants.find((r) => r[3].includes(variant)));
  if (found === undefined) return undefined;
  const flags = found[4];
  return {
    dmxAfterPixels: (flags & DMX_AFTER_PIXELS) !== 0,
    needsFullUniverseForDMX: (flags & NEEDS_FULL_UNIVERSE) !== 0,
    supportsUniversePerString: (flags & UNIVERSE_PER_STRING) !== 0,
    noPorts: (flags & NO_PORTS) !== 0,
  };
}
