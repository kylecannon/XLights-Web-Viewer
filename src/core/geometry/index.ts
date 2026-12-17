// The model builders, keyed by DisplayAs as xLights writes it in
// xlights_rgbeffects.xml.
//
// loadLayout (src/core/layout.ts) looks a model up by its DisplayAs first and
// then by the factory key xLights folds it into
// (XmlDeserializingModelFactory::Deserialize: any "*Matrix*" -> Matrix, any
// "*Tree*" -> Tree, any "*MultiPoint*" -> MultiPoint). The variants are
// listed here anyway so the table reads the same as xLights' DisplayAsType lookup (src-core/models/DisplayAsType.cpp:101
// "Vert Matrix"/"Horiz Matrix", and :110 the legacy "Tree <n>"/"Tree Flat"/
// "Tree Ribbon" forms). buildMatrix and buildTree read DisplayAs themselves to
// pick the vertical matrix and the tree shape.

import type { ModelBuilder } from './types.ts';
import { buildArches } from './arches.ts';
import { buildCandyCanes } from './candycane.ts';
import { buildCustom } from './custom.ts';
import { buildMatrix } from './matrix.ts';
import { buildMultiPoint } from './multipoint.ts';
import { buildPolyLine } from './polyline.ts';
import { buildSingleLine } from './singleline.ts';
import { buildSpinner } from './spinner.ts';
import { buildTree } from './tree.ts';
import { buildWindowFrame } from './windowframe.ts';

export const BUILDERS: Record<string, ModelBuilder> = Object.freeze({
  Arches: buildArches,
  'Candy Canes': buildCandyCanes,
  Custom: buildCustom,
  Matrix: buildMatrix,
  'Horiz Matrix': buildMatrix,
  'Vert Matrix': buildMatrix,
  MultiPoint: buildMultiPoint,
  'Poly Line': buildPolyLine,
  'Single Line': buildSingleLine,
  Spinner: buildSpinner,
  Tree: buildTree,
  'Tree 360': buildTree,
  'Tree 270': buildTree,
  'Tree 180': buildTree,
  'Tree 90': buildTree,
  'Tree Flat': buildTree,
  'Tree Ribbon': buildTree,
  'Window Frame': buildWindowFrame,
}) as Record<string, ModelBuilder>;
