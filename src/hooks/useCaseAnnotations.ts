import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { backend } from '../lib/backend';
import { annotationLinks, manualMove } from '../lib/annotationLinks';
import type { AnnotationItem, TreeNode } from '../types';

type Change = (rows: AnnotationItem[]) => AnnotationItem[];
export function useCaseAnnotations(caseId: string | null, files: TreeNode[], toast: (s:string) => void) {
  const [snapshot, setSnapshot] = useState<{id:string; rows:AnnotationItem[]} | null>(null);
  const resolve = useMemo(() => annotationLinks(files), [files]);
  const generation = useRef(0);
  const owner = useRef(caseId);
  owner.current = caseId;
  const annotations = useMemo(() => snapshot?.id === caseId && snapshot ? resolve(snapshot.rows) : [],
    [snapshot, caseId, resolve]);

  // Reconcile only complete tree snapshots. All writers re-read under the
  // existing per-case lock and compare-and-swap the original JSON.
  useEffect(() => {
    if (!caseId) {
      setSnapshot(null);
      return;
    }
    let disposed = false;
    const refresh = async () => {
      const seq = ++generation.current;
      let loaded: AnnotationItem[] | undefined;
      try {
        const rows = await backend.updateAnnotations(caseId, current => {
          loaded = current;
          return disposed || seq !== generation.current ? current : resolve(current);
        });
        if (!disposed && seq === generation.current) setSnapshot({id:caseId, rows});
      } catch (e) {
        if (disposed || seq !== generation.current) return;
        if (loaded) setSnapshot({id:caseId, rows:loaded});
        toast((loaded ? '批注关联尚未保存：' : '读取既有批注失败：') + String(e).slice(0, 70));
      }
    };
    void refresh();
    window.addEventListener('focus', refresh);
    return () => {
      disposed = true;
      window.removeEventListener('focus', refresh);
    };
  }, [caseId, resolve, toast]);

  const write = useCallback(async (id:string, change:Change, message?:string) => {
    const seq = owner.current === id ? ++generation.current : -1;
    try {
      const rows = await backend.updateAnnotations(id, change);
      if (seq === generation.current && owner.current === id) {
        setSnapshot({id, rows});
        if (message) toast(message);
      }
      return true;
    } catch (e) {
      toast('批注更新失败：' + String(e).slice(0, 80));
      return false;
    }
  }, [toast]);

  const updateAnnotations = (id:string, change:Change, message?:string) =>
    write(id, rows => resolve(change(rows)), message);
  const moveAnnotations = (id:string, from:string, to:string, after:TreeNode[]) =>
    write(id, rows => manualMove(rows, files, after, from, to));
  const wordSaved = (path:string, newId?:string) => {
    const previous = files.find(file => file.path === path)?.fileIdentity;
    if (caseId && previous && newId && previous !== newId) {
      return write(caseId, rows => resolve(rows).map(row =>
        row.filePath === path && row.fileIdentity === previous ? {...row,fileIdentity:newId} : row));
    }
  };
  return { annotations, updateAnnotations, moveAnnotations, wordSaved };
}
