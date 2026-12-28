import type { HighlightRect } from '../types';

export interface PageBoxSnapshot {
  page: number;
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface RectSnapshot {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface PageGroupedRects {
  page: number;
  rects: HighlightRect[];
}

export interface PdfTextLayerCssVars {
  '--scale-factor': string;
  '--user-unit': string;
  '--total-scale-factor': string;
  '--scale-round-x': string;
  '--scale-round-y': string;
}

/**
 * Compute all CSS custom properties required by pdfjs-dist v6 TextLayer & setLayerDimensions.
 * Without `--total-scale-factor` and `--scale-round-x/y` (normally defined only under `.pdfViewer .page`),
 * `setLayerDimensions` width/height expressions become invalid and rotated pages (90°/270°) lose
 * their unrotated pre-transform dimensions, shifting text-layer hitboxes and selections off the text.
 */
export function computeTextLayerCssVars(
  effectiveScale: number,
  userUnit = 1
): PdfTextLayerCssVars {
  const safeUnit = Number.isFinite(userUnit) && userUnit > 0 ? userUnit : 1;
  const totalScale = effectiveScale * safeUnit;
  return {
    '--scale-factor': String(effectiveScale),
    '--user-unit': String(safeUnit),
    '--total-scale-factor': String(totalScale),
    '--scale-round-x': '1px',
    '--scale-round-y': '1px',
  };
}

/**
 * Mirror pdfjs-dist v6 TextLayer.#getCtx(this.#lang) where `canvas.lang = textContent.lang || ""`.
 * Without setting `lang` explicitly on `.textLayer`, DOM spans inherit `<html lang="zh-CN">` and
 * macOS WebKit resolves generic `sans-serif` to PingFang SC while pdfjs's measurement `<canvas lang="">`
 * measures Helvetica, stretching lines by ~5-7% and shifting words into adjacent tokens.
 */
export function resolveTextLayerLang(textContentLang?: string | null): string {
  return typeof textContentLang === 'string' && textContentLang.trim().length > 0
    ? textContentLang
    : '';
}

/**
 * Deduplicate identical or nested-duplicate percentage rects within the same page
 * (e.g., WebKit emitting both an element wrapper box and an inner text glyph box),
 * while preserving genuinely distinct multi-line, multi-column, or multi-word rects.
 */
export function deduplicateHighlightRects(rects: HighlightRect[]): HighlightRect[] {
  const valid = rects.filter(
    (r) =>
      Number.isFinite(r.x) &&
      Number.isFinite(r.y) &&
      Number.isFinite(r.w) &&
      Number.isFinite(r.h) &&
      r.w > 0.05 &&
      r.h > 0.05
  );
  if (valid.length <= 1) return valid;

  const area = (r: HighlightRect) => r.w * r.h;
  const overlapArea = (a: HighlightRect, b: HighlightRect) => {
    const x0 = Math.max(a.x, b.x);
    const y0 = Math.max(a.y, b.y);
    const x1 = Math.min(a.x + a.w, b.x + b.w);
    const y1 = Math.min(a.y + a.h, b.y + b.h);
    return x1 > x0 && y1 > y0 ? (x1 - x0) * (y1 - y0) : 0;
  };

  // Prefer keeping the larger/outer glyph box only when one rect almost completely contains
  // a redundant duplicate on the same text run (near-identical primary span).
  const kept: HighlightRect[] = [];
  for (const cand of valid) {
    let replacedOrSkipped = false;
    for (let i = 0; i < kept.length; i++) {
      const existing = kept[i];
      const inter = overlapArea(cand, existing);
      if (inter <= 0) continue;
      const candArea = area(cand);
      const existArea = area(existing);
      const minArea = Math.min(candArea, existArea);
      const unionArea = candArea + existArea - inter;
      const iou = unionArea > 0 ? inter / unionArea : 0;
      const minContainment = minArea > 0 ? inter / minArea : 0;
      // Same horizontal/vertical span with >=95% containment (parent box + child box duplicate)
      const sameX =
        Math.abs(cand.x - existing.x) <= 0.35 &&
        Math.abs(cand.x + cand.w - (existing.x + existing.w)) <= 0.35;
      const sameY =
        Math.abs(cand.y - existing.y) <= 0.35 &&
        Math.abs(cand.y + cand.h - (existing.y + existing.h)) <= 0.35;
      if (iou >= 0.85 || (minContainment >= 0.95 && (sameX || sameY))) {
        // Keep the tighter box when one is a bloated wrapper box with identical primary extent
        if (candArea < existArea) {
          kept[i] = cand;
        }
        replacedOrSkipped = true;
        break;
      }
    }
    if (!replacedOrSkipped) {
      kept.push(cand);
    }
  }
  return kept;
}

export interface TextLayerSelectionResult {
  text: string;
  pageGroups: PageGroupedRects[];
  anchorBox: { left: number; top: number; right: number; bottom: number } | null;
}

/**
 * Extract selection text and normalized per-page rects strictly from Text nodes inside
 * `[data-pdf-page] .textLayer` descendants of `viewerRoot`.
 * - Prevents sibling UI overlays (page badges `P1`, backlink badges `引用 N`, toolbars)
 *   from polluting selected text or highlight rects when WebKit extends a last-word selection.
 * - Creates single-Text-node sub-ranges so WebKit never emits duplicate element + text rects.
 * - Preserves multi-line, multi-column, cross-page, and normal last-word selections.
 */
export function extractTextLayerSelection(
  range: Range,
  viewerRoot: HTMLElement
): TextLayerSelectionResult {
  const doc = viewerRoot.ownerDocument || document;
  const perPageRects = new Map<number, RectSnapshot[]>();
  const pageBoxByNum = new Map<number, PageBoxSnapshot>();
  const textParts: string[] = [];

  const getPageBox = (pageEl: HTMLElement, pageNum: number): PageBoxSnapshot => {
    let cached = pageBoxByNum.get(pageNum);
    if (!cached) {
      const b = pageEl.getBoundingClientRect();
      cached = {
        page: pageNum,
        left: b.left,
        top: b.top,
        right: b.right,
        bottom: b.bottom,
      };
      pageBoxByNum.set(pageNum, cached);
    }
    return cached;
  };

  const showText = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
  const walker = doc.createTreeWalker(viewerRoot, showText);
  let node: Node | null = walker.nextNode();
  while (node) {
    const textNode = node as Text;
    const rawVal = textNode.nodeValue || '';
    if (rawVal.length > 0 && range.intersectsNode(textNode)) {
      const parentEl = textNode.parentElement;
      const textLayerEl = parentEl?.closest('.textLayer') as HTMLElement | null;
      const pageEl = textLayerEl?.closest('[data-pdf-page]') as HTMLElement | null;
      if (
        textLayerEl &&
        pageEl &&
        viewerRoot.contains(pageEl) &&
        !parentEl?.closest('.endOfContent')
      ) {
        const start = textNode === range.startContainer ? range.startOffset : 0;
        const end = textNode === range.endContainer ? range.endOffset : rawVal.length;
        if (end > start) {
          const slice = rawVal.slice(start, end);
          if (slice.trim().length > 0) {
            textParts.push(slice);
            const subRange = doc.createRange();
            subRange.setStart(textNode, start);
            subRange.setEnd(textNode, end);
            const pageNum = Number(pageEl.dataset.pdfPage || 1);
            getPageBox(pageEl, pageNum);
            const list = perPageRects.get(pageNum) || [];
            for (const r of Array.from(subRange.getClientRects())) {
              if (r.width > 1 && r.height > 1) {
                list.push({
                  left: r.left,
                  top: r.top,
                  right: r.right,
                  bottom: r.bottom,
                  width: r.width,
                  height: r.height,
                });
              }
            }
            perPageRects.set(pageNum, list);
          } else if (textParts.length > 0 && !textParts[textParts.length - 1].endsWith(' ')) {
            textParts.push(' ');
          }
        }
      }
    }
    node = walker.nextNode();
  }

  let minLeft = Infinity;
  let minTop = Infinity;
  let maxRight = -Infinity;
  let maxBottom = -Infinity;

  const pageGroups: PageGroupedRects[] = [];
  for (const [page, rawRects] of Array.from(perPageRects.entries()).sort((a, b) => a[0] - b[0])) {
    const host = pageBoxByNum.get(page);
    if (!host) continue;
    const pw = host.right - host.left;
    const ph = host.bottom - host.top;
    if (pw <= 0 || ph <= 0) continue;

    const pctRects: HighlightRect[] = [];
    for (const r of rawRects) {
      const clampedLeft = Math.max(host.left, r.left);
      const clampedTop = Math.max(host.top, r.top);
      const clampedRight = Math.min(host.right, r.right);
      const clampedBottom = Math.min(host.bottom, r.bottom);
      if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) continue;
      minLeft = Math.min(minLeft, clampedLeft);
      minTop = Math.min(minTop, clampedTop);
      maxRight = Math.max(maxRight, clampedRight);
      maxBottom = Math.max(maxBottom, clampedBottom);
      pctRects.push({
        x: ((clampedLeft - host.left) / pw) * 100,
        y: ((clampedTop - host.top) / ph) * 100,
        w: ((clampedRight - clampedLeft) / pw) * 100,
        h: ((clampedBottom - clampedTop) / ph) * 100,
      });
    }
    const deduped = deduplicateHighlightRects(pctRects);
    if (deduped.length > 0) {
      pageGroups.push({ page, rects: deduped });
    }
  }

  const text = textParts.join('').replace(/\s+/g, ' ').trim();
  const anchorBox =
    Number.isFinite(minLeft) && Number.isFinite(minTop)
      ? { left: minLeft, top: minTop, right: maxRight, bottom: maxBottom }
      : null;

  return { text, pageGroups, anchorBox };
}

/**
 * Pure, testable grouping of DOM selection client rects against ONLY the page boxes
 * belonging to the current PdfOriginalViewer container (preventing split-pane cross-file leakage).
 */
export function groupSelectionRectsByPage(
  clientRects: RectSnapshot[],
  pageBoxes: PageBoxSnapshot[]
): PageGroupedRects[] {
  const perPage = new Map<number, HighlightRect[]>();
  for (const r of clientRects) {
    if (r.width <= 1 || r.height <= 1) continue;
    const cy = r.top + r.height / 2;
    const cx = r.left + r.width / 2;
    const host = pageBoxes.find(
      (b) => cy >= b.top && cy <= b.bottom && cx >= b.left && cx <= b.right
    );
    if (!host) continue;
    const pw = host.right - host.left;
    const ph = host.bottom - host.top;
    if (pw <= 0 || ph <= 0) continue;
    const clampedLeft = Math.max(host.left, r.left);
    const clampedTop = Math.max(host.top, r.top);
    const clampedRight = Math.min(host.right, r.right);
    const clampedBottom = Math.min(host.bottom, r.bottom);
    if (clampedRight <= clampedLeft || clampedBottom <= clampedTop) continue;
    const list = perPage.get(host.page) || [];
    list.push({
      x: ((clampedLeft - host.left) / pw) * 100,
      y: ((clampedTop - host.top) / ph) * 100,
      w: ((clampedRight - clampedLeft) / pw) * 100,
      h: ((clampedBottom - clampedTop) / ph) * 100,
    });
    perPage.set(host.page, list);
  }
  return Array.from(perPage.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([page, rects]) => ({ page, rects }));
}
