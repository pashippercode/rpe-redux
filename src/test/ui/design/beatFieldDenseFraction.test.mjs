/** BeatField adapts its fraction layout and exposes part tooltips for 5+ digit fractions. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { transformSync } from "rolldown/experimental";

const tsxHooks = registerHooks({
  load(url, context, nextLoad) {
    if (url.startsWith("file:") && url.endsWith(".tsx")) {
      const filename = fileURLToPath(url);
      const source = readFileSync(filename, "utf8");
      const transformed = transformSync(filename, source, {
        lang: "tsx",
        jsx: { runtime: "automatic" },
      });
      return { format: "module", source: transformed.code, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

test.after(() => {
  tsxHooks.deregister();
});

const { BeatField } = await import("../../../design/components/input/BeatField.tsx");

const rules = {
  partsOf: (beat) => [String(beat[0] ?? 0), String(beat[1] ?? 0), String(beat[2] ?? 1)],
  reduce: (parts) => parts.map(Number),
};

function renderBeat(value) {
  return renderToStaticMarkup(
    createElement(BeatField, {
      value,
      rules,
      onCommit: () => true,
    }),
  );
}

test("keeps standard fraction layout below 5 digits and forwards part titles", () => {
  const markup = renderBeat([12, 3456, 7890]);
  assert.doesNotMatch(markup, /data-dense-fraction="true"/u);
  assert.match(markup, /data-beat-part="0"[^>]*data-tip-title="12"/u);
  assert.match(markup, /data-beat-part="1"[^>]*data-tip-title="3456"/u);
  assert.match(markup, /data-beat-part="2"[^>]*data-tip-title="7890"/u);
});

test("enables dense fraction layout when numerator reaches 5 digits", () => {
  const markup = renderBeat([1, 12345, 16]);
  assert.match(markup, /<span[^>]*data-beat="true"[^>]*data-dense-fraction="true"/u);
  assert.match(markup, /data-beat-part="1"[^>]*data-tip-title="12345"/u);
});

test("enables dense fraction layout when denominator reaches 5 digits", () => {
  const markup = renderBeat([1, 3, 65536]);
  assert.match(markup, /<span[^>]*data-beat="true"[^>]*data-dense-fraction="true"/u);
  assert.match(markup, /data-beat-part="2"[^>]*data-tip-title="65536"/u);
});
