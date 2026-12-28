import { LEGAL_GRAPH_SVG_THEME } from './exportThemes';

export interface RenderedPngResult {
  pngBase64: string;
  widthPx: number;
  heightPx: number;
}

const MAX_CANVAS_EDGE = 4096;
const MAX_CANVAS_PIXELS = 12_000_000;

/**
 * Encode any UTF-8 string (including CJK legal text) into standard Base64 without stack overflow.
 */
export function encodeUtf8ToBase64(str: string): string {
  const bytes = new TextEncoder().encode(str);
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

/**
 * Clamp requested retina scale so WebKit / WKWebView never exceeds canvas edge or area limits.
 */
export function computeSafeRenderScale(
  width: number,
  height: number,
  requestedScale = 2
): number {
  if (![width,height,requestedScale].every(n => Number.isFinite(n) && n > 0)) {
    throw new Error('图像尺寸无效');
  }
  let scale = Math.min(requestedScale, MAX_CANVAS_EDGE / width, MAX_CANVAS_EDGE / height,
    Math.sqrt(MAX_CANVAS_PIXELS / width / height));
  // The canvas allocation uses rounded dimensions. Reserve one pixel
  // per edge if rounding would exceed the aggregate limit.
  if (Math.round(width * scale) * Math.round(height * scale) > MAX_CANVAS_PIXELS) {
    scale *= 1 - 1 / Math.min(width * scale, height * scale);
  }
  return scale;
}

/**
 * Render a standalone SVG markup string into a crisp opaque-background PNG (base64).
 * Uses UTF-8 base64 data URI instead of `blob:` URL to avoid macOS WKWebView canvas tainting.
 */
export async function svgMarkupToPngBase64(
  svgMarkup: string,
  width: number,
  height: number,
  scale = 2
): Promise<RenderedPngResult> {
  const safeW = Math.max(320, Math.round(width));
  const safeH = Math.max(160, Math.round(height));
  const effectiveScale = computeSafeRenderScale(safeW, safeH, scale);
  const dataUri = `data:image/svg+xml;base64,${encodeUtf8ToBase64(svgMarkup)}`;

  const img = await new Promise<HTMLImageElement>((resolve, reject) => {
    const el = new Image();
    el.decoding = 'async';
    el.onload = () => resolve(el);
    el.onerror = () => reject(new Error('SVG 矢量图解码失败，无法生成高清图片'));
    el.src = dataUri;
  });

  const outW = Math.max(1, Math.round(safeW * effectiveScale));
  const outH = Math.max(1, Math.round(safeH * effectiveScale));
  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D 上下文不可用');

  ctx.fillStyle = LEGAL_GRAPH_SVG_THEME.labelBg;
  ctx.fillRect(0, 0, outW, outH);
  ctx.scale(effectiveScale, effectiveScale);
  ctx.drawImage(img, 0, 0, safeW, safeH);

  const dataUrl = canvas.toDataURL('image/png');
  if (!dataUrl || !dataUrl.startsWith('data:image/png;base64,')) {
    throw new Error('Canvas 导出 PNG 失败（可能受系统图形画布尺寸限制）');
  }
  const pngBase64 = dataUrl.slice('data:image/png;base64,'.length);
  if (pngBase64.length < 100) {
    throw new Error('导出的 PNG 图像数据为空');
  }
  return { pngBase64, widthPx: outW, heightPx: outH };
}

/**
 * Render an in-DOM SVG diagram into a crisp 2x Retina white-background PNG (base64)
 * for direct embedding into exported Word (.docx) documents (#REQ-007 / #REQ-010).
 */
export async function svgElementToPngBase64(
  svgEl: SVGSVGElement,
  scale = 2
): Promise<RenderedPngResult> {
  const clone = svgEl.cloneNode(true) as SVGSVGElement;
  const vb = svgEl.viewBox?.baseVal;
  const width = Math.max(
    320,
    Math.round(vb && vb.width > 0 ? vb.width : svgEl.getBoundingClientRect().width || 880)
  );
  const height = Math.max(
    200,
    Math.round(vb && vb.height > 0 ? vb.height : svgEl.getBoundingClientRect().height || 440)
  );

  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', String(width));
  clone.setAttribute('height', String(height));
  clone.setAttribute('viewBox', `0 0 ${width} ${height}`);

  // Prepend opaque white background rect so exported Word diagram never turns black on transparent canvas
  const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
  bg.setAttribute('x', '0');
  bg.setAttribute('y', '0');
  bg.setAttribute('width', String(width));
  bg.setAttribute('height', String(height));
  bg.setAttribute('fill', LEGAL_GRAPH_SVG_THEME.labelBg);
  clone.insertBefore(bg, clone.firstChild);

  const serializer = new XMLSerializer();
  const svgStr = serializer.serializeToString(clone);
  return svgMarkupToPngBase64(svgStr, width, height, scale);
}

export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
