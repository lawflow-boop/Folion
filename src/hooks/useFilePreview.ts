import { useEffect, useMemo, useState } from 'react';
import type { FilePreview, TreeNode } from '../types';
import { backend } from '../lib/backend';

export function useFilePreview(path: string | null, files: TreeNode[], revision: number, toast: (msg: string) => void) {
  const file = files.find(f => f.path === path);
  // Even when the path stays the same, the previous text is no longer a
  // valid source for selection, citations or review once its version changes.
  const request = useMemo(() => ({path}), [path, file?.size, file?.modifiedMs, file?.fileRevision, revision]);
  const [loaded, setLoaded] = useState<{request: typeof request; preview: FilePreview} | null>(null);
  useEffect(() => {
    if (!request.path) {
      setLoaded(null);
      return;
    }
    let cancelled = false;
    void backend.readFileText(request.path).then(preview => {
      if (!cancelled && preview.path === request.path) setLoaded({request, preview});
    }).catch(err => {
      if (cancelled) return;
      setLoaded(null);
      toast(`无法预览文件（${String(err).slice(0, 64)}）`);
    });
    return () => { cancelled = true; };
  }, [request, toast]);
  return loaded?.request === request ? loaded.preview : null;
}
