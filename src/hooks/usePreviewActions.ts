import { createContext, useContext } from 'react';
import type { AnnotationItem, TreeNode } from '../types';

type NewAnnotation = Omit<AnnotationItem, 'id' | 'createdAt'>;

export const PreviewActions = createContext<{
  caseId?: string;
  annotations: AnnotationItem[];
  save: (annotation: NewAnnotation) => void;
  ask: (path: string, quote: string, source: string) => void;
} | null>(null);

export function usePreviewActions(caseId: string, file: TreeNode | undefined, notify: (message: string) => void) {
  const actions = useContext(PreviewActions);
  const current = actions?.caseId === caseId ? actions : null;
  const stale = () => notify('预览来源已变化，请重新打开原件');
  return {
    annotations: current?.annotations.filter(item => !item.linkPending && item.filePath === file?.path) ?? [],
    onAddAnnotation: (item: NewAnnotation) => {
      if (!current || !file || item.filePath !== file.path) return stale();
      current.save({...item, fileName:file.name, relPath:file.relPath});
    },
    onAskPiWithQuote: (quote: string, source: string) => {
      if (!current || !file) return stale();
      current.ask(file.path, quote, source);
    },
  };
}
