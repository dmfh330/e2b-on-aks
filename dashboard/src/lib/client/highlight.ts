"use client";

import type { HighlighterCore, ThemedToken } from "shiki/core";

// Syntax highlighting with Shiki, loaded on demand in the browser. Only the languages and themes used by the
// console are bundled, and the JavaScript regex engine avoids shipping the Oniguruma WASM binary.
export type HighlightLang = "bash" | "python" | "javascript";

let highlighter: Promise<HighlighterCore> | undefined;

function getHighlighter(): Promise<HighlighterCore> {
  highlighter ??= (async () => {
    const [{ createHighlighterCore }, { createJavaScriptRegexEngine }] = await Promise.all([
      import("shiki/core"),
      import("shiki/engine/javascript"),
    ]);
    return createHighlighterCore({
      langs: [import("shiki/langs/bash.mjs"), import("shiki/langs/python.mjs"), import("shiki/langs/javascript.mjs")],
      themes: [import("shiki/themes/github-light.mjs"), import("shiki/themes/github-dark.mjs")],
      engine: createJavaScriptRegexEngine(),
    });
  })();
  // Allow a retry on the next call if loading failed (e.g. a chunk failed to download).
  highlighter.catch(() => (highlighter = undefined));
  return highlighter;
}

/**
 * Tokens per line. Each token's htmlStyle carries both theme colors as CSS variables
 * (--shiki-light / --shiki-dark); globals.css picks one based on the .dark class.
 */
export async function highlight(code: string, lang: HighlightLang): Promise<ThemedToken[][]> {
  const h = await getHighlighter();
  return h.codeToTokens(code, {
    lang,
    themes: { light: "github-light", dark: "github-dark" },
    defaultColor: false,
  }).tokens;
}
