// How xLights reads a number or a string from an attribute of a show file: the
// C library's and pugixml's parsing. One home for every model builder, the
// layout and the colour pipeline.

import type { XmlElement } from './xml.ts';

const f32 = Math.fround;

// (int)std::strtol(s, nullptr, 10): leading whitespace, optional sign, decimal
// digits; 0 when there are none. The int keeps the low 32 bits of a 64-bit
// long, which stops at its own ends: -1 past the top one, 0 past the bottom.
export function strtol(s: string): number {
  const v = parseInt(s, 10);
  return v >= 2 ** 63 ? -1 : v > -(2 ** 63) ? v | 0 : 0;
}

// strtod(s, nullptr): decimal, hex float, inf/infinity, nan. No number -> 0.
export function strtod(s: string): number {
  const t = s.replace(/^[ \t\n\v\f\r]+/, '');
  let m = /^([+-]?)(inf(inity)?|nan(\([0-9A-Za-z_]*\))?)/i.exec(t);
  if (m) {
    const sign = m[1] === '-' ? -1 : 1;
    return m[2].toLowerCase().startsWith('inf') ? sign * Infinity : NaN;
  }
  m = /^([+-]?)0[xX](([0-9a-fA-F]+)(\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+)([pP][+-]?[0-9]+)?/.exec(t);
  if (m) {
    const body = m[2];
    const dot = body.indexOf('.');
    const intPart = dot < 0 ? body : body.slice(0, dot);
    const fracPart = dot < 0 ? '' : body.slice(dot + 1);
    let v = 0;
    for (const ch of intPart) v = v * 16 + parseInt(ch, 16);
    let scale = 1 / 16;
    for (const ch of fracPart) {
      v += parseInt(ch, 16) * scale;
      scale /= 16;
    }
    if (m[5]) v *= Math.pow(2, parseInt(m[5].slice(1), 10));
    return m[1] === '-' ? -v : v;
  }
  m = /^[+-]?([0-9]+(\.[0-9]*)?|\.[0-9]+)([eE][+-]?[0-9]+)?/.exec(t);
  if (m) return parseFloat(m[0]);
  return 0;
}

// v, with 0 for inf and nan, which only a damaged or edited file has.
export function finite(v: number): number {
  return Number.isFinite(v) ? v : 0;
}

// std::strtof(s, nullptr), but "nan" and "inf" read as 0: a light there would
// be drawn nowhere and spoil the bounds the camera is set by.
export function strtof(s: string): number {
  return finite(f32(strtod(s)));
}

// pugi::xml_attribute::as_string(def): the value when the attribute exists
// (even if empty), def when it does not.
export function pugiStr(el: XmlElement, name: string, def: string): string {
  return Object.hasOwn(el.attrs, name) ? el.attrs[name] : def;
}

// pugi::xml_attribute::as_int(def): def when the attribute is absent; otherwise
// leading whitespace, optional sign, decimal or 0x hex digits, 0 when there are
// none. Clamped to the int range.
export function pugiInt(el: XmlElement, name: string, def: number): number {
  return Object.hasOwn(el.attrs, name) ? Math.max(-2147483648, Math.min(2147483647, parseInt(el.attrs[name]) || 0)) : def;
}

// pugi::xml_attribute::as_float(def): def when the attribute is absent;
// otherwise strtod of the value, as float.
export function pugiFloat(el: XmlElement, name: string, def: number): number {
  return Object.hasOwn(el.attrs, name) ? strtof(el.attrs[name]) : f32(def);
}

// port of src-core/utils/UtilFunctions.cpp:144 UnXmlSafe. pugixml has already
// decoded one level of entities; xLights decodes a second in some values.
export function unXmlSafe(res: string): string {
  if (!res.includes('&')) return res;
  let out = '';
  for (let i = 0; i < res.length; ) {
    if (res[i] === '&' && i + 2 < res.length && res[i + 1] === '#' && /[0-9]/.test(res[i + 2])) {
      let j = i + 2;
      let v = 0;
      while (j < res.length && /[0-9]/.test(res[j]) && v < 1000) {
        v = v * 10 + (res.charCodeAt(j) - 48);
        j++;
      }
      if (v < 32) {
        out += String.fromCharCode(v);
        if (j < res.length && res[j] === ';') j++;
        i = j;
        continue;
      }
    }
    out += res[i++];
  }
  return out
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&');
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:86 ReadAttrWithParmFallback
export function readAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, def: string): number {
  return strtol(pugiStr(el, newAttr, pugiStr(el, parmAttr, def)));
}

// port of src-core/XmlSerializer/XmlDeserializingModelFactory.cpp:94 ReadPositiveAttrWithParmFallback
export function readPositiveAttrWithParmFallback(el: XmlElement, newAttr: string, parmAttr: string, def: string): number {
  return Math.max(1, readAttrWithParmFallback(el, newAttr, parmAttr, def));
}
