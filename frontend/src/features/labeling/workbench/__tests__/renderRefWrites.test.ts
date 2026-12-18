/// <reference types="vite/client" />
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const sources = import.meta.glob('/src/features/labeling/**/*.{ts,tsx}', {
  query: '?raw',
  import: 'default',
  eager: true,
}) as Record<string, string>;

function isAssignmentOperator(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}

function topLevelFunctionName(node: ts.FunctionLikeDeclaration): string | null {
  if (ts.isFunctionDeclaration(node)) {
    if (!node.parent || !ts.isSourceFile(node.parent)) return null;
    return node.name?.text ?? null;
  }
  if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) {
    const decl = node.parent;
    if (!ts.isVariableDeclaration(decl) || !ts.isIdentifier(decl.name)) return null;
    const list = decl.parent;
    if (!ts.isVariableDeclarationList(list)) return null;
    const stmt = list.parent;
    if (!ts.isVariableStatement(stmt) || !ts.isSourceFile(stmt.parent)) return null;
    return decl.name.text;
  }
  return null;
}

function findRenderRefWrites(file: string, source: string): string[] {
  const sf = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const violations: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isBinaryExpression(node) &&
      isAssignmentOperator(node.operatorToken.kind) &&
      ts.isPropertyAccessExpression(node.left) &&
      node.left.name.text === 'current'
    ) {
      let fn: ts.Node | undefined = node.parent;
      while (fn && !ts.isFunctionLike(fn)) fn = fn.parent;
      if (fn) {
        const name = topLevelFunctionName(fn as ts.FunctionLikeDeclaration);
        if (name && (/^use[A-Z0-9_]/.test(name) || /^[A-Z]/.test(name))) {
          const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
          violations.push(`${file}:${line + 1}: ${node.left.getText(sf)}`);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return violations;
}

describe('render-period ref writes', () => {
  it('never writes ref.current directly in a component or custom-hook render body', () => {
    const violations = Object.entries(sources)
      .filter(([file]) => !file.includes('/__tests__/') && !/\.test\./.test(file))
      .flatMap(([file, source]) => findRenderRefWrites(file, source));
    expect(violations).toEqual([]);
  });
});
