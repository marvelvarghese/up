import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import ts from "typescript";

/**
 * Finds words a person would read that are written in a source file instead
 * of the catalogue (up-reach RC-1). It reads the syntax, so it knows a class
 * name or a wire field from a sentence:
 *
 * - text between tags, and any string drawn between them;
 * - the attributes that are shown or read out (`title`, `aria-label`, …);
 * - anywhere else, a string that starts like a sentence and has a space,
 *   and a phrase of several words that a function returns.
 */
export interface HardCoded {
  file: string;
  line: number;
  text: string;
}

const SHOWN_ATTRIBUTES =
  /^(aria-label|aria-description|aria-valuetext|aria-roledescription|title|placeholder|alt|label|description|detail|note|hint|heading|body|text|valueText|subtitle|help|confirmLabel|cancelLabel|backLabel|emptyHint)$/;

/** Calls whose strings are never shown. */
const UNSHOWN_CALLS = /^(cn|cva|clsx|console\.\w+|require|import|fail|registerPlugin|t|rich)$/;

/** Said to a developer or kept in a record; never drawn as they are. */
const UNSHOWN_ERRORS = /^(new )?(WireError|StatusFormatError|AttachmentError|AbortError|DOMException)$/;

const words = (text: string) => /\p{L}{2}/u.test(text);
const sentence = (text: string) => /^[“"'(\s\p{Extended_Pictographic}]*(\p{Lu}|\uFFFC|\d)/u.test(text) && /\S\s+\S/.test(text) && /\p{Ll}{2}/u.test(text);

function literalText(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  // A value in the middle counts as a word that is not the file's own.
  if (ts.isTemplateExpression(node)) return node.head.text + node.templateSpans.map((span) => `\uFFFC${span.literal.text}`).join("");
  return null;
}

/** The node whose value this string is: up through `a ? b : c`, `a ?? b`, `a && b`, `a + b` and parentheses. */
function valueOf(node: ts.Node): ts.Node {
  let at = node;
  for (;;) {
    const up = at.parent;
    const through =
      ts.isParenthesizedExpression(up) ||
      ts.isAsExpression(up) ||
      (ts.isConditionalExpression(up) && up.condition !== at) ||
      (ts.isBinaryExpression(up) && ["||", "??", "&&", "+"].includes(up.operatorToken.getText()));
    if (!through) return at;
    at = up;
  }
}

function isShown(node: ts.Node, text: string): boolean {
  if (!words(text)) return false;
  for (let up: ts.Node = node.parent; up && !ts.isStatement(up); up = up.parent) {
    if (ts.isTypeNode(up)) return false;
    if (ts.isJsxAttribute(up) && !SHOWN_ATTRIBUTES.test(up.name.getText()) && !/^(on[A-Z]|action|footer|empty|icon)/.test(up.name.getText())) return false;
    if (ts.isCallExpression(up) && UNSHOWN_CALLS.test(up.expression.getText())) return false;
    if (ts.isNewExpression(up) && UNSHOWN_ERRORS.test(up.expression.getText()) && !sentence(text)) return false;
  }
  if (ts.isImportDeclaration(node.parent) || ts.isExportDeclaration(node.parent)) return false;
  if (ts.isPropertyAssignment(node.parent) && node.parent.name === node) return false;
  const value = valueOf(node);
  const holder = value.parent;
  if (ts.isBinaryExpression(holder) && /^[=!]==?$/.test(holder.operatorToken.getText())) return false;
  if (ts.isJsxAttribute(holder)) return SHOWN_ATTRIBUTES.test(holder.name.getText()) && /[\p{Lu}\s]/u.test(text);
  if (ts.isJsxExpression(holder)) {
    if (!ts.isJsxAttribute(holder.parent)) return true;
    return SHOWN_ATTRIBUTES.test(holder.parent.name.getText()) && /[\p{Lu}\s]/u.test(text);
  }
  // A phrase a function answers with, to be put in a sentence somewhere else.
  if ((ts.isReturnStatement(holder) || ts.isArrowFunction(holder)) && /^\p{Ll}[\p{L}'’]*(,? [\p{L}'’]+)+$/u.test(text)) return true;
  return sentence(text);
}

export function hardCodedIn(file: string, source: string): HardCoded[] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: HardCoded[] = [];
  const add = (node: ts.Node, text: string) =>
    found.push({ file, line: tree.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: text.replace(/\uFFFC/g, "…").replace(/\s+/g, " ").trim() });
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node)) {
      if (words(node.text)) add(node, node.text);
    } else {
      const text = literalText(node);
      if (text !== null && isShown(node, text)) add(node, text);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

export function sourcesUnder(at: string): string[] {
  if (!statSync(at).isDirectory()) return [at];
  return readdirSync(at)
    .flatMap((name) => sourcesUnder(path.join(at, name)))
    .filter((file) => /\.tsx?$/.test(file));
}

export function hardCodedUnder(root: string, places: readonly string[]): HardCoded[] {
  return places
    .flatMap((place) => sourcesUnder(path.join(root, place)))
    .flatMap((file) => hardCodedIn(path.relative(root, file), readFileSync(file, "utf8")));
}

/** Each `t("key", { … })` and `rich("key", tags, { … })` in a source, with the names it gives; null when they are not written out. `more`: others are spread in, so these are only some. */
export function valuesGiven(source: string): { key: string; names: string[] | null; more: boolean }[] {
  const tree = ts.createSourceFile("x.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: { key: string; names: string[] | null; more: boolean }[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node) && /^(t|rich)$/.test(node.expression.getText())) {
      const [key, ...rest] = node.arguments;
      const values = node.expression.getText() === "t" ? rest[0] : rest[1];
      const names = !values ? [] : ts.isObjectLiteralExpression(values) ? values.properties.flatMap((p) => p.name?.getText() ?? []).sort() : null;
      const more = values !== undefined && ts.isObjectLiteralExpression(values) && values.properties.some(ts.isSpreadAssignment);
      const keys = !key ? [] : ts.isConditionalExpression(key) ? [key.whenTrue, key.whenFalse] : [key];
      for (const one of keys) if (ts.isStringLiteral(one)) found.push({ key: one.text, names, more });
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}
