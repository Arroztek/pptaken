// SPDX-License-Identifier: AGPL-3.0-or-later
// Embedded images, pure part: finds raster `data:image/…;base64,` URIs where content uses an image (`<img src>`,
// SVG `<image href>`, CSS `url()` in stylesheets and `style` attributes) and, with a resolver, replaces them. HTML
// artifacts (Claude's included) embed their images this way because their sandbox cannot load other hosts. The core
// decodes, checks and stores each image as an asset and rewrites the URI to `asset:<sha256>`. Like `external.ts`,
// this module only moves URLs: the result still goes through the sanitizer, which decides what is safe.

import * as csstree from "css-tree";
import { type DefaultTreeAdapterTypes, parseFragment, serialize } from "parse5";
import { exceedsNesting } from "./css.js";
import { contextElement, precheckCost } from "./html.js";
import { SANITIZER_LIMITS } from "./policy.js";

type Element = DefaultTreeAdapterTypes.Element;
type ParentNode = DefaultTreeAdapterTypes.ParentNode;
type ChildNode = DefaultTreeAdapterTypes.ChildNode;
// css-tree nodes: a large union; fields are read only after checking `type`.
type CssNode = any;

/** Raster types accepted as embedded images (SVG is refused, as for URLs and uploads). */
const DATA_IMAGE = /^data:image\/(?:png|jpeg|jpg|gif|webp|avif);base64,/i;

/** Upper bound of the text this module parses (an imported document is at most 2 MB). */
const MAX_INPUT = 4 * 1024 * 1024;

/** True for a `data:` URI of a raster image in base64 (the only embedded form that is stored). */
export function isDataImageUri(raw: string): boolean {
  return DATA_IMAGE.test(raw.trim());
}

/** Replacement for an embedded image: a string (an `asset:` reference) or `null` to drop the reference. */
export type DataImageResolver = (uri: string) => string | null;

export interface DataImages {
  /** The rewritten text (the input itself when nothing was found or no resolver was given). */
  text: string;
  /** Distinct embedded image URIs, trimmed, in order of appearance. */
  uris: string[];
}

/**
 * Finds the embedded raster images of a slide's HTML fragment (`html`), a stylesheet (`stylesheet`) or a `style`
 * attribute (`declarationList`) and, with `resolve`, rewrites them. A `null` resolution removes the attribute in
 * HTML and leaves the URI in CSS (the sanitizer then removes the declaration with a warning). Anything else, URLs
 * included, is left untouched. Unparsable or oversized input is returned unchanged.
 */
export function transformDataImages(
  input: string,
  context: "html" | "stylesheet" | "declarationList",
  resolve?: DataImageResolver,
): DataImages {
  const out: DataImages = { text: input, uris: [] };
  if (typeof input !== "string" || input.length > MAX_INPUT || !/data:image\//i.test(input)) {
    return out;
  }
  const seen = new Set<string>();
  const found = (uri: string) => {
    if (!seen.has(uri)) {
      seen.add(uri);
      out.uris.push(uri);
    }
  };
  if (context !== "html") {
    const css = rewriteCss(input, context, found, resolve);
    if (css !== null) out.text = css;
    return out;
  }
  try {
    precheckCost(input);
  } catch {
    return out;
  }
  const fragment = parseFragment(contextElement(), input, { scriptingEnabled: true });
  let changed = false;
  const visit = (el: Element) => {
    const tag = el.tagName.toLowerCase();
    const attrName = tag === "img" ? "src" : tag === "image" ? "href" : null;
    if (attrName !== null) {
      const attr = el.attrs.find((a) => a.name === attrName);
      if (attr !== undefined && isDataImageUri(attr.value)) {
        const uri = attr.value.trim();
        found(uri);
        if (resolve !== undefined) {
          const ref = resolve(uri);
          if (ref === null) el.attrs = el.attrs.filter((a) => a !== attr);
          else attr.value = ref;
          changed = true;
        }
      }
    }
    const style = el.attrs.find((a) => a.name === "style" && a.prefix === undefined);
    if (style !== undefined && /data:image\//i.test(style.value)) {
      const css = rewriteCss(style.value, "declarationList", found, resolve);
      if (css !== null && css !== style.value) {
        style.value = css;
        changed = true;
      }
    }
  };
  const stack: ParentNode[] = [fragment];
  let count = 0;
  while (stack.length > 0) {
    const node = stack.pop() as ParentNode;
    for (const child of (node as { childNodes?: ChildNode[] }).childNodes ?? []) {
      if ((child as Element).tagName === undefined) continue;
      if (++count > SANITIZER_LIMITS.maxNodes) return out;
      const el = child as Element;
      visit(el);
      stack.push(el);
      const content = (el as unknown as { content?: ParentNode }).content;
      if (content !== undefined) stack.push(content);
    }
  }
  if (changed) out.text = serialize(fragment);
  return out;
}

/** Collects (and with `resolve`, rewrites) embedded images in `url()`; `null` when the CSS cannot be parsed. */
function rewriteCss(
  input: string,
  context: "stylesheet" | "declarationList",
  found: (uri: string) => void,
  resolve: DataImageResolver | undefined,
): string | null {
  if (exceedsNesting(input, SANITIZER_LIMITS.maxCssNesting)) return null;
  let ast: CssNode;
  try {
    ast = csstree.parse(input, {
      context,
      parseValue: true,
      parseCustomProperty: false,
      parseAtrulePrelude: false,
      parseRulePrelude: false,
      positions: false,
    } as csstree.ParseOptions);
  } catch {
    return null;
  }
  let changed = false;
  csstree.walk(ast, (node: CssNode) => {
    if (node.type !== "Url") return;
    const raw = String(node.value);
    if (!isDataImageUri(raw)) return;
    const uri = raw.trim();
    found(uri);
    if (resolve !== undefined) {
      const ref = resolve(uri);
      if (ref !== null) {
        node.value = ref;
        changed = true;
      }
    }
  });
  return changed ? csstree.generate(ast) : input;
}
