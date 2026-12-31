import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mat4Identity } from '../src/core/math.ts';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXml, child, children } from '../src/core/xml.ts';
import type { XmlElement } from '../src/core/xml.ts';
import type { BuiltModel, BuildContext, ModelBuilder } from '../src/core/geometry/types.ts';
import { UnsupportedModelError } from '../src/core/geometry/types.ts';
import { loadLayout } from '../src/core/layout.ts';
import type { Layout } from '../src/core/layout.ts';

const fixtures = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures');
const readFixture = (name: string): XmlElement => parseXml(fs.readFileSync(path.join(fixtures, name), 'utf8'));

// n nodes, one light each, node i at channel offset i * channelsPerNode.
function fakeModel(n: number, ctx: BuildContext): BuiltModel {
  const nodes = [];
  for (let i = 0; i < n; i++) nodes.push({ offset: i * ctx.channelsPerNode, coords: [[i, 0, 0] as [number, number, number]] });
  return { nodes, channelCount: n * ctx.channelsPerNode, warnings: [], placement: { matrix: mat4Identity(), centre: [0, 0, 0], span: 2 } };
}

const fake: ModelBuilder = (el, ctx) => fakeModel(Number(el.attrs.TestNodes ?? '1'), ctx);

const fakeBuilders: Record<string, ModelBuilder> = {
  'Single Line': fake,
  'Poly Line': fake,
  Custom: fake,
  Arches: fake,
  Tree: fake,
  'Window Frame': fake,
};

function xrgb(models: string, extra = ''): XmlElement {
  return parseXml(`<xrgb><models type="rgb_effects">${models}</models>${extra}</xrgb>`);
}

function byName(layout: Layout, name: string) {
  const m = layout.models.find((x) => x.name === name);
  assert.ok(m, `model ${name} is in the layout`);
  return m;
}

function skippedReason(layout: Layout, name: string): string {
  const s = layout.skipped.find((x) => x.name === name);
  assert.ok(s, `model ${name} is skipped`);
  return s.reason;
}

test('every start-channel form resolves against the controllers in file order', () => {
  const layout = loadLayout(readFixture('layout-channels.xml'), readFixture('layout-networks.xml'), fakeBuilders);
  assert.deepEqual(layout.skipped, []);
  const start = (name: string) => byName(layout, name).startChannel;
  assert.equal(start('Plain'), 99); // plain N
  assert.equal(start('Ctl'), 1026); // !Controller:N, DDP Ctl starts at 1023
  assert.equal(start('Univ'), 512); // #universe:chan, E131 universe 2 starts at 511
  assert.equal(start('IpUniv'), 9); // #ip:universe:chan, controller IP cleaned from 010.000.000.001
  assert.equal(start('DdpUniv'), 1022); // DDP output universe defaults to 1
  assert.equal(start('NullUniv'), 2022); // NULL output universe is its Id
  assert.equal(start('SerialUniv'), 2125); // serial output universe is the controller Id
  assert.equal(start('After'), 99 + 30); // >Model:1 is the channel after the model
  assert.equal(start('AfterGap'), 99 + 30 + 2);
  assert.equal(start('FromStart'), 99 + 3); // @Model:4
  assert.equal(start('Q Lt'), 99 + 30); // <Model:1, resolved because Plain sorts first
  assert.equal(start('Padded'), 19); // names trimmed on both sides
  // Player Only controllers and unknown controllers fall back to channel 1, with a warning
  assert.equal(start('Player'), 0);
  assert.equal(start('NoSuchCtl'), 0);
  assert.match(byName(layout, 'Player').built.warnings.join('\n'), /could not be computed/);
  assert.match(byName(layout, 'NoSuchCtl').built.warnings.join('\n'), /could not be computed/);
  assert.deepEqual(byName(layout, 'Plain').built.warnings, []);
});

test('chained models resolve in dependency order, whatever their name order', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="a1" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">a2:1" TestNodes="5"/>
      <model name="a2" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">a3:1" TestNodes="5"/>
      <model name="a3" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="@a4:11" TestNodes="5"/>
      <model name="a4" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="1" TestNodes="1"/>
      <model name="A0" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="&lt;a4:1" TestNodes="1"/>`),
    undefined,
    fakeBuilders,
  );
  assert.deepEqual(layout.skipped, []);
  assert.equal(byName(layout, 'a4').startChannel, 0);
  assert.equal(byName(layout, 'a3').startChannel, 10);
  assert.equal(byName(layout, 'a2').startChannel, 25);
  assert.equal(byName(layout, 'a1').startChannel, 40);
  // '<' is resolved in the first pass in name order; A0 sorts before a4, so
  // xLights cannot compute it and falls back to the number after the colon.
  assert.equal(byName(layout, 'A0').startChannel, 0);
  assert.match(byName(layout, 'A0').built.warnings.join('\n'), /could not be computed/);
});

test('a chain cycle is skipped, and so is anything chained to it', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="X" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">Y:1"/>
      <model name="Y" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="@X:1"/>
      <model name="W" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">X:1"/>
      <model name="Self" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">Self:1"/>
      <model name="Ok" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="7"/>`),
    undefined,
    fakeBuilders,
  );
  assert.deepEqual(layout.models.map((m) => m.name), ['Ok']);
  assert.match(skippedReason(layout, 'X'), /cycle: X -> Y -> X/);
  assert.match(skippedReason(layout, 'Y'), /cycle: Y -> X -> Y/);
  assert.match(skippedReason(layout, 'Self'), /cycle: Self -> Self/);
  assert.match(skippedReason(layout, 'W'), /depends on skipped model "X"/);
});

test('a missing builder or a failing builder skips the model and its dependents, not the others', () => {
  const builders: Record<string, ModelBuilder> = {
    ...fakeBuilders,
    Circle: () => {
      throw new UnsupportedModelError('InsideOut="1" is not supported');
    },
    Icicles: () => {
      throw new RangeError('boom');
    },
  };
  const layout = loadLayout(
    xrgb(`
      <model name="StarA" DisplayAs="Star" LayoutGroup="Default" StartChannel="1"/>
      <model name="AfterStar" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">StarA:1"/>
      <model name="AfterAfter" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="@AfterStar:1"/>
      <model name="Circ" DisplayAs="Circle" LayoutGroup="Default" StartChannel="1"/>
      <model name="Ice" DisplayAs="Icicles" LayoutGroup="Default" StartChannel="1"/>
      <model name="Odd" DisplayAs="Spaceship" LayoutGroup="Default" StartChannel="1"/>
      <model name="Blank" DisplayAs="" LayoutGroup="Default" StartChannel="1"/>
      <model name="Ghostly" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">Ghost:1"/>
      <model name="Fine" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="5"/>`),
    undefined,
    builders,
  );
  assert.deepEqual(layout.models.map((m) => m.name), ['Fine']);
  assert.equal(byName(layout, 'Fine').startChannel, 4);
  assert.equal(skippedReason(layout, 'StarA'), 'no builder for DisplayAs "Star"');
  assert.equal(
    skippedReason(layout, 'AfterStar'),
    'start channel ">StarA:1" depends on skipped model "StarA" (no builder for DisplayAs "Star")',
  );
  assert.match(skippedReason(layout, 'AfterAfter'), /depends on skipped model "AfterStar"/);
  assert.equal(skippedReason(layout, 'Circ'), 'unsupported: InsideOut="1" is not supported');
  assert.equal(skippedReason(layout, 'Ice'), 'builder error: boom');
  assert.equal(skippedReason(layout, 'Odd'), 'Unknown model type: Spaceship');
  assert.equal(skippedReason(layout, 'Blank'), 'Model has an empty DisplayAs attribute');
  assert.match(skippedReason(layout, 'Ghostly'), /depends on model "Ghost", which does not exist/);
  assert.equal(layout.skipped.find((s) => s.name === 'StarA')?.displayAs, 'Star');
});

test('builders are found by DisplayAs, then by the factory key', () => {
  const seen: string[] = [];
  const tree: ModelBuilder = (el, ctx) => {
    seen.push(`tree:${el.attrs.name}`);
    return fakeModel(1, ctx);
  };
  const vert: ModelBuilder = (el, ctx) => {
    seen.push(`vert:${el.attrs.name}`);
    return fakeModel(1, ctx);
  };
  const layout = loadLayout(
    xrgb(`
      <model name="T360" DisplayAs="Tree 360" LayoutGroup="Default"/>
      <model name="VM" DisplayAs="Vert Matrix" LayoutGroup="Default"/>
      <model name="Proto" DisplayAs="constructor" LayoutGroup="Default"/>`),
    undefined,
    { Tree: tree, 'Vert Matrix': vert },
  );
  assert.deepEqual(seen.sort(), ['tree:T360', 'vert:VM']);
  assert.equal(byName(layout, 'T360').displayAs, 'Tree 360');
  assert.equal(skippedReason(layout, 'Proto'), 'Unknown model type: constructor');
});

test('a model chained onto a "No Controller" model cannot be computed; @ onto it can', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="NC" DisplayAs="Single Line" LayoutGroup="Default" Controller="No Controller" StartChannel="50" TestNodes="2"/>
      <model name="Chained" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">NC:3"/>
      <model name="Anchored" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="@NC:2"/>`),
    undefined,
    fakeBuilders,
  );
  // no networks file: the controllers are not known, so NC keeps the channel the file gives it
  assert.equal(byName(layout, 'NC').startChannel, 49);
  assert.equal(byName(layout, 'Chained').startChannel, 2); // xLights' fallback: the number after the colon
  assert.match(byName(layout, 'Chained').built.warnings.join('\n'), /could not be computed/);
  assert.equal(byName(layout, 'Anchored').startChannel, 50);
  assert.deepEqual(byName(layout, 'Anchored').built.warnings, []);
  assert.match(layout.notes.join('\n'), /No Controller keep the start channels the file gives them.*: there is no xlights_networks\.xml/);
});

test('with a networks file, ReworkStartChannel puts a model on No Controller after every channel in use', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="NC" DisplayAs="Single Line" LayoutGroup="Default" Controller="No Controller" StartChannel="50" TestNodes="2"/>
      <model name="Anchored" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="@NC:2"/>`),
    parseXml('<Networks><Controller Name="C" Type="Ethernet" IP="192.0.2.80" Protocol="DDP"><network NetworkType="DDP" ComPort="192.0.2.80" MaxChannels="30"/></Controller></Networks>'),
    fakeBuilders,
  );
  // C holds channels 1-30, so NC starts at 31 (0-based 30) and Anchored one after it
  assert.equal(byName(layout, 'NC').startChannel, 30);
  assert.equal(byName(layout, 'Anchored').startChannel, 31);
  // nothing is kept as the file has it; the two moves are noted
  assert.deepEqual(layout.notes, [
    'Laid out as xLights lays out controller ports (ReworkStartChannel): 2 models moved from the start channels the file gives: Anchored 51 -> 32, NC 50 -> 31.',
  ]);
});

test('the house preview shows Default and All Previews models, then members of groups in those', () => {
  const layout = loadLayout(
    xrgb(
      `
      <model name="P2" DisplayAs="Single Line" LayoutGroup="All Previews"/>
      <model name="P1" DisplayAs="Single Line" LayoutGroup="Default"/>
      <model name="P3" DisplayAs="Single Line" LayoutGroup="Unassigned"/>
      <model name="P4" DisplayAs="Single Line" LayoutGroup="Yard"/>
      <model name="P5" DisplayAs="Single Line"/>
      <model name="P6" DisplayAs="Single Line" LayoutGroup="Unassigned"><subModel name="Sub" layout="horizontal" type="ranges" line0="1"/></model>
      <model name="P7" DisplayAs="Single Line" LayoutGroup="Default" Active="0"/>
      <model name="P8" DisplayAs="Single Line" LayoutGroup="Unassigned"/>
      <model name="Hidden" DisplayAs="Single Line" LayoutGroup="Unassigned"/>
      <model name="Broken" DisplayAs="Star" LayoutGroup="Unassigned"/>`,
      `<modelGroups type="rgb_effects">
        <modelGroup name="G1" DisplayAs="ModelGroup" LayoutGroup="Default" models="P3, G3,P6/Sub,P1,Nope,Broken"/>
        <modelGroup name="G2" DisplayAs="ModelGroup" LayoutGroup="Yard" models="P4,Hidden"/>
        <modelGroup name="G3" DisplayAs="ModelGroup" LayoutGroup="Unassigned" models="P5,G1"/>
        <modelGroup name="G0" DisplayAs="ModelGroup" LayoutGroup="All Previews" models="P8"/>
      </modelGroups>`,
    ),
    undefined,
    fakeBuilders,
  );
  // direct members in name order, then groups in name order (G0, G1), members in member order
  assert.deepEqual(layout.models.map((m) => m.name), ['P1', 'P2', 'P7', 'P8', 'P3', 'P5', 'P6']);
  assert.equal(byName(layout, 'P5').layoutGroup, 'Unassigned'); // the default when the attribute is missing
  // Active="0" stays in the list; the renderer hides it, as Model::DisplayModelOnWindow does
  assert.equal(byName(layout, 'P7').active, false);
  assert.equal(byName(layout, 'P1').active, true);
  // a model that failed to build is reported only because a visible group holds it
  assert.deepEqual(layout.skipped.map((s) => s.name), ['Broken']);
});

test('ModelBrightness without a dimmingCurve, and a dimmingCurve that wins over it', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="Legacy" DisplayAs="Single Line" LayoutGroup="Default" ModelBrightness="-20"/>
      <model name="Zero" DisplayAs="Single Line" LayoutGroup="Default" ModelBrightness="0"/>
      <model name="Empty" DisplayAs="Single Line" LayoutGroup="Default" ModelBrightness=""/>
      <model name="Curve" DisplayAs="Single Line" LayoutGroup="Default" ModelBrightness="40"><dimmingCurve><all brightness="0" gamma="2.2"/></dimmingCurve></model>
      <model name="Cleared" DisplayAs="Single Line" LayoutGroup="Default" ModelBrightness="40"><dimmingCurve/></model>
      <model name="Plain" DisplayAs="Single Line" LayoutGroup="Default"/>`),
    undefined,
    fakeBuilders,
  );
  assert.equal(byName(layout, 'Legacy').modelBrightness, -20);
  assert.equal(byName(layout, 'Legacy').dimmingCurve, undefined);
  assert.equal(byName(layout, 'Zero').modelBrightness, undefined);
  assert.equal(byName(layout, 'Empty').modelBrightness, undefined);
  const curve = byName(layout, 'Curve');
  assert.equal(curve.modelBrightness, undefined);
  assert.equal(curve.dimmingCurve?.children[0].attrs.gamma, '2.2');
  assert.equal(byName(layout, 'Cleared').dimmingCurve, undefined);
  assert.equal(byName(layout, 'Cleared').modelBrightness, undefined);
  assert.equal(byName(layout, 'Plain').modelBrightness, undefined);
  assert.equal(byName(layout, 'Plain').dimmingCurve, undefined);
});

test('common model attributes, their defaults, and the build context', () => {
  const contexts = new Map<string, BuildContext>();
  const spy: ModelBuilder = (el, ctx) => {
    const { stringStarts, ...rest } = ctx;
    assert.equal(typeof stringStarts, 'function');
    contexts.set(el.attrs.name, rest);
    return fakeModel(2, ctx);
  };
  const layout = loadLayout(
    xrgb(
      `
      <model name="  Full  " DisplayAs="Custom" LayoutGroup="Default" StringType="Single Color Red" RGBWHandling="R=G=B-&gt;W"
        CustomColor="#FF8000" Antialias="3" PixelSize="7" Transparency="20" BlackTransparency="30" SourceVersion="2025.10"/>
      <model name="Defaults" DisplayAs="Custom" LayoutGroup="Default"/>
      <model name="Super" DisplayAs="Custom" LayoutGroup="Default" StringType="Superstring" SuperStringColour0="#FF0000" SuperStringColour1="#00FF00" SuperStringColour3="#0000FF" Antialias="junk"/>`,
      `<settings><LayoutMode3D value="1"/><previewWidth value="1920"/><xlightsVersion value="2026.21"/></settings>`,
    ),
    undefined,
    { Custom: spy },
  );
  const full = byName(layout, 'Full');
  assert.equal(full.stringType, 'Single Color Red');
  assert.equal(full.channelsPerNode, 1);
  assert.equal(full.rgbwHandling, 'R=G=B->W');
  assert.equal(full.customColor, '#FF8000');
  assert.equal(full.pixelStyle, 3);
  assert.equal(full.pixelSize, 7);
  assert.equal(full.transparency, 20);
  assert.equal(full.blackTransparency, 30);
  assert.equal(full.element.attrs.name, '  Full  ');
  assert.deepEqual(contexts.get('  Full  '), { channelsPerNode: 1, nodeChannels: 1, is3d: true, xlightsVersion: '2025.10' });

  const d = byName(layout, 'Defaults');
  assert.equal(d.stringType, 'RGB Nodes');
  assert.equal(d.channelsPerNode, 3);
  assert.equal(d.rgbwHandling, '');
  assert.equal(d.customColor, '#000000');
  assert.equal(d.pixelStyle, 1);
  assert.equal(d.pixelSize, 2);
  assert.equal(d.transparency, 0);
  assert.equal(d.blackTransparency, 0);
  assert.equal(d.active, true);
  assert.equal(d.startChannel, 0); // StartChannel defaults to "1"
  assert.deepEqual(contexts.get('Defaults'), { channelsPerNode: 3, nodeChannels: 3, is3d: true, xlightsVersion: '' });

  const s = byName(layout, 'Super');
  assert.deepEqual(s.superStringColours, ['#FF0000', '#00FF00']); // stops at the first gap
  assert.equal(s.channelsPerNode, 2);
  assert.equal(s.pixelStyle, 0); // pugi as_int of a non-number is 0, not the default

  assert.equal(layout.is3d, true);
  assert.equal(layout.xlightsVersion, '2026.21');
  assert.equal(layout.settings.previewWidth, '1920');
});

test('settings, saved cameras and view objects', () => {
  const layout = loadLayout(
    xrgb(
      '',
      `<view_objects>
        <view_object name="Zed" DisplayAs="Mesh" LayoutGroup="Other" ObjFile="a.obj"/>
        <view_object name=" Grid " DisplayAs="Gridlines"/>
        <view_object name="Mystery" DisplayAs="Hologram"/>
        <view_object name="" DisplayAs="Mesh"/>
        <view_object name="Zed" DisplayAs="Mesh" ObjFile="b.obj"/>
      </view_objects>
      <Viewpoints>
        <Camera name="Front &amp;amp; Side&amp;#9;" posX="1" posY="2" posZ="3" angleX="21" angleY="301" angleZ="5" distance="-1500" zoom="0.75" panx="-12.5" pany="44.25" panz="-7.125" zoom_corrx="0.25" zoom_corry="-0.5" is_3d="1"/>
        <Camera angleX="45" distance="-3210" zoom="2"/>
        <DefaultCamera3D name="DEFAULT3D" is_3d="1"/>
      </Viewpoints>
      <settings><LayoutMode3D value="0"/><previewHeight value="720"/></settings>`,
    ),
    undefined,
    fakeBuilders,
  );
  assert.equal(layout.is3d, false);
  assert.equal(layout.xlightsVersion, '');
  assert.deepEqual(layout.settings, { LayoutMode3D: '0', previewHeight: '720' });

  assert.equal(layout.cameras.length, 2);
  assert.deepEqual(layout.cameras[0], {
    name: 'Front & Side\t', // UnXmlSafe on top of the XML decoding
    is3d: true,
    posX: 1,
    posY: 2,
    posZ: 3,
    angleX: 21,
    angleY: 301,
    angleZ: 5,
    distance: -1500,
    zoom: 0.75,
    panX: -12.5,
    panY: 44.25,
    panZ: -7.125,
    zoomCorrX: 0.25,
    zoomCorrY: -0.5,
  });
  const c2 = layout.cameras[1];
  assert.equal(c2.name, 'Camera'); // no name: the element name, as for early files
  assert.equal(c2.is3d, false);
  assert.equal(c2.angleZ, 0);
  assert.equal(c2.distance, -3210);

  // name order, later duplicate wins, every view object is in "Default", unknown types dropped
  assert.deepEqual(
    layout.viewObjects.map((v) => [v.name, v.displayAs, v.layoutGroup, v.element.attrs.ObjFile]),
    [
      ['Grid', 'Gridlines', 'Default', undefined],
      ['Zed', 'Mesh', 'Default', 'b.obj'],
    ],
  );
});

test('a ModelGroup is never a model, even under <models>', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="Grp" DisplayAs="ModelGroup" LayoutGroup="Default" models="M"/>
      <model name="M" DisplayAs="Single Line" LayoutGroup="Unassigned"/>`),
    undefined,
    fakeBuilders,
  );
  assert.deepEqual(layout.models.map((m) => m.name), ['M']);
  assert.deepEqual(layout.skipped, []);
});

test('a duplicate model name keeps the later model', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="Dup" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="1"/>
      <model name="Dup " DisplayAs="Single Line" LayoutGroup="Default" StartChannel="9"/>`),
    undefined,
    fakeBuilders,
  );
  assert.equal(layout.models.length, 1);
  assert.equal(byName(layout, 'Dup').startChannel, 8);
  assert.match(skippedReason(layout, 'Dup'), /duplicate model name/);
});

test('files older than rgbeffects version 0006 take layout groups from MyDisplay and selected groups', () => {
  const layout = loadLayout(
    xrgb(
      `
      <model name="Shown" DisplayAs="Single Line" MyDisplay="1" LayoutGroup="Yard" Antialias="0"/>
      <model name="InGroup" DisplayAs="Single Line" MyDisplay="1" Antialias="2"/>
      <model name="Off" DisplayAs="Single Line" MyDisplay="0"/>`,
      `<effects version="0004"/>
      <modelGroups><modelGroup name="Sel" selected="1" models="InGroup"/><modelGroup name="NotSel" models="Off"/></modelGroups>`,
    ),
    undefined,
    fakeBuilders,
  );
  // a selected group exists, so only its members stay in Default
  assert.deepEqual(layout.models.map((m) => m.name), ['InGroup']);
  assert.equal(byName(layout, 'InGroup').layoutGroup, 'Default');
  assert.equal(byName(layout, 'InGroup').pixelStyle, 2);

  const old = loadLayout(
    xrgb(`<model name="Shown" DisplayAs="Single Line" MyDisplay="1" Antialias="0"/>`, '<effects version="0004"/>'),
    undefined,
    fakeBuilders,
  );
  assert.equal(byName(old, 'Shown').layoutGroup, 'Default');
  assert.equal(byName(old, 'Shown').pixelStyle, 1); // Antialias="0" became "1" before version 0005
});

test('a legacy networks file leaves output:channel start channels unresolved', () => {
  const layout = loadLayout(
    xrgb(`
      <model name="Old" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="2:1"/>
      <model name="Abs" DisplayAs="Single Line" LayoutGroup="Default" StartChannel="12"/>
      <model name="Chain" DisplayAs="Single Line" LayoutGroup="Default" StartChannel=">Abs:1"/>`),
    parseXml('<Networks><network NetworkType="E131" ComPort="1.2.3.4" BaudRate="1" MaxChannels="512"/></Networks>'),
    fakeBuilders,
  );
  assert.deepEqual(layout.models.map((m) => [m.name, m.startChannel]), [
    ['Abs', 11],
    ['Chain', 14],
  ]);
  assert.match(skippedReason(layout, 'Old'), /legacy networks conversion/);
});

test('the root element must be <xrgb>', () => {
  assert.throws(() => loadLayout(parseXml('<Networks/>'), undefined, fakeBuilders), /not an xLights layout/);
});

// Node counts of the owner's 27 models, in ascending start-channel order. No
// names: the fake builder finds a model's count from where its start channel
// sorts among all of them.
const OWNER_NODE_COUNTS = [
  90, 150, 150, 150, 99, 99, 99, 99, 150, 150, 4, 71, 33, 46, 4, 48, 2, 96, 4, 48, 2, 57, 112, 800, 50, 50, 50,
];
// The channel ranges (0-based start, count) the owner's .fseq files store.
const FSEQ_RANGES: [number, number][] = [
  [0, 4326],
  [4332, 288],
  [4632, 144],
  [4782, 3357],
];

// The 1-based number a "!Controller:N" or plain start channel names.
function declaredStart(sc: string): number {
  const m = /^!([^:]+):(\d+)$/.exec(sc) ?? /^()(\d+)$/.exec(sc);
  assert.ok(m, `start channel ${sc} is "!Controller:N" or a plain number`);
  return Number(m[2]);
}

test('owner show layout (XLWV_SHOW)', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW not set');
    return;
  }
  const rgb = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  const net = parseXml(fs.readFileSync(path.join(show, 'xlights_networks.xml'), 'utf8'));

  const modelEls = children(child(rgb, 'models') as XmlElement, 'model');
  const starts = modelEls.map((e) => declaredStart(e.attrs.StartChannel)).sort((a, b) => a - b);
  assert.equal(starts.length, OWNER_NODE_COUNTS.length);
  const owner: ModelBuilder = (el, ctx) => {
    const i = starts.indexOf(declaredStart(el.attrs.StartChannel));
    return fakeModel(OWNER_NODE_COUNTS[i], ctx);
  };
  const builders: Record<string, ModelBuilder> = {};
  for (const e of modelEls) builders[e.attrs.DisplayAs] = owner;

  const layout = loadLayout(rgb, net, builders);
  assert.deepEqual(layout.skipped, []);
  assert.equal(layout.models.length, 27);
  for (const m of layout.models) {
    assert.equal(m.startChannel, declaredStart(m.element.attrs.StartChannel) - 1, m.name);
    assert.equal(m.channelsPerNode, 3, m.name);
    assert.equal(m.active, true, m.name);
    assert.deepEqual(m.built.warnings, [], m.name);
  }

  // the models tile channels 0..8138 with no gap or overlap
  const sorted = [...layout.models].sort((a, b) => a.startChannel - b.startChannel);
  let next = 0;
  for (const m of sorted) {
    assert.equal(m.startChannel, next, m.name);
    next = m.startChannel + m.built.channelCount;
  }
  assert.equal(next, 8139);

  // every model lies wholly inside or wholly outside the .fseq ranges; the
  // three outside are Single Lines and fill the three gaps exactly
  const inside = (s: number, n: number) => FSEQ_RANGES.some(([a, c]) => s >= a && s + n <= a + c);
  const outside = sorted.filter((m) => !inside(m.startChannel, m.built.channelCount));
  assert.equal(outside.length, 3);
  assert.ok(outside.every((m) => m.displayAs === 'Single Line'));
  assert.deepEqual(
    outside.map((m) => [m.startChannel, m.built.channelCount]),
    [
      [4326, 6],
      [4620, 12],
      [4776, 6],
    ],
  );

  const counts: Record<string, number> = {};
  for (const m of layout.models) counts[m.displayAs] = (counts[m.displayAs] ?? 0) + 1;
  assert.deepEqual(counts, { Custom: 8, 'Single Line': 6, Arches: 5, 'Poly Line': 4, 'Window Frame': 3, Tree: 1 });
  assert.equal(layout.models.filter((m) => m.dimmingCurve !== undefined).length, 24);

  assert.equal(layout.is3d, true);
  assert.match(layout.xlightsVersion, /^20\d\d\.\d+/);
  assert.equal(layout.cameras.length, 2);
  for (const c of layout.cameras) {
    assert.ok(c.name.length > 0);
    assert.equal(c.is3d, true);
    for (const v of [c.posX, c.posY, c.posZ, c.angleX, c.angleY, c.angleZ, c.distance, c.zoom, c.panX, c.panY, c.panZ]) {
      assert.ok(Number.isFinite(v));
    }
    assert.ok(c.distance < 0);
    assert.ok(c.zoom > 0);
  }
  const voTypes = layout.viewObjects.map((v) => v.displayAs).sort();
  assert.deepEqual(voTypes, ['Gridlines', 'Mesh']);
});

test('a submodel that repeats a wide range resolves at once, however many times and however many chain to it', () => {
  // A 65 KB layout of these froze the tab for 41 s: every range was walked
  // node by node, in every pass. "Rest" never holds node 1, so a walk that
  // stops at the whole parent does not stop.
  const NODES = 50_000;
  const MANY = 200;
  const wide = (from: number): string => new Array<string>(2000).fill(`${from}-2000000000`).join(',');
  const sub = (name: string, range: string): string => `<subModel name="${name}" layout="horizontal" type="ranges" line0="${range}"/>`;
  const chain = (name: string, start: string): string =>
    `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="${start}"/>`;
  const subs = sub('All', wide(1)) + sub('Rest', wide(2)) + sub('Bits', `9-10,${wide(40_000)},7,3-4`);
  const chains = ['All', 'Rest', 'Bits'].flatMap((s) => [chain(`At ${s}`, `@Wall/${s}:1`), chain(`After ${s}`, `>Wall/${s}:1`)]);
  for (let i = 0; i < MANY; i++) chains.push(chain(`Many ${i}`, '@Wall/Rest:1'));
  const xml = xrgb(`<model name="Wall" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="61" TestNodes="${NODES}">${subs}</model>${chains.join('')}`);
  const t0 = performance.now();
  const layout = loadLayout(xml, undefined, fakeBuilders);
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `loaded in ${ms.toFixed(0)} ms`);
  const at = (name: string): number => byName(layout, name).startChannel; // 0-based
  assert.deepEqual([at('At All'), at('At Rest'), at('At Bits'), at('Many 199')], [60, 63, 66, 63]);
  assert.deepEqual([at('After All'), at('After Rest'), at('After Bits')], [60 + NODES * 3, 60 + NODES * 3, 60 + NODES * 3]);
});

test('a submodel range far past its parent resolves at once, to the nodes the parent has', () => {
  // Each "Huge" range holds the same parent nodes as its "Fits" twin: a
  // chain to either must land on the same channel. Walking 1-2000000000
  // node by node froze the tab.
  const sub = (name: string, range: string) => `<subModel name="${name}" layout="horizontal" type="ranges" line0="${range}"/>`;
  const chain = (name: string, start: string) =>
    `<model name="${name}" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="${start}"/>`;
  const pairs = [
    ['Huge', '1-2000000000', 'Fits', '1-10'],
    ['Huge Back', '2000000000-1', 'Fits Back', '10-1'],
    ['Huge Tail', '8-2000000000', 'Fits Tail', '8-10'],
    ['Huge Lines', '3,2-2100000000', 'Fits Lines', '3,2-10'],
  ];
  const subs = pairs.map(([h, hr, f, fr]) => sub(h, hr) + sub(f, fr)).join('');
  const chains = pairs
    .flatMap(([h, , f]) => [chain(`After ${h}`, `>Rail/${h}:1`), chain(`After ${f}`, `>Rail/${f}:1`), chain(`At ${h}`, `@Rail/${h}:1`), chain(`At ${f}`, `@Rail/${f}:1`)])
    .join('');
  const t0 = performance.now();
  const layout = loadLayout(
    xrgb(`<model name="Rail" DisplayAs="Single Line" LayoutGroup="Default" StringType="RGB Nodes" StartChannel="61" TestNodes="10">${subs}</model>${chains}`),
    undefined,
    fakeBuilders,
  );
  const ms = performance.now() - t0;
  assert.ok(ms < 1000, `loaded in ${ms.toFixed(0)} ms`);
  for (const [h, , f] of pairs) {
    for (const how of ['After', 'At']) {
      assert.equal(byName(layout, `${how} ${h}`).startChannel, byName(layout, `${how} ${f}`).startChannel, `${how} ${h} and ${how} ${f}`);
    }
  }
  // Rail is nodes 0-9 at channels 61-90 (startChannel is 0-based): after its
  // whole range is channel 91, after nodes 7-9 too; from the first node of
  // 8-10 is channel 82.
  assert.equal(byName(layout, 'After Fits').startChannel, 90);
  assert.equal(byName(layout, 'After Fits Tail').startChannel, 90);
  assert.equal(byName(layout, 'At Fits Tail').startChannel, 81);
  assert.equal(byName(layout, 'At Fits').startChannel, 60);
});
