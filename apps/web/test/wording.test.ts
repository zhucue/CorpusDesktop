/** contracts/p15-c.md 4.3: names that do not belong in what users read. Shares its list with tests/api/test_wording.py. */
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import rules from "../../../tests/fixtures/p15/wording.json";

const ROOT = "../../";
const allowed = new Map(Object.entries(rules.allowed as Record<string, string[]>).map(([name, files]) => [name.toLowerCase(), files]));
const names = [...rules.banned, ...allowed.keys()].filter((n) => n !== "口径").map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
const WORDS = new RegExp(`口径|(?<![a-z0-9])(?:${names.join("|")})(?![a-z0-9])`, "gi");

/** Why a text may not stand in a file, as one line of the report; null when it may. */
function problem(file: string, line: number, text: string): string | null {
  // a text of these characters alone is an identifier
  if (/^[a-z0-9_:./-]+$/.test(text)) return null;
  const bad = [...text.matchAll(WORDS)].some(([name]) => !allowed.get(name.toLowerCase())?.includes(file));
  if (!bad || rules.exempt.some((e) => e.file === file && e.text === text && e.reason)) return null;
  return `${file}:${line}: ${text}`;
}

/** The strings, parts of template strings and JSX texts of a source file; the files it imports are no text. */
function texts(file: string, source: string): [number, string][] {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, false, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: [number, string][] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node) || ts.isJsxText(node)) {
      const text = ts.isJsxText(node) ? node.text.trim() : node.text;
      if (text) found.push([tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1, text]);
    }
    ts.forEachChild(node, visit);
  };
  visit(tree);
  return found;
}

const sources: [string, string][] = [];
beforeAll(async () => {
  const fs = (await import("node:fs" as string)) as {
    readFileSync: (path: string, encoding: "utf8") => string;
    readdirSync: (path: string, options: { recursive: true }) => string[];
  };
  const read = (file: string) => sources.push([file, fs.readFileSync(ROOT + file, "utf8")]);
  for (const dir of ["apps/web/src", "services/agent/src", "services/agent/skills"])
    for (const name of fs.readdirSync(ROOT + dir, { recursive: true })) if (/\.(tsx?|md)$/.test(name)) read(`${dir}/${name.replaceAll("\\", "/")}`);
  read("README.md");
});

/** contracts/p19.md §2.5: a term not confirmed yet is 待确认; tests/api/test_p19.py says the same of the server. */
const DRAFTS = /草稿术语|术语草稿|条草稿/;

describe("names in what users read", () => {
  it("terms are 待确认, not 草稿", () => {
    const found = sources.flatMap(([file, source]) =>
      (file.endsWith(".md") ? source.split(/\r?\n/).map((text, i): [number, string] => [i + 1, text]) : texts(file, source)).flatMap(([line, text]) => (DRAFTS.test(text) ? [`${file}:${line}: ${text}`] : [])),
    );
    expect(found).toEqual([]);
  });

  it("only those of the list, where the list allows them", () => {
    const errors = sources.flatMap(([file, source]) => {
      const lines: [number, string][] = file.endsWith(".md")
        ? (file === "README.md" ? source.split(/^## 架构/m)[0] : source).split(/\r?\n/).map((text, i) => [i + 1, text])
        : texts(file, source);
      return lines.flatMap(([line, text]) => problem(file, line, text) ?? []);
    });
    expect(errors.join("\n")).toBe("");
  });

  it("finds a name in any case, as a whole word, in strings, templates and JSX", () => {
    for (const name of [...rules.banned, ...Object.keys(rules.allowed)]) expect(problem("apps/web/src/new.ts", 3, `使用${name.toUpperCase()}检索`)).not.toBeNull();
    expect(problem("apps/web/src/features/help/content.ts", 1, "沿用 AntConc 计数")).toBeNull();
    expect(problem("apps/web/src/new.ts", 1, "操作 excellent")).toBeNull();
    expect(problem("apps/web/src/new.ts", 1, "jieba")).toBeNull();
    const source = 'const a = "Stanza 结果";\nconst b = `用${a}的 brat`;\nconst c = <p>导入 CWB\n</p>; // Docker';
    expect(texts("apps/web/src/new.tsx", source).flatMap(([line, text]) => problem("apps/web/src/new.tsx", line, text) ?? [])).toEqual([
      "apps/web/src/new.tsx:1: Stanza 结果",
      "apps/web/src/new.tsx:2: 的 brat",
      "apps/web/src/new.tsx:3: 导入 CWB",
    ]);
  });
});
