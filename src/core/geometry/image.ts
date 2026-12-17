// Image and Label models: one node and no lights. xLights draws an Image as a
// picture on the model's square and a Label as text across it
// (ImageModel::DisplayModelOnWindow, LabelModel::DisplayModelOnWindow); the
// node's two coords are the square's corners, which xLights keeps for the
// selection box. src/core/show.ts places no light for either; the renderer
// draws the picture or the text (src/web/render/surfaces.ts).

import type { XmlElement } from '../xml.ts';
import type { BuildContext, BuiltModel, ModelBuilder, ModelSurface } from './types.ts';
import type { LocalNode } from './boxed.ts';
import { boxedMatrix, checkIndividualStartChannels, commonWarnings, finishBoxedModelAt, pugiInt, pugiStr, readBoxedLocation, readCommonModel } from './boxed.ts';
import { parseXlColorRgba } from '../color.ts';

// port of src-core/models/ImageModel.cpp:74 ImageModel::InitModel
// (LabelModel.cpp:56 LabelModel::InitModel is the same): one node at the
// model's first channel whose coords are the corners -0.5 and +0.5 of the
// model's unit box.
function cornerNode(chanCnt: number): LocalNode {
  return {
    actChan: 0,
    chanCnt,
    coords: [
      { bufX: 0, bufY: 0, x: -0.5, y: -0.5, z: -0.5 },
      { bufX: 0, bufY: 0, x: 0.5, y: 0.5, z: 0.5 },
    ],
  };
}

function buildSurfaceModel(el: XmlElement, ctx: BuildContext, surface: (matrix: ModelSurface['matrix']) => ModelSurface): BuiltModel {
  const cm = readCommonModel(el, ctx);
  checkIndividualStartChannels(el, cm, 1);
  const loc = readBoxedLocation(el);
  const built = finishBoxedModelAt(loc, ctx, [cornerNode(cm.ncc)], 0, commonWarnings(el));
  built.surface = surface(boxedMatrix(loc, ctx.is3d, 0));
  return built;
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:794 DeserializeImage
// (Image, WhiteAsAlpha "True", OffBrightness as_int(80)).
export const buildImage: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel =>
  buildSurfaceModel(el, ctx, (matrix) => ({
    kind: 'image',
    matrix,
    file: pugiStr(el, 'Image', ''),
    whiteAsAlpha: pugiStr(el, 'WhiteAsAlpha', 'False') === 'True',
    offBrightness: pugiInt(el, 'OffBrightness', 80),
  }));

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:804 DeserializeLabel
// with src-core/models/LabelModel.h:46 SetLabelFontSize (a size of 0 or less is 14).
export const buildLabel: ModelBuilder = (el: XmlElement, ctx: BuildContext): BuiltModel =>
  buildSurfaceModel(el, ctx, (matrix) => {
    const size = pugiInt(el, 'LabelFontSize', 14);
    const c = parseXlColorRgba(pugiStr(el, 'LabelTextColor', '#FFFFFF'));
    return {
      kind: 'label',
      matrix,
      text: pugiStr(el, 'LabelText', 'Label'),
      fontSize: size > 0 ? size : 14,
      colour: [c.r, c.g, c.b, c.a],
    };
  });
