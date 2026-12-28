import { isImeKey } from '../lib/keyboard';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Copy,
  ExternalLink,
  Folder,
  FolderInput,
  FolderOpen,
  FolderPlus,
  LayoutGrid,
  ListTree,
  Loader2,
  Pencil,
  PictureInPicture2,
  Plus,
  Search,
  Sparkles,
  SplitSquareHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import type { CaseProceeding, CaseSummary, TreeNode } from '../types';
import { compactTreeNode } from '../lib/templates';
import { FileTypeIcon } from './FileTypeIcon';
import { FOLDER_VECTOR_PALETTE } from '../lib/exportThemes';

interface FileTreeProps {
  activeCase: CaseSummary | null;
  proceedings: CaseProceeding[];
  activeProceeding: CaseProceeding | null;
  onSelectProceeding: (id: string) => void;
  onAddProceeding: (proc: Omit<CaseProceeding, 'id'>) => Promise<boolean>;
  onDeleteProceeding: (id: string) => void;
  nodes: TreeNode[];
  activePath: string | null;
  expandedFolders: string[];
  customOrder: string[];
  onToggleFolder: (relPath: string) => void;
  onOpenFile: (node: TreeNode, pinned: boolean) => void;
  onSplitFile: (node: TreeNode) => void;
  onPopoutFile: (node: TreeNode) => void;
  onDropFileToAi: (node: TreeNode) => void;
  onCreateFolder: (parentRelPath: string | null) => void;
  onRenameItem: (node: TreeNode) => void;
  onMoveFile: (node: TreeNode, targetFolderPath: string, targetFolderName: string) => void;
  onReorderItem: (dragRelPath: string, targetRelPath: string, pos: 'before' | 'after') => void;
  onInternalDragChange: (active: boolean) => void;
  onTrashItem: (node: TreeNode) => void;
  onTrashCase: () => void;
  onOpenSystem: (node: TreeNode) => void;
  onRevealFinder: (node: TreeNode) => void;
  onCopyCitation: (node: TreeNode) => void;
  onRefineWithMineru?: (node: TreeNode) => void;
  onUpdateCaseMeta: (meta: {
    stage: string;
    role: string;
    caseNumber: string;
    ourParty: string;
    opposingParty: string;
    claimAmount: string;
    causeOfAction: string;
    court: string;
    coreIssues: string;
    nextMilestone: string;
    boundFolderRel?: string;
  }, original: CaseSummary) => Promise<boolean>;
  aiExtractingMeta?: boolean;
  onAiRefreshCaseMeta: () => void;
}

export const FileTree: React.FC<FileTreeProps> = ({
  activeCase,
  proceedings,
  activeProceeding,
  onSelectProceeding,
  onAddProceeding,
  onDeleteProceeding,
  nodes,
  activePath,
  expandedFolders,
  customOrder,
  onToggleFolder,
  onOpenFile,
  onSplitFile,
  onPopoutFile,
  onDropFileToAi,
  onCreateFolder,
  onRenameItem,
  onMoveFile,
  onReorderItem,
  onInternalDragChange,
  onTrashItem,
  onTrashCase,
  onOpenSystem,
  onRevealFinder,
  onCopyCitation,
  onRefineWithMineru,
  onUpdateCaseMeta,
  aiExtractingMeta,
  onAiRefreshCaseMeta,
}) => {
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'grid' | 'tree'>(() => {
    try {
      const saved = localStorage.getItem('clearfolio_file_view_mode');
      return saved === 'tree' ? 'tree' : 'grid';
    } catch {
      return 'grid';
    }
  });
  const [currentFolderRel, setCurrentFolderRel] = useState('');

  useEffect(() => {
    setCurrentFolderRel('');
  }, [activeCase?.id]);

  const switchViewMode = (next: 'grid' | 'tree') => {
    setViewMode(next);
    try {
      localStorage.setItem('clearfolio_file_view_mode', next);
    } catch {
      // ignore
    }
  };
  const [dragState, setDragState] = useState<{
    node: TreeNode;
    x: number;
    y: number;
    active: boolean;
  } | null>(null);
  const [dropHint, setDropHint] = useState<{
    relPath: string;
    path: string;
    name: string;
    mode: 'into' | 'before' | 'after' | 'root' | 'ai';
  } | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{
    x: number;
    y: number;
    node: TreeNode;
    showMoveList?: boolean;
  } | null>(null);

  useEffect(() => {
    if (!ctxMenu) return;
    const close = () => setCtxMenu(null);
    const onKey = (e: KeyboardEvent) => {
      if (isImeKey(e)) return;
      if (e.key === 'Escape') close();
    };
    window.addEventListener('click', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [ctxMenu]);

  // Pure Pointer Events 1:1 drag (never triggers WKWebView / Tauri OS file-drop!)
  const startPointerDrag = (e: React.PointerEvent, node: TreeNode) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button')) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let started = false;
    let latestHint: typeof dropHint = null;

    // Direct parent path of the dragged item so we never accidentally re-drop into its own parent
    const nodeParentPath = node.path.slice(0, node.path.lastIndexOf('/'));

    const onMove = (ev: PointerEvent) => {
      const dist = Math.hypot(ev.clientX - startX, ev.clientY - startY);
      if (!started && dist < 8) return;
      if (!started) {
        started = true;
        onInternalDragChange(true);
      }
      setDragState({ node, x: ev.clientX, y: ev.clientY, active: true });

      const under = document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null;

      // 1. Explicit drop onto a breadcrumb folder item (for intentional move to parent/root in Grid view)
      const bcBtn = under?.closest('[data-breadcrumb-path]') as HTMLElement | null;
      if (bcBtn) {
        const path = bcBtn.dataset.breadcrumbPath || '';
        const name = bcBtn.dataset.breadcrumbName || '根目录';
        if (path && path !== nodeParentPath && path !== node.path) {
          latestHint = {
            relPath: `__bc__${path}`,
            path,
            name,
            mode: 'into',
          };
          setDropHint(latestHint);
          return;
        }
      }

      // 2. Drop onto a folder or file row/tile
      const row = under?.closest('[data-tree-rel]') as HTMLElement | null;
      if (row) {
        const relPath = row.dataset.treeRel || '';
        const path = row.dataset.treePath || '';
        const name = row.dataset.treeName || '';
        const kind = row.dataset.treeKind || 'file';
        const isGridTile = row.dataset.treeLayout === 'grid';
        const isSelfOrDescendant =
          relPath === node.relPath || relPath.startsWith(node.relPath + '/');

        if (relPath && !isSelfOrDescendant) {
          const rect = row.getBoundingClientRect();
          const ratioY = (ev.clientY - rect.top) / Math.max(1, rect.height);
          const ratioX = (ev.clientX - rect.left) / Math.max(1, rect.width);

          if (kind === 'folder') {
            // Prevent dropping into the folder it is already directly inside
            const alreadyInside = path === nodeParentPath;
            const inCenter = isGridTile
              ? ratioX >= 0.16 && ratioX <= 0.84 && ratioY >= 0.16 && ratioY <= 0.84
              : ratioY >= 0.3 && ratioY <= 0.7;

            if (inCenter && !alreadyInside) {
              latestHint = { relPath, path, name, mode: 'into' };
              setDropHint(latestHint);
              return;
            }
            if (!isGridTile) {
              const mode: 'before' | 'after' = ratioY < 0.5 ? 'before' : 'after';
              latestHint = { relPath, path, name, mode };
              setDropHint(latestHint);
              return;
            }
            // Grazing edge of a folder tile in grid view: no accidental drop
            latestHint = null;
            setDropHint(null);
            return;
          } else {
            const mode: 'before' | 'after' = isGridTile
              ? ratioX < 0.5
                ? 'before'
                : 'after'
              : ratioY < 0.5
              ? 'before'
              : 'after';
            latestHint = { relPath, path, name, mode };
            setDropHint(latestHint);
            return;
          }
        }
      }

      // 3. Drag file into right AI composer drop zone
      const inAi = under?.closest('[data-ai-drop-zone]');
      if (inAi && node.kind === 'file') {
        latestHint = {
          relPath: '__ai__',
          path: '',
          name: 'AI 案件助手',
          mode: 'ai',
        };
        setDropHint(latestHint);
        return;
      }

      // 4. Empty space / gaps: DO NOT move to root/parent! Releasing cancels safely.
      latestHint = null;
      setDropHint(null);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      if (started) {
        if (latestHint) {
          if (latestHint.mode === 'ai') {
            onDropFileToAi(node);
          } else if (latestHint.mode === 'into') {
            onMoveFile(node, latestHint.path, latestHint.name);
          } else if (latestHint.mode === 'before' || latestHint.mode === 'after') {
            onReorderItem(node.relPath, latestHint.relPath, latestHint.mode);
          }
        }
        setDragState(null);
        setDropHint(null);
        onInternalDragChange(false);
      }
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  // Bottom-left Case Overview Card & Multi-Proceeding state
  const [infoExpanded, setInfoExpanded] = useState(true);
  const [savingInfo, setSavingInfo] = useState(false);
  const [editingInfo, setEditingInfo] = useState(false);
  useEffect(() => setEditingInfo(false), [activeCase?.id, activeProceeding?.id]);
  const currentIssues = activeProceeding ? activeProceeding.coreIssues : activeCase?.coreIssues;
  const currentMilestone = activeProceeding ? activeProceeding.nextMilestone : activeCase?.nextMilestone;
  const [submittingProc, setSubmittingProc] = useState(false);
  const [addingProc, setAddingProc] = useState(false);
  const [filterByProcDir, setFilterByProcDir] = useState(false);
  const [procDraft, setProcDraft] = useState({
    stage: '二审',
    role: '我方为上诉人',
    caseNumber: '',
    court: '',
    boundFolderRel: '',
  });
  // Store only user changes (including explicit empty strings). The other
  // fields follow fresh profile data and folder renames while editing.
  const [metaChanges, setMetaDraft] = useState<Partial<Parameters<FileTreeProps['onUpdateCaseMeta']>[0]>>({});

  useEffect(() => {
    // Reset directory filter if active proceeding has no bound folder
    if (!activeProceeding?.boundFolderRel) {
      setFilterByProcDir(false);
    }
  }, [activeProceeding?.id, activeProceeding?.boundFolderRel]);

  const allFolderRels = useMemo(() => {
    const out: string[] = [];
    const walk = (list: TreeNode[]) => {
      for (const n of list) {
        if (n.kind === 'folder') {
          out.push(n.relPath);
          if (n.children.length) walk(n.children);
        }
      }
    };
    walk(nodes);
    return out;
  }, [nodes]);

  const scopedNodes = useMemo(() => {
    if (!filterByProcDir || !activeProceeding?.boundFolderRel) return nodes;
    const findSub = (list: TreeNode[]): TreeNode[] | null => {
      for (const n of list) {
        if (n.kind === 'folder') {
          if (n.relPath === activeProceeding.boundFolderRel) return n.children;
          const found = findSub(n.children);
          if (found) return found;
        }
      }
      return null;
    };
    return findSub(nodes) || nodes;
  }, [nodes, filterByProcDir, activeProceeding?.boundFolderRel]);

  const ordered = useMemo(() => {
    const applyOrder = (list: TreeNode[]): TreeNode[] => {
      const sorted = [...list].sort((a, b) => {
        const ia = customOrder.indexOf(a.relPath);
        const ib = customOrder.indexOf(b.relPath);
        if (ia !== -1 && ib !== -1) return ia - ib;
        if (ia !== -1) return -1;
        if (ib !== -1) return 1;
        return 0;
      });
      return sorted.map((n) =>
        n.kind === 'folder' ? { ...n, children: applyOrder(n.children) } : n
      );
    };
    return applyOrder(scopedNodes);
  }, [scopedNodes, customOrder]);

  const folderByPath = useMemo(() => new Map(collectFolders(nodes).map(n => [n.path, n])), [nodes]);
  const compacted = useMemo(() => ordered.map(compactTreeNode), [ordered]);
  const folders = useMemo(() => {
    const map = new Map<string, TreeNode[]>();
    const visit = (list: TreeNode[]) => {
      for (const n of list) if (n.kind === 'folder') {
        map.set(n.relPath, n.children);
        visit(n.children);
      }
    };
    visit(ordered);
    return map;
  }, [ordered]);

  useEffect(() => {
    let path = currentFolderRel;
    while (path && !folders.has(path)) path = path.split('/').slice(0, -1).join('/');
    if (path !== currentFolderRel) setCurrentFolderRel(path);
  }, [folders, currentFolderRel]);

  const filterTree = (list: TreeNode[], q: string): TreeNode[] => {
    if (!q) return list;
    const out: TreeNode[] = [];
    for (const item of list) {
      if (item.kind === 'file') {
        if (item.name.toLowerCase().includes(q)) out.push(item);
      } else {
        const matchedChildren = filterTree(item.children, q);
        if (matchedChildren.length > 0 || item.name.toLowerCase().includes(q)) {
          out.push({ ...item, children: matchedChildren });
        }
      }
    }
    return out;
  };

  const visibleNodes = useMemo(
    () => filterTree(compacted, query.trim().toLowerCase()),
    [compacted, query]
  );

  // Locate current folder's children for macOS Finder Icon Grid mode
  const gridItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q) {
      const flat: TreeNode[] = [];
      const walk = (list: TreeNode[]) => {
        for (const n of list) {
          if (n.kind === 'file') {
            if (n.name.toLowerCase().includes(q)) flat.push(n);
          } else {
            if (n.name.toLowerCase().includes(q)) flat.push(n);
            walk(n.children);
          }
        }
      };
      walk(ordered);
      return flat;
    }
    return folders.get(currentFolderRel) ?? ordered;
  }, [ordered, folders, currentFolderRel, query]);

  const folderBreadcrumbs = useMemo(() => {
    if (!currentFolderRel) return [];
    const parts = currentFolderRel.split('/');
    return parts.map((name, idx) => ({
      name,
      relPath: parts.slice(0, idx + 1).join('/'),
    }));
  }, [currentFolderRel]);

  const metaDraft = {
    stage: activeProceeding?.stage || activeCase?.stage || '一审',
    role: activeProceeding?.role || activeCase?.role || '我方为原告',
    caseNumber: activeProceeding?.caseNumber ?? activeCase?.caseNumber ?? '',
    ourParty: activeCase?.ourParty || '',
    opposingParty: activeCase?.opposingParty || '',
    claimAmount: activeCase?.claimAmount || '',
    causeOfAction: activeCase?.causeOfAction || '',
    court: activeProceeding?.court ?? activeCase?.court ?? '',
    coreIssues: currentIssues ?? '',
    nextMilestone: currentMilestone ?? '',
    boundFolderRel: activeProceeding?.boundFolderRel || '',
    ...metaChanges,
  };
  const openEditMeta = () => {
    if (!activeCase) return;
    setMetaDraft({});
    setInfoExpanded(true);
    setAddingProc(false);
    setEditingInfo(true);
  };

  const renderNodes = (list: TreeNode[], depth = 0) =>
    list.map((node) => {
      if (node.kind === 'folder') {
        const isOpen =
          Boolean(query.trim()) || expandedFolders.includes(node.relPath);
        const fileCount = countFiles(node);
        const hint = dropHint?.relPath === node.relPath ? dropHint.mode : null;
        return (
          <div key={node.relPath}>
            <div
              data-tree-rel={node.relPath}
              data-tree-path={node.path}
              data-tree-name={node.name}
              data-tree-kind="folder"
              onPointerDown={(e) => startPointerDrag(e, node)}
              onClick={() => onToggleFolder(node.relPath)}
              onContextMenu={(e) => {
                e.preventDefault();
                setCtxMenu({ x: e.clientX, y: e.clientY, node: folderByPath.get(node.path) ?? node });
              }}
              style={{ paddingLeft: `${8 + depth * 14}px` }}
              className={`group relative flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[6px] pr-1.5 text-[12.5px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)] ${
                hint === 'into'
                  ? 'bg-[var(--accent-soft)] outline-[1.5px] outline-[var(--accent)]'
                  : ''
              }`}
              title={`${node.name}（右键可新建子文件夹、重命名或移入废纸篓；按住拖拽可调整顺序或移入其他目录）`}
            >
              {hint === 'before' && (
                <div className="pointer-events-none absolute left-2 right-2 top-0 h-[2px] rounded-full bg-[var(--accent)]" />
              )}
              {hint === 'after' && (
                <div className="pointer-events-none absolute bottom-0 left-2 right-2 h-[2px] rounded-full bg-[var(--accent)]" />
              )}
              <ChevronRight
                size={13}
                strokeWidth={1.6}
                className={`shrink-0 text-[var(--text-tertiary)] transition-transform duration-150 ${
                  isOpen ? 'rotate-90' : ''
                }`}
              />
              {isOpen ? (
                <FolderOpen
                  size={14}
                  strokeWidth={1.5}
                  className="shrink-0"
                  style={{
                    color: 'var(--folder-ink)',
                  }}
                />
              ) : (
                <Folder
                  size={14}
                  strokeWidth={1.5}
                  className="shrink-0"
                  style={{
                    color: 'var(--folder-ink)',
                  }}
                />
              )}
              <span className="min-w-0 flex-1 truncate">
                {node.name.split(' / ').map((part, i, chain) => {
                  const path = node.path.slice(0, -chain.join('/').length) + chain.slice(0, i + 1).join('/');
                  const actual = folderByPath.get(path);
                  return <span key={path} onContextMenu={e => {
                    if (!actual) return;
                    e.preventDefault();
                    e.stopPropagation();
                    setCtxMenu({ x: e.clientX, y: e.clientY, node: actual });
                  }}>{i ? ' / ' : ''}{part}</span>;
                })}
              </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCreateFolder(node.relPath);
                  }}
                  title="在此新建子文件夹"
                  className="hidden h-5 w-5 shrink-0 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)] group-hover:flex"
                >
                  <FolderPlus size={12} strokeWidth={1.5} />
                </button>
              <span className="tabular text-[11px] text-[var(--text-tertiary)]">
                {fileCount}
              </span>
            </div>
            {isOpen && node.children.length > 0 && (
              <div>{renderNodes(node.children, depth + 1)}</div>
            )}
          </div>
        );
      }

      const isSelected = node.path === activePath;
      const hint = dropHint?.relPath === node.relPath ? dropHint.mode : null;
      return (
        <div
          key={node.path}
          data-tree-rel={node.relPath}
          data-tree-path={node.path}
          data-tree-name={node.name}
          data-tree-kind="file"
          onPointerDown={(e) => startPointerDrag(e, node)}
          onClick={(e) => {
            if (e.metaKey || e.ctrlKey) {
              e.preventDefault();
              onSplitFile(node);
            } else {
              onOpenFile(node, false);
            }
          }}
          onDoubleClick={() => onOpenFile(node, true)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu({ x: e.clientX, y: e.clientY, node });
          }}
          style={{ paddingLeft: `${18 + depth * 14}px` }}
          className={`group relative flex h-[28px] cursor-pointer items-center gap-1.5 rounded-[6px] pr-1.5 text-[12.5px] transition-colors ${
            isSelected
              ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
          title={`${node.name}（单击打开，⌘+单击送入右侧对照区，右键可弹出独立窗口）`}
        >
          {hint === 'before' && (
            <div className="pointer-events-none absolute left-3 right-2 top-0 h-[2px] rounded-full bg-[var(--accent)]" />
          )}
          {hint === 'after' && (
            <div className="pointer-events-none absolute bottom-0 left-3 right-2 h-[2px] rounded-full bg-[var(--accent)]" />
          )}
          <FileTypeIcon name={node.name} size={15} />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          <div className="hidden items-center gap-0.5 group-hover:flex">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onSplitFile(node);
              }}
              title="在右侧并排对照"
              className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]"
            >
              <SplitSquareHorizontal size={12} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      );
    });

  return (
    <div
      className="flex h-full flex-col"
      onClick={() => ctxMenu && setCtxMenu(null)}
    >
      {/* Top: Search + View Mode Switcher (macOS Finder Icons / Tree) + New Folder */}
      <div className="flex items-center gap-1.5 px-2.5 pt-2.5 pb-2">
        <div className="relative flex min-w-0 flex-1 items-center">
          <Search
            size={13}
            strokeWidth={1.5}
            className="pointer-events-none absolute left-2.5 text-[var(--text-tertiary)]"
          />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="筛选本案文件…"
            className="h-[28px] w-full rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-subtle)] pl-7 pr-2 text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-tertiary)] focus:border-[var(--accent)] focus:bg-[var(--bg-paper)] focus:shadow-[0_0_0_3px_var(--accent-soft)] focus:outline-none"
          />
        </div>

        <div
          className="flex h-[28px] shrink-0 items-center rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-subtle)] p-[2px]"
          title="切换文件夹图标视图 / 折叠列表视图"
        >
          <button
            type="button"
            onClick={() => switchViewMode('grid')}
            title="macOS 文件夹图标视图"
            className={`flex h-[22px] w-[24px] items-center justify-center rounded-[5px] transition-colors ${
              viewMode === 'grid'
                ? 'bg-[var(--bg-paper)] text-[var(--accent)] shadow-[var(--shadow-control)]'
                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <LayoutGrid size={13} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            onClick={() => switchViewMode('tree')}
            title="折叠树状列表视图"
            className={`flex h-[22px] w-[24px] items-center justify-center rounded-[5px] transition-colors ${
              viewMode === 'tree'
                ? 'bg-[var(--bg-paper)] text-[var(--accent)] shadow-[var(--shadow-control)]'
                : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
            }`}
          >
            <ListTree size={13} strokeWidth={1.6} />
          </button>
        </div>

        <button
          type="button"
          onClick={() =>
            onCreateFolder(viewMode === 'grid' && currentFolderRel ? currentFolderRel : null)
          }
          title={
            viewMode === 'grid' && currentFolderRel
              ? `在「${currentFolderRel.split('/').pop()}」下新建文件夹`
              : '在案件根目录新建文件夹'
          }
          className="flex h-[28px] w-[28px] shrink-0 items-center justify-center rounded-[7px] border border-[var(--hairline)] bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:border-[var(--accent-border)] hover:text-[var(--accent)]"
        >
          <FolderPlus size={14} strokeWidth={1.5} />
        </button>
      </div>

      {/* Optional Proceeding Subdirectory Filter Banner */}
      {activeProceeding?.boundFolderRel && (
        <div className="flex items-center justify-between gap-1.5 border-b border-[var(--hairline)] bg-[var(--accent-soft)]/60 px-2.5 py-1 text-[11px]">
          <span className="truncate text-[var(--accent)]">
            {filterByProcDir
              ? `仅看「${activeProceeding.stage}」目录`
              : `全案共享（已绑定 ${activeProceeding.stage} 目录）`}
          </span>
          <button
            type="button"
            onClick={() => {
              setFilterByProcDir((v) => !v);
              setCurrentFolderRel('');
            }}
            className="shrink-0 rounded bg-[var(--bg-paper)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)] hover:opacity-90"
          >
            {filterByProcDir ? '看全案' : '只看本程序'}
          </button>
        </div>
      )}

      {/* Finder Breadcrumb Bar when browsing inside a subfolder in Icon View */}
      {viewMode === 'grid' && currentFolderRel && !query.trim() && (
        <div className="flex items-center gap-1 border-b border-[var(--hairline)] bg-[var(--bg-paper)]/70 px-2.5 py-1.5 text-[11.5px]">
          <button
            type="button"
            onClick={() => {
              const parts = currentFolderRel.split('/');
              parts.pop();
              setCurrentFolderRel(parts.join('/'));
            }}
            title="返回上一级文件夹"
            className="flex h-5 w-5 shrink-0 items-center justify-center rounded-[5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <ArrowLeft size={12} strokeWidth={1.7} />
          </button>
          <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto whitespace-nowrap">
            <button
              type="button"
              data-breadcrumb-path={activeCase?.path || ''}
              data-breadcrumb-name="案件根目录"
              onClick={() => setCurrentFolderRel('')}
              className={`rounded px-1 py-0.5 transition-colors ${
                dropHint?.relPath === `__bc__${activeCase?.path || ''}`
                  ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)] ring-1 ring-[var(--accent)]'
                  : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
              }`}
            >
              根目录
            </button>
            {folderBreadcrumbs.map((bc, idx) => {
              const bcFullPath = activeCase ? `${activeCase.path}/${bc.relPath}` : '';
              const isBcDrop = dropHint?.relPath === `__bc__${bcFullPath}`;
              return (
                <React.Fragment key={bc.relPath}>
                  <ChevronRight size={11} className="shrink-0 text-[var(--text-quaternary)]" />
                  <button
                    type="button"
                    data-breadcrumb-path={bcFullPath}
                    data-breadcrumb-name={bc.name}
                    onClick={() => setCurrentFolderRel(bc.relPath)}
                    className={`max-w-[100px] truncate rounded px-1 py-0.5 transition-colors ${
                      isBcDrop
                        ? 'bg-[var(--accent-soft)] font-semibold text-[var(--accent)] ring-1 ring-[var(--accent)]'
                        : idx === folderBreadcrumbs.length - 1
                        ? 'font-semibold text-[var(--text-primary)]'
                        : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
                    }`}
                  >
                    {bc.name}
                  </button>
                </React.Fragment>
              );
            })}
          </div>
        </div>
      )}

      {/* Middle: macOS Finder Icon Grid OR Collapsible Tree */}
      <div
        data-tree-root-zone
        className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-4"
      >
        {viewMode === 'grid' ? (
          gridItems.length === 0 ? (
            <div className="px-3 py-10 text-center text-[12px] text-[var(--text-tertiary)]">
              {query ? '无匹配文件' : '此文件夹为空，可拖入文件或点右上角新建文件夹'}
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-1.5 px-1 pt-1">
              {gridItems.map((node) => {
                const hint = dropHint?.relPath === node.relPath ? dropHint.mode : null;
                if (node.kind === 'folder') {
                  const cnt = countFiles(node);
                  return (
                    <div
                      key={node.relPath}
                      data-tree-rel={node.relPath}
                      data-tree-path={node.path}
                      data-tree-name={node.name}
                      data-tree-kind="folder"
                      data-tree-layout="grid"
                      onPointerDown={(e) => startPointerDrag(e, node)}
                      onClick={() => setCurrentFolderRel(node.relPath)}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        setCtxMenu({ x: e.clientX, y: e.clientY, node });
                      }}
                      title={`${node.name}（点击进入文件夹，右键可新建/重命名/删除）`}
                      className={`group flex cursor-pointer flex-col items-center rounded-[10px] px-2 py-2.5 text-center transition-colors hover:bg-[var(--bg-hover)] ${
                        hint === 'into'
                          ? 'bg-[var(--accent-soft)] ring-2 ring-[var(--accent)]'
                          : ''
                      }`}
                    >
                      <div className="relative mb-1.5 flex h-[44px] w-[52px] items-center justify-center">
                        <MacFolderIcon />
                      </div>
                      <div className="line-clamp-2 w-full break-words text-[11.5px] font-medium leading-[1.32] text-[var(--text-primary)]">
                        {node.name}
                      </div>
                      <div className="mt-0.5 text-[10px] text-[var(--text-tertiary)]">
                        {cnt} 项
                      </div>
                    </div>
                  );
                }

                const isSelected = node.path === activePath;
                return (
                  <div
                    key={node.path}
                    data-tree-rel={node.relPath}
                    data-tree-path={node.path}
                    data-tree-name={node.name}
                    data-tree-kind="file"
                    data-tree-layout="grid"
                    onPointerDown={(e) => startPointerDrag(e, node)}
                    onClick={(e) => {
                      if (e.metaKey || e.ctrlKey) {
                        e.preventDefault();
                        onSplitFile(node);
                      } else {
                        onOpenFile(node, false);
                      }
                    }}
                    onDoubleClick={() => onOpenFile(node, true)}
                    onContextMenu={(e) => {
                      e.preventDefault();
                      setCtxMenu({ x: e.clientX, y: e.clientY, node });
                    }}
                    title={`${node.name}（单击打开，⌘+单击右侧对照，拖到右侧加入 AI 讨论）`}
                    className={`group flex cursor-pointer flex-col items-center rounded-[10px] px-2 py-2.5 text-center transition-colors ${
                      isSelected
                        ? 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent-border)]'
                        : 'hover:bg-[var(--bg-hover)]'
                    }`}
                  >
                    <div className="mb-1.5 flex h-[44px] w-[44px] items-center justify-center rounded-[10px] bg-[var(--bg-paper)] shadow-[var(--shadow-message)]">
                      <FileTypeIcon name={node.name} size={26} />
                    </div>
                    <div
                      className={`line-clamp-2 w-full break-words text-[11.5px] leading-[1.32] ${
                        isSelected
                          ? 'font-semibold text-[var(--accent)]'
                          : 'font-medium text-[var(--text-primary)]'
                      }`}
                    >
                      {node.name}
                    </div>
                  </div>
                );
              })}
            </div>
          )
        ) : visibleNodes.length === 0 ? (
          <div className="px-3 py-8 text-center text-[12px] text-[var(--text-tertiary)]">
            {query ? '无匹配文件' : '此案件目录暂无文件，可从「收件箱」拖入材料'}
          </div>
        ) : (
          renderNodes(visibleNodes)
        )}
      </div>

      {/* Bottom-Left: Case Basic Info Card + Multi-Proceeding Switcher (一审 / 二审 / 再审 / 执行) */}
      {activeCase && (
        <div className="shrink-0 border-t border-[var(--hairline)] bg-[var(--bg-paper)]/75 px-3 py-2.5">
          {/* Multi-Proceeding Switcher Bar */}
          <div className="mb-2 flex flex-wrap items-center gap-1">
            {proceedings.map((p) => {
              const isAct = p.id === activeProceeding?.id;
              return (
                <div
                  key={p.id}
                  className={`group flex items-center rounded-[5px] text-[11px] font-medium transition-colors ${
                    isAct
                      ? 'bg-[var(--accent-fill)] text-white'
                      : 'bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-active)] hover:text-[var(--text-primary)]'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      onSelectProceeding(p.id);
                      setAddingProc(false);
                      setEditingInfo(false);
                    }}
                    className="px-2 py-0.5"
                  >
                    {p.stage}
                  </button>
                  {proceedings.length > 1 && isAct && (
                    <button
                      type="button"
                      title={`移除「${p.stage}」程序`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteProceeding(p.id);
                      }}
                      className="pr-1 opacity-75 hover:opacity-100"
                    >
                      <X size={10} />
                    </button>
                  )}
                </div>
              );
            })}
            <button
              type="button"
              onClick={() => {
                setInfoExpanded(true);
                setEditingInfo(false);
                const nextStage = proceedings.some((p) => p.stage === '二审')
                  ? proceedings.some((p) => p.stage === '执行')
                    ? '再审'
                    : '执行'
                  : '二审';
                const defaultRoleMap: Record<string, string> = {
                  一审: '我方为原告',
                  二审: '我方为上诉人',
                  再审: '我方为再审申请人',
                  执行: '我方为申请执行人',
                  仲裁: '我方为申请人',
                };
                setProcDraft({
                  stage: nextStage,
                  role: defaultRoleMap[nextStage] || '我方为上诉人',
                  caseNumber: '',
                  court: '',
                  boundFolderRel: '',
                });
                setAddingProc((v) => !v);
              }}
              title="在本案下新增二审、再审、执行等程序（案卷全案共享，案号/地位/庭审按程序独立）"
              className="flex items-center gap-0.5 rounded-[5px] border border-dashed border-[var(--hairline-strong)] px-1.5 py-0.5 text-[10.5px] text-[var(--text-tertiary)] hover:border-[var(--accent)] hover:text-[var(--accent)]"
            >
              <Plus size={10} />
              <span>新增程序</span>
            </button>
          </div>

          {addingProc && (
            <div className="mb-2 space-y-1.5 rounded-[8px] border border-[var(--accent-border)] bg-[var(--bg-canvas)] p-2 text-[11.5px]">
              <div className="flex flex-wrap gap-1">
                {(['一审', '二审', '再审', '执行', '仲裁'] as const).map((st) => {
                  const roleMap: Record<string, string> = {
                    一审: '我方为原告',
                    二审: '我方为上诉人',
                    再审: '我方为再审申请人',
                    执行: '我方为申请执行人',
                    仲裁: '我方为申请人',
                  };
                  return (
                    <button
                      key={st}
                      type="button"
                      onClick={() =>
                        setProcDraft((d) => ({
                          ...d,
                          stage: st,
                          role: roleMap[st] || d.role,
                        }))
                      }
                      className={`rounded px-1.5 py-0.5 text-[10.5px] font-medium ${
                        procDraft.stage === st
                          ? 'bg-[var(--accent-fill)] text-white'
                          : 'bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--accent-soft)]'
                      }`}
                    >
                      {st}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-2 gap-1">
                <input
                  value={procDraft.stage}
                  onChange={(e) => setProcDraft((d) => ({ ...d, stage: e.target.value }))}
                  placeholder="程序名称（如二审）"
                  className="h-[24px] rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[11px]"
                />
                <input
                  value={procDraft.role}
                  onChange={(e) => setProcDraft((d) => ({ ...d, role: e.target.value }))}
                  placeholder="我方地位（如上诉人）"
                  className="h-[24px] rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[11px]"
                />
              </div>
              <input
                value={procDraft.caseNumber}
                onChange={(e) => setProcDraft((d) => ({ ...d, caseNumber: e.target.value }))}
                placeholder="本程序案号（选填，如 (2026)沪01民终…）"
                className="h-[24px] w-full rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[11px]"
              />
              <input
                value={procDraft.court}
                onChange={(e) => setProcDraft((d) => ({ ...d, court: e.target.value }))}
                placeholder="审理法院 / 仲裁委（选填）"
                className="h-[24px] w-full rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[11px]"
              />
              {allFolderRels.length > 0 && (
                <select
                  value={procDraft.boundFolderRel}
                  onChange={(e) =>
                    setProcDraft((d) => ({ ...d, boundFolderRel: e.target.value }))
                  }
                  className="h-[24px] w-full rounded border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-1.5 text-[11px]"
                >
                  <option value="">目录归属：全案共享（默认）</option>
                  {allFolderRels.map((rel) => (
                    <option key={rel} value={rel}>
                      可选绑定目录：{rel}
                    </option>
                  ))}
                </select>
              )}
              <div className="flex justify-end gap-1 pt-0.5">
                <button
                  type="button"
                  onClick={() => setAddingProc(false)}
                  className="h-[22px] rounded bg-[var(--bg-subtle)] px-2 text-[10.5px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={submittingProc}
                  onClick={async () => {
                    if (!procDraft.stage.trim() || submittingProc) return;
                    setSubmittingProc(true);
                    if (await onAddProceeding({
                      stage: procDraft.stage.trim(),
                      role: procDraft.role.trim() || '我方为上诉人',
                      caseNumber: procDraft.caseNumber.trim(),
                      court: procDraft.court.trim(),
                      boundFolderRel: procDraft.boundFolderRel || undefined,
                    }).finally(() => setSubmittingProc(false))) setAddingProc(false);
                  }}
                  className="h-[22px] rounded bg-[var(--accent-fill)] px-2.5 text-[10.5px] font-medium text-white"
                >
                  添加程序
                </button>
              </div>
            </div>
          )}

          <div className="flex items-center justify-between">
            <button
              type="button"
              onClick={() => setInfoExpanded((v) => !v)}
              className="flex items-center gap-1 text-[11.5px] font-semibold text-[var(--text-primary)]"
            >
              {infoExpanded ? (
                <ChevronDown size={12} strokeWidth={1.6} className="text-[var(--text-tertiary)]" />
              ) : (
                <ChevronRight size={12} strokeWidth={1.6} className="text-[var(--text-tertiary)]" />
              )}
              <span>案件概况</span>
            </button>
            <div className="flex items-center gap-1.5">
              <span className="rounded-[4px] bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--accent)]">
                {activeProceeding?.stage || activeCase.stage || '一审'}
              </span>
              <button
                type="button"
                disabled={aiExtractingMeta}
                onClick={onAiRefreshCaseMeta}
                title="由 AI 根据全案材料自动提炼/更新案件概况"
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--accent)] hover:bg-[var(--accent-soft)] disabled:opacity-50"
              >
                {aiExtractingMeta ? (
                  <Loader2 size={11} className="animate-spin" />
                ) : (
                  <Sparkles size={11} strokeWidth={1.6} />
                )}
              </button>
              <button
                type="button"
                onClick={openEditMeta}
                title="手动编辑案件基本信息"
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              >
                <Pencil size={11} strokeWidth={1.5} />
              </button>
              <button
                type="button"
                onClick={onTrashCase}
                title="删除此案件"
                className="flex h-5 w-5 items-center justify-center rounded-[4px] text-[var(--text-tertiary)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)]"
              >
                <Trash2 size={11} strokeWidth={1.5} />
              </button>
            </div>
          </div>

          {infoExpanded && !editingInfo && (
            <div className="mt-2 max-h-[210px] space-y-1 overflow-y-auto text-[11.5px] leading-[1.45]">
              {aiExtractingMeta && (
                <div className="mb-1 flex items-center gap-1.5 text-[10.5px] text-[var(--accent)]">
                  <Loader2 size={10} className="animate-spin" />
                  <span>AI 正在结合案卷提炼案件概况…</span>
                </div>
              )}
              {activeCase.causeOfAction && (
                <InfoRow label="案由" value={activeCase.causeOfAction} />
              )}
              {(activeProceeding?.court ?? activeCase.court) && (
                <InfoRow label="机构" value={(activeProceeding?.court ?? activeCase.court) || ''} />
              )}
              <InfoRow
                label="案号"
                value={(activeProceeding?.caseNumber ?? activeCase.caseNumber) || '待提炼'}
                muted={!(activeProceeding?.caseNumber ?? activeCase.caseNumber)}
              />
              <InfoRow
                label="我方"
                value={
                  activeCase.ourParty
                    ? `${activeCase.ourParty}（${(activeProceeding?.role || activeCase.role).replace('我方为', '')}）`
                    : activeProceeding?.role || activeCase.role || '待补充'
                }
              />
              <InfoRow
                label="对方"
                value={activeCase.opposingParty || '待提炼'}
                muted={!activeCase.opposingParty}
              />
              {activeCase.claimAmount && (
                <InfoRow
                  label="标的"
                  value={activeCase.claimAmount}
                  tabular
                />
              )}
              {currentIssues && (
                <div className="pt-0.5 text-[11px] leading-[1.45] text-[var(--text-secondary)]">
                  <span className="mr-1.5 text-[var(--text-tertiary)]">争点</span>
                  <span>{currentIssues}</span>
                </div>
              )}
              {currentMilestone && (
                <div className="rounded-[5px] bg-[var(--accent-soft)] px-2 py-1 text-[11px] font-medium text-[var(--accent)]">
                  节点：{currentMilestone}
                </div>
              )}
            </div>
          )}

          {infoExpanded && editingInfo && (
            <div className="mt-2 max-h-[240px] space-y-1.5 overflow-y-auto text-[11.5px]">
              <div className="grid grid-cols-2 gap-1.5">
                <input
                  value={metaDraft.stage}
                  onChange={(e) =>
                    setMetaDraft((d) => ({ ...d, stage: e.target.value }))
                  }
                  placeholder="阶段（如一审）"
                  className="h-[24px] rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
                />
                <input
                  value={metaDraft.role}
                  onChange={(e) =>
                    setMetaDraft((d) => ({ ...d, role: e.target.value }))
                  }
                  placeholder="我方地位"
                  className="h-[24px] rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
                />
              </div>
              <input
                value={metaDraft.causeOfAction}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, causeOfAction: e.target.value }))
                }
                placeholder="案由（如买卖合同纠纷）"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.court}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, court: e.target.value }))
                }
                placeholder="审理法院或仲裁委"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.caseNumber}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, caseNumber: e.target.value }))
                }
                placeholder="案号（如 (2026)沪0104民初…）"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.ourParty}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, ourParty: e.target.value }))
                }
                placeholder="我方当事人名称"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.opposingParty}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, opposingParty: e.target.value }))
                }
                placeholder="对方当事人名称"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.claimAmount}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, claimAmount: e.target.value }))
                }
                placeholder="标的金额（选填）"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.coreIssues}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, coreIssues: e.target.value }))
                }
                placeholder="核心争议焦点"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              <input
                value={metaDraft.nextMilestone}
                onChange={(e) =>
                  setMetaDraft((d) => ({ ...d, nextMilestone: e.target.value }))
                }
                placeholder="关键时间节点（如开庭日期）"
                className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
              />
              {allFolderRels.length > 0 && (
                <select
                  value={metaDraft.boundFolderRel}
                  onChange={(e) =>
                    setMetaDraft((d) => ({ ...d, boundFolderRel: e.target.value }))
                  }
                  className="h-[24px] w-full rounded-[5px] border border-[var(--hairline-strong)] bg-[var(--bg-paper)] px-2 text-[11.5px]"
                >
                  <option value="">本程序目录：全案共享（默认）</option>
                  {allFolderRels.map((rel) => (
                    <option key={rel} value={rel}>
                      绑定子目录：{rel}
                    </option>
                  ))}
                </select>
              )}
              <div className="flex justify-end gap-1.5 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingInfo(false)}
                  className="h-[22px] rounded-[5px] bg-[var(--bg-subtle)] px-2 text-[11px]"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={savingInfo}
                  onClick={async () => {
                    setSavingInfo(true);
                    try {
                      if (activeCase && await onUpdateCaseMeta(metaDraft, activeCase)) setEditingInfo(false);
                    } finally {
                      setSavingInfo(false);
                    }
                  }}
                  className="h-[22px] rounded-[5px] bg-[var(--accent-fill)] px-2.5 text-[11px] font-medium text-white"
                >
                  保存
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* 1:1 Pointer Drag Ghost Pill (Portaled to body so never clipped by sidebar backdrop-blur) */}
      {dragState?.active &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              left: Math.min(dragState.x + 12, window.innerWidth - 260),
              top: Math.min(dragState.y + 10, window.innerHeight - 44),
              boxShadow: 'var(--shadow-popover)',
              zIndex: 9999,
            }}
            className="pointer-events-none flex items-center gap-1.5 rounded-[7px] border border-[var(--accent-border)] bg-[var(--bg-overlay)] px-2.5 py-1 text-[12px] font-medium text-[var(--text-primary)]"
          >
            {dragState.node.kind === 'folder' ? (
              <Folder size={13} style={{ color: 'var(--folder-ink)' }} />
            ) : (
              <FileTypeIcon name={dragState.node.name} size={13} />
            )}
            <span className="max-w-[160px] truncate">{dragState.node.name}</span>
            {dropHint?.mode === 'ai' && (
              <span className="rounded-[4px] bg-[var(--accent-fill)] px-1.5 py-0.5 text-[10px] font-medium text-white">
                加入 AI 讨论
              </span>
            )}
            {dropHint?.mode === 'into' && (
              <span className="max-w-[110px] truncate rounded-[4px] bg-[var(--accent-fill)] px-1.5 py-0.5 text-[10px] font-medium text-white">
                移入「{dropHint.name}」
              </span>
            )}
            {(dropHint?.mode === 'before' || dropHint?.mode === 'after') && (
              <span className="rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-secondary)]">
                调整顺序
              </span>
            )}
          </div>,
          document.body
        )}

      {/* macOS Native Context Menu (Portaled to document.body — NEVER clipped by sidebar!) */}
      {ctxMenu &&
        createPortal(
          <div
            style={{
              position: 'fixed',
              top: Math.max(
                8,
                Math.min(
                  ctxMenu.y,
                  window.innerHeight - (ctxMenu.showMoveList ? 460 : 300)
                )
              ),
              left: Math.max(8, Math.min(ctxMenu.x, window.innerWidth - 236)),
              boxShadow: 'var(--shadow-popover)',
              zIndex: 9999,
            }}
            className="max-h-[calc(100vh-16px)] w-[224px] overflow-y-auto rounded-[9px] border border-[var(--hairline-strong)] bg-[var(--bg-overlay)] p-1 backdrop-blur-xl"
            onClick={(e) => e.stopPropagation()}
          >
            {ctxMenu.node.kind === 'folder' ? (
              <>
                <CtxMenuItem
                  icon={<FolderPlus size={13} strokeWidth={1.5} />}
                  label="在此新建子文件夹…"
                  onClick={() => {
                    onCreateFolder(ctxMenu.node.relPath);
                    setCtxMenu(null);
                  }}
                />
                <CtxMenuItem
                  icon={<ExternalLink size={13} strokeWidth={1.5} />}
                  label="在 Finder 中显示"
                  shortcut="⌥⌘R"
                  onClick={() => {
                    onRevealFinder(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                <div className="my-1 h-[1px] bg-[var(--hairline)]" />
                <CtxMenuItem
                  icon={<Pencil size={13} strokeWidth={1.5} />}
                  label="重命名文件夹…"
                  onClick={() => {
                    onRenameItem(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
              </>
            ) : (
              <>
                <CtxMenuItem
                  icon={<ExternalLink size={13} strokeWidth={1.5} />}
                  label="用系统默认应用打开"
                  onClick={() => {
                    onOpenSystem(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                <CtxMenuItem
                  icon={<SplitSquareHorizontal size={13} strokeWidth={1.5} />}
                  label="在右侧对照区打开"
                  shortcut="⌘单击"
                  onClick={() => {
                    onSplitFile(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                <CtxMenuItem
                  icon={<PictureInPicture2 size={13} strokeWidth={1.5} />}
                  label="在独立窗口中打开（可置顶）"
                  onClick={() => {
                    onPopoutFile(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                <CtxMenuItem
                  icon={<Copy size={13} strokeWidth={1.5} />}
                  label="带出处复制文件名"
                  shortcut="⇧⌘C"
                  onClick={() => {
                    onCopyCitation(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                {onRefineWithMineru &&
                  ctxMenu.node.ext.toLowerCase() === 'pdf' && (
                    <CtxMenuItem
                      icon={<Sparkles size={13} strokeWidth={1.5} />}
                      label="复杂表格精修 (本机 MinerU)"
                      onClick={() => {
                        onRefineWithMineru(ctxMenu.node);
                        setCtxMenu(null);
                      }}
                    />
                  )}
                <CtxMenuItem
                  icon={<ExternalLink size={13} strokeWidth={1.5} />}
                  label="在 Finder 中显示"
                  shortcut="⌥⌘R"
                  onClick={() => {
                    onRevealFinder(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
                <div className="my-1 h-[1px] bg-[var(--hairline)]" />
                <CtxMenuItem
                  icon={<Pencil size={13} strokeWidth={1.5} />}
                  label="重命名…"
                  onClick={() => {
                    onRenameItem(ctxMenu.node);
                    setCtxMenu(null);
                  }}
                />
              </>
            )}
            <CtxMenuItem
              icon={<FolderInput size={13} strokeWidth={1.5} />}
              label={
                ctxMenu.showMoveList
                  ? '收起目标文件夹列表'
                  : '移动到指定文件夹…'
              }
              onClick={() => {
                setCtxMenu((prev) =>
                  prev ? { ...prev, showMoveList: !prev.showMoveList } : null
                );
              }}
            />
            {ctxMenu.showMoveList && (
              <div className="my-1 max-h-[150px] space-y-0.5 overflow-y-auto rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-canvas)] p-1">
                {activeCase && (
                  <button
                    type="button"
                    onClick={() => {
                      onMoveFile(ctxMenu.node, activeCase.path, '案件根目录');
                      setCtxMenu(null);
                    }}
                    className="flex w-full items-center gap-1.5 rounded-[4px] px-2 py-1 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--accent-fill)] hover:text-white"
                  >
                    <Folder size={11} />
                    <span className="truncate">案件根目录</span>
                  </button>
                )}
                {collectFolders(nodes).filter(f => f.path !== ctxMenu.node.path && !f.path.startsWith(ctxMenu.node.path + '/')).map((f) => (
                  <button
                    key={f.path}
                    type="button"
                    onClick={() => {
                      onMoveFile(ctxMenu.node, f.path, f.name);
                      setCtxMenu(null);
                    }}
                    className="flex w-full items-center gap-1.5 rounded-[4px] px-2 py-1 text-left text-[11.5px] text-[var(--text-primary)] hover:bg-[var(--accent-fill)] hover:text-white"
                  >
                    <Folder size={11} />
                    <span className="truncate">{f.relPath}</span>
                  </button>
                ))}
              </div>
            )}
            <div className="my-1 h-[1px] bg-[var(--hairline)]" />
            <CtxMenuItem
              danger
              icon={<Trash2 size={13} strokeWidth={1.5} />}
              label="移入废纸篓…"
              shortcut="⌘⌫"
              onClick={() => {
                onTrashItem(ctxMenu.node);
                setCtxMenu(null);
              }}
            />
          </div>,
          document.body
        )}
    </div>
  );
};

const InfoRow: React.FC<{
  label: string;
  value: string;
  muted?: boolean;
  tabular?: boolean;
}> = ({ label, value, muted, tabular }) => (
  <div className="grid grid-cols-[32px_1fr] items-baseline gap-1.5">
    <span className="text-[var(--text-tertiary)]">{label}</span>
    <span
      title={value}
      className={`truncate ${tabular ? 'tabular' : ''} ${
        muted ? 'text-[var(--text-tertiary)]' : 'text-[var(--text-primary)]'
      }`}
    >
      {value}
    </span>
  </div>
);

function countFiles(node: TreeNode): number {
  if (node.kind === 'file') return 1;
  return node.children.reduce((sum, c) => sum + countFiles(c), 0);
}

function collectFolders(list: TreeNode[]): TreeNode[] {
  const out: TreeNode[] = [];
  const walk = (nodes: TreeNode[]) => {
    for (const n of nodes) {
      if (n.kind === 'folder') {
        out.push(n);
        walk(n.children);
      }
    }
  };
  walk(list);
  return out;
}

const CtxMenuItem: React.FC<{
  icon: React.ReactNode;
  label: string;
  shortcut?: string;
  danger?: boolean;
  onClick: () => void;
}> = ({ icon, label, shortcut, danger, onClick }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex h-[26px] w-full items-center justify-between rounded-[5px] px-2 text-[12.5px] ${
      danger
        ? 'text-[var(--danger)] hover:bg-[var(--danger)] hover:text-white'
        : 'text-[var(--text-primary)] hover:bg-[var(--accent-fill)] hover:text-white'
    }`}
  >
    <span className="flex items-center gap-2 truncate">
      {icon}
      <span className="truncate">{label}</span>
    </span>
    {shortcut && <span className="text-[11px] opacity-65">{shortcut}</span>}
  </button>
);

const MacFolderIcon: React.FC = () => {
  const palette = FOLDER_VECTOR_PALETTE.writable;
  const backColor = palette.back;
  const frontTop = palette.frontTop;
  const frontBottom = palette.frontBottom;
  const gradId = 'cf-folder-std';
  return (
    <svg
      width="48"
      height="40"
      viewBox="0 0 48 40"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="drop-shadow-[var(--shadow-file)]"
    >
      <defs>
        <linearGradient id={gradId} x1="24" y1="10" x2="24" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor={frontTop} />
          <stop offset="100%" stopColor={frontBottom} />
        </linearGradient>
      </defs>
      {/* Back tab */}
      <path
        d="M3 8.5C3 6.567 4.567 5 6.5 5H17.2C18.3 5 19.33 5.52 19.99 6.4L21.9 8.9H41.5C43.433 8.9 45 10.467 45 12.4V33.5C45 35.433 43.433 37 41.5 37H6.5C4.567 37 3 35.433 3 33.5V8.5Z"
        fill={backColor}
      />
      {/* Front folder body */}
      <rect x="3" y="11" width="42" height="26" rx="4" fill={`url(#${gradId})`} />
      {/* Subtle macOS top highlight rim */}
      <line x1="6" y1="12.2" x2="42" y2="12.2" stroke="white" strokeOpacity="0.38" strokeWidth="1" />
    </svg>
  );
};
