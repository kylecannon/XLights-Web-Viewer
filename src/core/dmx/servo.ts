// The DMX Servo model's parts: a Servo (one channel, or two at 16 bits, that
// moves an image) and a DmxImage (a picture from the show folder, placed by its
// own offset, rotation and scale). Shaped so the 3D servo and the skull, which
// move meshes with the same Servo, can reuse it.
//
// Browser-safe: no node: imports.

import type { XmlElement } from '../xml.ts';
import type { Mat4, Vec3 } from '../math.ts';
import { mat4FromQuat, mat4Identity, mat4Multiply, mat4Rotate, mat4Scale, mat4Translate, quatFromMat4, radians } from '../math.ts';
import { pugiFloat, pugiInt, pugiStr } from '../geometry/boxed.ts';

const f32 = Math.fround;

const STYLES = ['Translate X', 'Translate Y', 'Translate Z', 'Rotate X', 'Rotate Y', 'Rotate Z'] as const;

// port of src-core/models/DMX/Servo.cpp (with src-core/models/DMX/Servo.h for
// the defaults). is2d servos (DmxServo's) store pivot offsets divided by 100.
export class Servo {
  channel = 0; // 1-based, 0 for none
  minLimit = 1;
  maxLimit = 65535;
  rangeOfMotion = 180;
  pivotOffsetX = 0;
  pivotOffsetY = 0;
  pivotOffsetZ = 0;
  style = 0; // index into STYLES
  is16Bit = true;
  private readonly offsetScale: number;
  // used for display only in the previews: the value a 0 holds
  private lastValue = 0;

  constructor(is2d: boolean) {
    this.offsetScale = is2d ? 100 : 1;
  }

  // port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1320 DeserializeServo
  // (the controller settings it also reads drive PWM output only).
  read(el: XmlElement): void {
    this.channel = pugiInt(el, 'Channel', 0);
    this.minLimit = pugiInt(el, 'MinLimit', 1);
    this.maxLimit = pugiInt(el, 'MaxLimit', 65535);
    this.rangeOfMotion = pugiFloat(el, 'RangeOfMotion', 180);
    this.pivotOffsetX = f32(pugiFloat(el, 'PivotOffsetX', 0) / this.offsetScale);
    this.pivotOffsetY = f32(pugiFloat(el, 'PivotOffsetY', 0) / this.offsetScale);
    this.pivotOffsetZ = f32(pugiFloat(el, 'PivotOffsetZ', 0) / this.offsetScale);
    this.setStyle(pugiStr(el, 'ServoStyle', 'Translate X'));
  }

  // port of src-core/models/DMX/Servo.cpp:31 Servo::SetStyle (anything else is Translate X)
  setStyle(style: string): void {
    const i = (STYLES as readonly string[]).indexOf(style);
    this.style = i < 0 ? 0 : i;
  }

  // port of src-core/models/DMX/Servo.cpp:120 Servo::Set16Bit
  set16Bit(value: boolean): void {
    this.is16Bit = value;
    if (!value) {
      if (this.minLimit > 255) this.minLimit = 255;
      if (this.maxLimit > 255) this.maxLimit = 255;
    }
  }

  isRotate(): boolean {
    return this.style >= 3;
  }

  // port of src-core/models/DMX/Servo.cpp:67 Servo::ClampChannelValue
  private clamp(v: number): number {
    if (v === 0) v = this.lastValue;
    if (v < this.minLimit) v = this.minLimit;
    if (v > this.maxLimit) v = this.maxLimit;
    return v;
  }

  // port of src-core/models/DMX/Servo.cpp:80 Servo::PositionForValue
  // ((1.0 - ((v - min) / (float)(max - min))) * range - range): a float
  // quotient, then double arithmetic, returned as float.
  private positionFor(v: number): number {
    const q = f32((v - this.minLimit) / f32(this.maxLimit - this.minLimit));
    return f32((1.0 - q) * this.rangeOfMotion - this.rangeOfMotion);
  }

  // port of src-core/models/DMX/Servo.cpp:84 Servo::GetPosition
  // A value of 0 holds the last value drawn, so the result depends on the
  // frames drawn before.
  getPosition(v: number): number {
    v = this.clamp(v);
    this.lastValue = v;
    return this.positionFor(v);
  }

  // port of src-core/models/DMX/Servo.cpp:90 Servo::GetPositionConst
  getPositionConst(v: number): number {
    return this.positionFor(this.clamp(v));
  }

  // A copy with the same settings that holds nothing yet, as a model loaded
  // afresh: each show draws with its own, so a 0 never holds a value from
  // another sequence.
  fresh(): Servo {
    const s = new Servo(this.offsetScale !== 1);
    s.channel = this.channel;
    s.minLimit = this.minLimit;
    s.maxLimit = this.maxLimit;
    s.rangeOfMotion = this.rangeOfMotion;
    s.pivotOffsetX = this.pivotOffsetX;
    s.pivotOffsetY = this.pivotOffsetY;
    s.pivotOffsetZ = this.pivotOffsetZ;
    s.style = this.style;
    s.is16Bit = this.is16Bit;
    return s;
  }

  // port of src-core/models/DMX/Servo.cpp:94 Servo::FillMotionMatrix
  // scale is the model's ScaleX/Y/Z. Rotations use glm::radians.
  motionMatrix(pos: number, scale: Vec3): Mat4 {
    const id = mat4Identity();
    switch (this.style) {
      case 0:
        return mat4Translate(id, [f32(-pos / scale[0]), 0, 0]);
      case 1:
        return mat4Translate(id, [0, f32(-pos / scale[1]), 0]);
      case 2:
        return mat4Translate(id, [0, 0, f32(-pos / scale[2])]);
      case 3:
        return mat4Rotate(id, radians(pos), [1, 0, 0]);
      case 4:
        return mat4Rotate(id, radians(pos), [0, 1, 0]);
      default:
        return mat4Rotate(id, radians(pos), [0, 0, 1]);
    }
  }
}

// A DmxImage: the picture and how it sits in the model.
// port of src-core/models/DMX/DmxImage.h (defaults) and
// src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:1275 DeserializeDmxImage
export interface DmxImage {
  file: string; // the Image attribute as written ('' for none)
  offset: Vec3; // divided by OFFSET_SCALE (100)
  rotate: Vec3; // degrees
  scale: Vec3;
}

export function newDmxImage(): DmxImage {
  return { file: '', offset: [0, 0, 0], rotate: [0, 0, 0], scale: [1, 1, 1] };
}

export function readDmxImage(el: XmlElement): DmxImage {
  return initDmxImage({
    file: pugiStr(el, 'Image', ''),
    offset: [f32(pugiFloat(el, 'OffsetX', 0) / 100), f32(pugiFloat(el, 'OffsetY', 0) / 100), f32(pugiFloat(el, 'OffsetZ', 0) / 100)],
    rotate: [pugiFloat(el, 'RotateX', 0), pugiFloat(el, 'RotateY', 0), pugiFloat(el, 'RotateZ', 0)],
    scale: [pugiFloat(el, 'ScaleX', 1), pugiFloat(el, 'ScaleY', 1), pugiFloat(el, 'ScaleZ', 1)],
  });
}

// port of src-core/models/DMX/DmxImage.cpp:39 DmxImage::Init
export function initDmxImage(img: DmxImage): DmxImage {
  const scale = img.scale.map((s) => (s < 0 ? 1 : s)) as Vec3;
  const rotate = img.rotate.map((r) => (r < -180 || r > 180 ? 0 : r)) as Vec3;
  return { ...img, scale, rotate };
}

// port of src-core/models/DMX/DmxImage.cpp:62 DmxImage::GetBaseMatrix
// translate * rotation (through a quaternion, rx * ry * rz) * scale.
export function dmxImageBaseMatrix(img: DmxImage): Mat4 {
  const id = mat4Identity();
  const s = mat4Scale(id, img.scale);
  const rx = mat4Rotate(id, radians(img.rotate[0]), [1, 0, 0]);
  const ry = mat4Rotate(id, radians(img.rotate[1]), [0, 1, 0]);
  const rz = mat4Rotate(id, radians(img.rotate[2]), [0, 0, 1]);
  const r = mat4FromQuat(quatFromMat4(mat4Multiply(mat4Multiply(rx, ry), rz)));
  const t = mat4Translate(id, img.offset);
  return mat4Multiply(mat4Multiply(t, r), s);
}
