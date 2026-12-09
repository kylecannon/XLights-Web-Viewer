import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { parseXml, child, children, attrStr, attrNum, attrBool, XmlParseError } from '../src/core/xml.ts';

test('decodes entities in attributes and text', () => {
  const root = parseXml('<a t="x &amp; y &lt;z&gt; &quot;q&quot; &apos;s&apos; &#65;&#x42;&#x1F600;">1 &lt; 2 &amp;&amp; &#x263A;</a>');
  assert.equal(root.attrs.t, `x & y <z> "q" 's' AB\u{1F600}`);
  assert.equal(root.text, '1 < 2 && ☺');
});

test('keeps unknown entities literally, as pugixml does', () => {
  const root = parseXml('<a t="&nbsp;&#xZZ;">a &foo; b</a>');
  assert.equal(root.attrs.t, '&nbsp;&#xZZ;');
  assert.equal(root.text, 'a &foo; b');
});

test('attribute values may contain > and the other quote', () => {
  const root = parseXml(`<a x="1 > 0" y='say "hi"' z="it's"/>`);
  assert.equal(root.attrs.x, '1 > 0');
  assert.equal(root.attrs.y, 'say "hi"');
  assert.equal(root.attrs.z, "it's");
});

test('attribute whitespace converts to spaces, entity whitespace does not', () => {
  const root = parseXml('<a v="1\r\n2\t3\n4&#10;5"/>');
  assert.equal(root.attrs.v, '1 2 3 4\n5');
});

test('self-closing and nested elements', () => {
  const root = parseXml('<root><m name="a"/><m name="b"><sub k="1"></sub><sub k="2"/></m><other /></root>');
  assert.equal(root.name, 'root');
  assert.equal(root.children.length, 3);
  const ms = children(root, 'm');
  assert.equal(ms.length, 2);
  assert.equal(ms[0].children.length, 0);
  assert.deepEqual(children(ms[1], 'sub').map((s) => s.attrs.k), ['1', '2']);
  assert.equal(child(root, 'other')?.name, 'other');
  assert.equal(child(root, 'missing'), undefined);
  assert.equal(children(root).length, 3);
});

test('skips declaration, comments, doctype and processing instructions', () => {
  const xml = '﻿<?xml version="1.0" encoding="UTF-8"?>\n<!-- top <b>not</b> -->\n<!DOCTYPE r [ <!ENTITY e "x"> ]>\n<r><!-- inner --><?pi data?><c/></r>\n<!-- trailing -->\n';
  const root = parseXml(xml);
  assert.equal(root.name, 'r');
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].name, 'c');
});

test('CDATA becomes text, unescaped', () => {
  const root = parseXml('<a>pre <![CDATA[<b>&amp;</b>]]> post</a>');
  assert.equal(root.text, 'pre <b>&amp;</b> post');
});

test('whitespace-only text is dropped, other text keeps its whitespace and normalises line ends', () => {
  const root = parseXml('<a>\n  <b> x\r\ny </b>\n</a>');
  assert.equal(root.text, '');
  assert.equal(root.children[0].text, ' x\ny ');
});

test('duplicate attribute keeps the first value', () => {
  assert.equal(parseXml('<a k="1" k="2"/>').attrs.k, '1');
});

test('malformed input throws with a byte offset', () => {
  assert.throws(() => parseXml('<a><b></a>'), (err: unknown) => {
    assert.ok(err instanceof XmlParseError);
    assert.equal(err.offset, 6);
    assert.match(err.message, /byte 6/);
    return true;
  });
  // The offset counts UTF-8 bytes: "é" is two bytes.
  assert.throws(() => parseXml('<a t="é"><b></a>'), (err: unknown) => err instanceof XmlParseError && err.offset === 13);
  assert.throws(() => parseXml('<a x=1/>'), XmlParseError);
  assert.throws(() => parseXml('<a x="1/>'), XmlParseError);
  assert.throws(() => parseXml('<a>'), XmlParseError);
  assert.throws(() => parseXml('<a/><b/>'), XmlParseError);
  assert.throws(() => parseXml(''), XmlParseError);
  assert.throws(() => parseXml('<a x="1"y="2"/>'), XmlParseError);
  assert.throws(() => parseXml('<a><!-- open </a>'), XmlParseError);
});

test('attribute accessors', () => {
  const el = parseXml('<m s="txt" n="12.5" bad="abc" t1="1" t2="true" t3="TRUE" t4="True" t5="yes" f1="0" f2="false" f3="FALSE" f4="no" odd="maybe" empty=""/>');
  assert.equal(attrStr(el, 's'), 'txt');
  assert.equal(attrStr(el, 'none'), undefined);
  assert.equal(attrStr(el, 'none', 'dflt'), 'dflt');
  assert.equal(attrStr(el, 'empty', 'dflt'), '');
  assert.equal(attrNum(el, 'n', 0), 12.5);
  assert.equal(attrNum(el, 'bad', 7), 7);
  assert.equal(attrNum(el, 'none', -1), -1);
  for (const k of ['t1', 't2', 't3', 't4', 't5']) assert.equal(attrBool(el, k, false), true, k);
  for (const k of ['f1', 'f2', 'f3', 'f4']) assert.equal(attrBool(el, k, true), false, k);
  assert.equal(attrBool(el, 'odd', true), true);
  assert.equal(attrBool(el, 'odd', false), false);
  assert.equal(attrBool(el, 'none', true), true);
});

test('owner show files parse (XLWV_SHOW)', (t) => {
  const show = process.env.XLWV_SHOW;
  if (!show) {
    t.skip('XLWV_SHOW not set');
    return;
  }
  const rgb = parseXml(fs.readFileSync(path.join(show, 'xlights_rgbeffects.xml'), 'utf8'));
  assert.equal(rgb.name, 'xrgb');
  const models = child(rgb, 'models');
  assert.ok(models, '<models> exists');
  const modelEls = children(models, 'model');
  // Current xLights keeps groups in a separate <modelGroups> container.
  const groups = child(rgb, 'modelGroups');
  assert.ok(groups, '<modelGroups> exists');
  const groupEls = children(groups, 'modelGroup');
  assert.equal(modelEls.length, 27);
  assert.equal(groupEls.length, 13);
  assert.equal(modelEls.length + groupEls.length, 40);
  assert.ok(groupEls.every((g) => g.attrs.DisplayAs === 'ModelGroup'));
  assert.ok(modelEls.every((m) => typeof m.attrs.name === 'string' && m.attrs.name.length > 0));

  const net = parseXml(fs.readFileSync(path.join(show, 'xlights_networks.xml'), 'utf8'));
  assert.equal(net.name, 'Networks');
  assert.ok(net.children.length > 0);
});
