// A small DOM-style XML parser for xLights show files (xlights_rgbeffects.xml,
// xlights_networks.xml, .xsq). Runs in the browser and in Node.
//
// Behaviour follows pugixml with parse_default, which is how xLights loads these
// files (plain load_file/load_buffer calls, no flags):
// - parse_escapes: &amp; &lt; &gt; &quot; &apos; &#NN; &#xNN; are decoded in
//   attributes and text. An unknown or malformed entity is kept literally, as
//   pugixml does, rather than being an error.
// - parse_wconv_attribute + parse_eol: in an attribute value a raw "\r\n", "\r",
//   "\n" or "\t" becomes one space. Characters produced by an entity (&#10;) are
//   not converted.
// - parse_eol: in text and CDATA "\r\n" and "\r" become "\n".
// - whitespace-only text is dropped (parse_ws_pcdata is off); other text keeps
//   its surrounding whitespace. CDATA is always kept.
// - a duplicated attribute keeps its first value (pugixml lookup returns the first).
// <?xml ...?>, other processing instructions, comments and <!DOCTYPE ...> are skipped.

export interface XmlElement {
  name: string;
  attrs: Record<string, string>;
  children: XmlElement[];
  text: string;
}

export class XmlParseError extends Error {
  offset: number;
  constructor(message: string, offset: number) {
    super(`XML parse error at byte ${offset}: ${message}`);
    this.name = 'XmlParseError';
    this.offset = offset;
  }
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

function isSpace(c: number): boolean {
  return c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d;
}

// Characters that end an element or attribute name.
function isNameEnd(c: number): boolean {
  return isSpace(c) || c === 0x2f /* / */ || c === 0x3e /* > */ || c === 0x3d /* = */ || c === 0x3c /* < */ || Number.isNaN(c);
}

// Decodes one entity starting at s[i] === '&'. Returns the decoded string and
// the index after it, or null when it is not a recognised entity.
function decodeEntity(s: string, i: number): { value: string; next: number } | null {
  const semi = s.indexOf(';', i + 1);
  if (semi < 0 || semi - i > 12) return null;
  const body = s.slice(i + 1, semi);
  if (body.startsWith('#')) {
    let code: number;
    if (body.length > 1 && (body[1] === 'x' || body[1] === 'X')) {
      const hex = body.slice(2);
      if (!/^[0-9a-fA-F]+$/.test(hex)) return null;
      code = parseInt(hex, 16);
    } else {
      const dec = body.slice(1);
      if (!/^[0-9]+$/.test(dec)) return null;
      code = parseInt(dec, 10);
    }
    if (code > 0x10ffff) return null;
    return { value: String.fromCodePoint(code), next: semi + 1 };
  }
  const named = NAMED_ENTITIES[body];
  if (named === undefined) return null;
  return { value: named, next: semi + 1 };
}

function decodeAttr(raw: string): string {
  if (!/[&\t\n\r]/.test(raw)) return raw;
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === '&') {
      const e = decodeEntity(raw, i);
      if (e) {
        out += e.value;
        i = e.next;
        continue;
      }
      out += ch;
      i++;
    } else if (ch === '\r') {
      out += ' ';
      i += raw[i + 1] === '\n' ? 2 : 1;
    } else if (ch === '\n' || ch === '\t') {
      out += ' ';
      i++;
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

function normaliseEol(raw: string): string {
  return raw.indexOf('\r') < 0 ? raw : raw.replace(/\r\n?/g, '\n');
}

function decodeText(raw: string): string {
  const s = normaliseEol(raw);
  if (s.indexOf('&') < 0) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const amp = s.indexOf('&', i);
    if (amp < 0) {
      out += s.slice(i);
      break;
    }
    out += s.slice(i, amp);
    const e = decodeEntity(s, amp);
    if (e) {
      out += e.value;
      i = e.next;
    } else {
      out += '&';
      i = amp + 1;
    }
  }
  return out;
}

// Returns the root element. Throws XmlParseError (message carries the UTF-8 byte
// offset of the problem) on malformed input.
export function parseXml(text: string): XmlElement {
  const src = text;
  const len = src.length;
  let pos = src.charCodeAt(0) === 0xfeff ? 1 : 0;

  const fail = (msg: string, at: number): never => {
    const offset = new TextEncoder().encode(src.slice(0, Math.min(at, len))).length;
    throw new XmlParseError(msg, offset);
  };

  // Skips <?...?>, <!--...-->, <!DOCTYPE ...> starting at pos. Returns true if one was skipped.
  const skipMisc = (): boolean => {
    if (src.startsWith('<?', pos)) {
      const end = src.indexOf('?>', pos + 2);
      if (end < 0) fail('unterminated processing instruction', pos);
      pos = end + 2;
      return true;
    }
    if (src.startsWith('<!--', pos)) {
      const end = src.indexOf('-->', pos + 4);
      if (end < 0) fail('unterminated comment', pos);
      pos = end + 3;
      return true;
    }
    if (src.startsWith('<!DOCTYPE', pos)) {
      const start = pos;
      let i = pos + 9;
      let depth = 0;
      while (i < len) {
        const c = src[i];
        if (c === '"' || c === "'") {
          const q = src.indexOf(c, i + 1);
          if (q < 0) fail('unterminated quoted string in DOCTYPE', i);
          i = q + 1;
          continue;
        }
        if (c === '[') depth++;
        else if (c === ']') depth--;
        else if (c === '>' && depth <= 0) break;
        i++;
      }
      if (i >= len) fail('unterminated DOCTYPE', start);
      pos = i + 1;
      return true;
    }
    return false;
  };

  const skipSpace = (): void => {
    while (pos < len && isSpace(src.charCodeAt(pos))) pos++;
  };

  const readName = (): string => {
    const start = pos;
    while (pos < len && !isNameEnd(src.charCodeAt(pos))) pos++;
    if (pos === start) fail('expected a name', start);
    return src.slice(start, pos);
  };

  // Prolog.
  for (;;) {
    skipSpace();
    if (pos >= len) fail('no root element', pos);
    if (!skipMisc()) break;
  }
  if (src.charCodeAt(pos) !== 0x3c) fail('expected "<" to open the root element', pos);

  const stack: { el: XmlElement; openAt: number }[] = [];
  let root: XmlElement | undefined;

  // Parses a start tag at pos ('<' already confirmed). Returns the element and
  // whether it was self-closing.
  const readStartTag = (): { el: XmlElement; selfClosing: boolean } => {
    pos++; // '<'
    const name = readName();
    const el: XmlElement = { name, attrs: {}, children: [], text: '' };
    for (;;) {
      skipSpace();
      if (pos >= len) fail(`unterminated start tag <${name}>`, pos);
      const c = src.charCodeAt(pos);
      if (c === 0x3e /* > */) {
        pos++;
        return { el, selfClosing: false };
      }
      if (c === 0x2f /* / */) {
        if (src.charCodeAt(pos + 1) !== 0x3e) fail(`expected "/>" in <${name}>`, pos);
        pos += 2;
        return { el, selfClosing: true };
      }
      const attrAt = pos;
      const attrName = readName();
      skipSpace();
      if (src.charCodeAt(pos) !== 0x3d /* = */) fail(`attribute "${attrName}" has no value`, pos);
      pos++;
      skipSpace();
      const q = src[pos];
      if (q !== '"' && q !== "'") fail(`attribute "${attrName}" value is not quoted`, pos);
      const end = src.indexOf(q, pos + 1);
      if (end < 0) fail(`unterminated value of attribute "${attrName}"`, attrAt);
      if (!Object.hasOwn(el.attrs, attrName)) {
        el.attrs[attrName] = decodeAttr(src.slice(pos + 1, end));
      }
      pos = end + 1;
      const after = src.charCodeAt(pos);
      if (pos < len && !isSpace(after) && after !== 0x3e && after !== 0x2f) {
        fail(`expected whitespace after attribute "${attrName}"`, pos);
      }
    }
  };

  const open = (): void => {
    const at = pos;
    const { el, selfClosing } = readStartTag();
    if (stack.length > 0) stack[stack.length - 1].el.children.push(el);
    else root = el;
    if (!selfClosing) stack.push({ el, openAt: at });
  };

  open();

  while (stack.length > 0) {
    if (pos >= len) {
      const top = stack[stack.length - 1];
      fail(`element <${top.el.name}> is not closed`, top.openAt);
    }
    const cur = stack[stack.length - 1].el;
    if (src.charCodeAt(pos) !== 0x3c) {
      const lt = src.indexOf('<', pos);
      const end = lt < 0 ? len : lt;
      const raw = src.slice(pos, end);
      if (/[^ \t\r\n]/.test(raw)) cur.text += decodeText(raw);
      pos = end;
      continue;
    }
    if (src.startsWith('</', pos)) {
      const at = pos;
      pos += 2;
      const name = readName();
      skipSpace();
      if (src.charCodeAt(pos) !== 0x3e) fail(`expected ">" to end </${name}>`, pos);
      pos++;
      if (name !== cur.name) fail(`closing tag </${name}> does not match <${cur.name}>`, at);
      stack.pop();
      continue;
    }
    if (src.startsWith('<![CDATA[', pos)) {
      const end = src.indexOf(']]>', pos + 9);
      if (end < 0) fail('unterminated CDATA section', pos);
      cur.text += normaliseEol(src.slice(pos + 9, end));
      pos = end + 3;
      continue;
    }
    if (src.startsWith('<?', pos) || src.startsWith('<!--', pos)) {
      skipMisc();
      continue;
    }
    if (src.startsWith('<!', pos)) fail('unexpected markup declaration', pos);
    open();
  }

  // Epilogue: only whitespace, comments and processing instructions may follow.
  for (;;) {
    skipSpace();
    if (pos >= len) break;
    if (src.startsWith('<?', pos) || src.startsWith('<!--', pos)) {
      skipMisc();
      continue;
    }
    fail('content after the root element', pos);
  }

  return root as XmlElement;
}

export function child(el: XmlElement, name: string): XmlElement | undefined {
  return el.children.find((c) => c.name === name);
}

export function children(el: XmlElement, name?: string): XmlElement[] {
  return name === undefined ? el.children.slice() : el.children.filter((c) => c.name === name);
}

export function attrStr(el: XmlElement, name: string, fallback?: string): string | undefined {
  return Object.hasOwn(el.attrs, name) ? el.attrs[name] : fallback;
}

// parseFloat; fallback when missing or NaN.
export function attrNum(el: XmlElement, name: string, fallback: number): number {
  if (!Object.hasOwn(el.attrs, name)) return fallback;
  const v = parseFloat(el.attrs[name]);
  return Number.isNaN(v) ? fallback : v;
}

const TRUE_VALUES = new Set(['1', 'true', 'TRUE', 'True', 'yes']);
const FALSE_VALUES = new Set(['0', 'false', 'FALSE', 'no']);

// "1","true","TRUE","True","yes" -> true; "0","false","FALSE","no" -> false;
// anything else, or missing -> fallback.
export function attrBool(el: XmlElement, name: string, fallback: boolean): boolean {
  if (!Object.hasOwn(el.attrs, name)) return fallback;
  const v = el.attrs[name];
  if (TRUE_VALUES.has(v)) return true;
  if (FALSE_VALUES.has(v)) return false;
  return fallback;
}
