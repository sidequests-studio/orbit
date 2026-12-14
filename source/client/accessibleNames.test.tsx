// 0.78 (Day 2 #12, accessibility): a cheap guard over every client .tsx file. A screen reader needs a name for each
// button and link, a text alternative (or alt="") for each picture, and a label for each field — a placeholder
// isn't one, it goes away as you type.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, test } from 'vitest';

const CLIENT = fileURLToPath(new URL('.', import.meta.url));
const NAMED_BY = ['aria-label', 'aria-labelledby', 'title'];
const BUTTON = /^(button|Button|IconButton|a|motion\.button|motion\.a|[A-Z]\w*\.(Close|Trigger))$/;
const FIELD = /^(input|Input|textarea|Textarea|select)$/;

const files = readdirSync(CLIENT, { recursive: true, encoding: 'utf8' }).filter(
  (path) => path.endsWith('.tsx') && !path.endsWith('.test.tsx'),
);

type Opening = ts.JsxOpeningElement | ts.JsxSelfClosingElement;
const attributes = (opening: Opening) =>
  new Map(
    opening.attributes.properties.map((property) =>
      ts.isJsxAttribute(property)
        ? [property.name.getText(), property.initializer?.getText() ?? 'true']
        : ['{...}', property.getText()],
    ),
  );
const hidden = (attrs: Map<string, string>) => /^\{?["']?true["']?\}?$/.test(attrs.get('aria-hidden') ?? '');

/** Whether an element's children may give it a name: text, an expression (it may be text) or an element with text. */
function hasText(node: ts.JsxElement): boolean {
  return node.children.some((child) => {
    if (ts.isJsxText(child)) return child.text.trim().length > 0;
    if (ts.isJsxExpression(child)) {
      const value = child.expression;
      if (!value) return false;
      if (ts.isJsxElement(value)) return hasText(value);
      return !ts.isJsxSelfClosingElement(value);
    }
    if (ts.isJsxElement(child)) {
      const attrs = attributes(child.openingElement);
      if (hidden(attrs)) return false;
      return NAMED_BY.slice(0, 2).some((name) => attrs.has(name)) || hasText(child);
    }
    if (ts.isJsxSelfClosingElement(child)) {
      const attrs = attributes(child);
      // A picture with alt text names its button; an icon (any self-closing component) doesn't.
      return child.tagName.getText() === 'img' && !!attrs.get('alt') && attrs.get('alt') !== '""';
    }
    return false;
  });
}

function problems(path: string, text = readFileSync(join(CLIENT, path), 'utf8')): string[] {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const at = (node: ts.Node) => `${path}:${source.getLineAndCharacterOfPosition(node.getStart()).line + 1}`;
  const insideLabel = (node: ts.Node) => {
    for (let parent = node.parent; parent; parent = parent.parent)
      if (ts.isJsxElement(parent) && /^(label|Label)$/.test(parent.openingElement.tagName.getText()))
        return true;
    return false;
  };
  const visit = (node: ts.Node) => {
    const opening = ts.isJsxElement(node)
      ? node.openingElement
      : ts.isJsxSelfClosingElement(node)
        ? node
        : null;
    if (opening) {
      const tag = opening.tagName.getText();
      const attrs = attributes(opening);
      // Spread props may carry the name; asChild hands it to the child, which is checked on its own.
      const open = !attrs.has('{...}') && !attrs.has('asChild');
      const named = NAMED_BY.some((name) => attrs.has(name));
      if (open && BUTTON.test(tag) && !named && !(ts.isJsxElement(node) && hasText(node)))
        found.push(`${at(node)} <${tag}> has no text, aria-label or title`);
      if (open && tag === 'img' && !attrs.has('alt') && !attrs.has('aria-label'))
        found.push(`${at(node)} <img> has no alt (use alt="" when it's decoration)`);
      if (
        open &&
        FIELD.test(tag) &&
        attrs.has('placeholder') &&
        !named &&
        !attrs.has('id') &&
        !insideLabel(node)
      )
        found.push(`${at(node)} <${tag}> is labelled only by its placeholder`);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

test('every button and link has a name, every picture an alt, every field more than a placeholder', () => {
  expect(files.length).toBeGreaterThan(50);
  expect(files.flatMap((path) => problems(path))).toEqual([]);
});

test('the guard catches an icon-only button, a picture without alt and a placeholder-only field', () => {
  const bad =
    '<div><button onClick={go}><X size={16} /></button><img src={a} /><input placeholder="Find" /></div>';
  expect(problems('bad.tsx', bad)).toHaveLength(3);
  const good =
    '<div><button aria-label="Close"><X /></button><Button>{t("Save")}</Button><img src={a} alt="" />' +
    '<label>Find <input placeholder="Find" /></label><a href={u} {...rest} /></div>';
  expect(problems('good.tsx', good)).toEqual([]);
});
