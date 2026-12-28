import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useRef, useState } from 'react';
import { renderAsync } from 'docx-preview';
import { Copy, MessageSquarePlus, Sparkles } from 'lucide-react';
import type { AnnotationItem } from '../types';

interface DocxOriginalViewerProps {
  filePath: string;
  fileName: string;
  dataUrl: string;
  onAddAnnotation: (anno: Omit<AnnotationItem, 'id' | 'createdAt'>) => void;
  onCopyWithCitation: (text: string, sourceLabel: string) => void;
  onAskPiWithQuote: (quote: string, sourceLabel: string) => void;
}

function dataUrlToBlob(dataUrl: string): Blob {
  const b64 = dataUrl.split(',')[1] || '';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
}

export const DocxOriginalViewer: React.FC<DocxOriginalViewerProps> = ({
  filePath,
  fileName,
  dataUrl,
  onAddAnnotation,
  onCopyWithCitation,
  onAskPiWithQuote,
}) => {
  const hostRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [selPop, setSelPop] = useState<{
    x: number;
    y: number;
    text: string;
    range: Range;
  } | null>(null);
  const [noteInputOpen, setNoteInputOpen] = useState(false);
  const [noteDraft, setNoteDraft] = useState('');

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const el = hostRef.current;
    if (!el) return;
    setSelPop(null);
    setNoteDraft('');
    setNoteInputOpen(false);
    const current = document.createElement('div');
    el.replaceChildren(current);
    Promise.resolve().then(() => renderAsync(dataUrlToBlob(dataUrl), current, undefined, {
      inWrapper: true,
      ignoreWidth: false,
      ignoreHeight: false,
      breakPages: true,
      useBase64URL: true,
    })).catch((e) => {
      if (!cancelled) setError(`Word 原版式渲染失败：${String(e)}`);
    });
    return () => {
      cancelled = true;
    };
  }, [dataUrl, filePath]);

  const handleMouseUp = () => {
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || !sel.toString().trim()) {
      setSelPop(null);
      return;
    }
    const range = sel.getRangeAt(0);
    if (!hostRef.current?.contains(range.commonAncestorContainer)) {
      setSelPop(null);
      return;
    }
    const box = range.getBoundingClientRect();
    setSelPop({
      x: Math.max(24, box.left + box.width / 2 - 140),
      y: Math.max(58, box.top - 44),
      text: sel.toString().trim(),
      range: range.cloneRange(),
    });
  };

  const applyHighlight = (
    color: AnnotationItem['color'],
    customNote?: string
  ) => {
    if (!selPop) return;
    try {
      const mark = document.createElement('mark');
      mark.className = color;
      selPop.range.surroundContents(mark);
    } catch {
      // Cross-element range fallback: still record annotation in drawer
    }
    onAddAnnotation({
      filePath,
      paraIndex: 0,
      color,
      quote: selPop.text.slice(0, 90),
      note: (customNote || '').trim() || '原件高亮标记',
    });
    window.getSelection()?.removeAllRanges();
    setSelPop(null);
    setNoteInputOpen(false);
    setNoteDraft('');
  };

  return (
    <div
      className="relative select-text pb-14"
      onMouseUp={(e) => {
        // A mouseup in the toolbar is not a new document selection.
        // Closing it here would unmount the button before its click.
        if (!(e.target as Element).closest('[data-docx-sel-pop]')) handleMouseUp();
      }}
      onMouseDown={(e) => {
        if (!(e.target as HTMLElement).closest('[data-docx-sel-pop]')) {
          setSelPop(null);
        } else if ((e.target as Element).closest('button')) {
          e.preventDefault();
        }
      }}
    >
      {error && <p role="alert" className="p-6 text-center text-[var(--danger)]">{error}</p>}
      <div
        ref={hostRef}
        className="docx-original-host mx-auto [&_.docx-wrapper]:!bg-transparent [&_.docx-wrapper]:!p-0 [&_section.docx]:!mb-5 [&_section.docx]:!rounded-[6px] [&_section.docx]:!shadow-[var(--shadow-paper)]"
      />

      {selPop && (
        <div
          data-docx-sel-pop
          style={{
            position: 'fixed',
            left: selPop.x,
            top: selPop.y,
            boxShadow: 'var(--shadow-popover)',
          }}
          className="z-50 flex items-center gap-1.5 rounded-[10px] bg-[var(--bg-toast)] px-2.5 py-1.5 text-white backdrop-blur-md"
        >
          {(
            [
              ['hl-yellow', 'var(--hl-yellow-swatch)', '琥珀黄'],
              ['hl-green', 'var(--hl-green-swatch)', '鼠尾草绿'],
              ['hl-blue', 'var(--hl-blue-swatch)', '天蓝'],
              ['hl-rose', 'var(--hl-rose-swatch)', '玫瑰红'],
            ] as const
          ).map(([cls, hex, title]) => (
            <button
              key={cls}
              type="button"
              title={title}
              onClick={() => applyHighlight(cls)}
              style={{ background: hex }}
              className="h-[17px] w-[17px] rounded-full border border-white/40 hover:scale-110"
            />
          ))}
          <span className="mx-0.5 h-3.5 w-[1px] bg-white/20" />
          <button
            type="button"
            onClick={() => {
              onCopyWithCitation(selPop.text, `《${fileName}》`);
              setSelPop(null);
            }}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <Copy size={11} strokeWidth={1.6} />
            <span>带出处复制</span>
          </button>
          <button
            type="button"
            onClick={() => setNoteInputOpen((v) => !v)}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <MessageSquarePlus size={11} strokeWidth={1.6} />
            <span>批注</span>
          </button>
          {noteInputOpen && (
            <input
              autoFocus
              value={noteDraft}
              onChange={(e) => setNoteDraft(e.target.value)}
              onKeyDown={(e) => {
                if (isImeKey(e.nativeEvent)) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  applyHighlight('hl-yellow', noteDraft);
                }
              }}
              placeholder="输入批注回车…"
              className="h-[22px] w-[140px] rounded-[5px] bg-white/15 px-2 text-[11.5px] text-white placeholder:text-white/55 focus:outline-none"
            />
          )}
          <button
            type="button"
            onClick={() => {
              onAskPiWithQuote(selPop.text, `《${fileName}》`);
              setSelPop(null);
            }}
            className="flex items-center gap-1 rounded-[5px] px-1.5 py-0.5 text-[11.5px] text-white/90 hover:bg-white/15"
          >
            <Sparkles size={11} strokeWidth={1.6} />
            <span>问助手</span>
          </button>
        </div>
      )}
    </div>
  );
};
