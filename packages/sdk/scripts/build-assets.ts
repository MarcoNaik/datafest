import path from "node:path";
import ts from "typescript";

export type ScriptVariant = {
  name: "script.js" | "script.hash.js" | "script.cookieless.js";
  hash: boolean;
  cookieless: boolean;
};

const VARIANTS: readonly ScriptVariant[] = [
  { name: "script.js", hash: false, cookieless: false },
  { name: "script.hash.js", hash: true, cookieless: false },
  { name: "script.cookieless.js", hash: false, cookieless: true },
];

const MAX_GZIP_BYTES = 12 * 1024;

function assertZeroCommentsInJs(code: string, label: string): void {
  const sf = ts.createSourceFile(label, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const findings: ts.CommentRange[] = [];
  const visit = (node: ts.Node) => {
    const leading = ts.getLeadingCommentRanges(code, node.pos);
    if (leading) findings.push(...leading);
    const trailing = ts.getTrailingCommentRanges(code, node.end);
    if (trailing) findings.push(...trailing);
    for (const child of node.getChildren(sf)) {
      visit(child);
    }
  };
  visit(sf);
  if (findings.length > 0) {
    const first = findings[0];
    throw new Error(
      `Compiled ${label} contains forbidden comment at ${first.pos}: ${code.slice(first.pos, first.pos + 40)}`,
    );
  }
  if (!sf.text) {
    throw new Error(`Compiled ${label} is empty`);
  }
}

export async function buildScriptAssets(): Promise<
  Record<ScriptVariant["name"], { code: string; rawBytes: number; gzipBytes: number }>
> {
  const sdkRoot = path.resolve(import.meta.dir, "..");
  const entryPath = path.join(sdkRoot, "src", "scriptEntry.ts");
  const assetsOutPath = path.join(sdkRoot, "src", "assets.ts");

  const results = {} as Record<
    ScriptVariant["name"],
    { code: string; rawBytes: number; gzipBytes: number }
  >;

  for (const variant of VARIANTS) {
    const build = await Bun.build({
      entrypoints: [entryPath],
      target: "browser",
      format: "iife",
      minify: true,
      sourcemap: "none",
      define: {
        __DF_HASH__: JSON.stringify(variant.hash),
        __DF_COOKIELESS__: JSON.stringify(variant.cookieless),
      },
    });

    if (!build.success || build.outputs.length === 0) {
      const errors = build.logs.map((l) => l.message).join("\n");
      throw new Error(`Failed building ${variant.name}: ${errors}`);
    }

    let code = (await build.outputs[0].text()).trim();
    code = code.replace(/\n?\/\/[@#]\s*(?:sourceMappingURL|bun).*$/gm, "").trim();

    assertZeroCommentsInJs(code, variant.name);

    const rawBytes = new TextEncoder().encode(code).byteLength;
    const gzipBytes = Bun.gzipSync(Buffer.from(code, "utf8")).byteLength;
    if (gzipBytes >= MAX_GZIP_BYTES) {
      throw new Error(
        `${variant.name} exceeded 12 KB gzipped budget: ${gzipBytes} bytes (raw ${rawBytes} bytes)`,
      );
    }

    results[variant.name] = { code, rawBytes, gzipBytes };
  }

  const tsContent = [
    `export type ScriptAssetName = "script.js" | "script.hash.js" | "script.cookieless.js";`,
    ``,
    `export const scriptAssets: Record<ScriptAssetName, string> = {`,
    `  "script.js": ${JSON.stringify(results["script.js"].code)},`,
    `  "script.hash.js": ${JSON.stringify(results["script.hash.js"].code)},`,
    `  "script.cookieless.js": ${JSON.stringify(results["script.cookieless.js"].code)},`,
    `};`,
    ``,
  ].join("\n");

  await Bun.write(assetsOutPath, tsContent);
  return results;
}

if (import.meta.main) {
  const built = await buildScriptAssets();
  for (const [name, info] of Object.entries(built)) {
    console.log(`${name}: ${info.rawBytes} B raw, ${info.gzipBytes} B gzipped`);
  }
}
