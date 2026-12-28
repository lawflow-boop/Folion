import { useLayoutEffect, useRef, useState } from 'react';
import type React from 'react';
import type { CaseSummary, OpenTab, TreeNode } from '../types';
import { backend } from '../lib/backend';

export interface UseDualEditorGroupsArgs {
  activeCase: CaseSummary | null;
  allFiles: TreeNode[];
  showToast: (msg: string) => void;
}

export function useDualEditorGroups({
  activeCase,
  allFiles,
  showToast,
}: UseDualEditorGroupsArgs) {
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightOpen, setRightOpen] = useState(true);
  const [leftWidth, setLeftWidth] = useState(256);
  const [rightWidth, setRightWidth] = useState(336);

  const [tabs, setTabs] = useState<OpenTab[]>([]);
  const [activeTabPath, setActiveTabPath] = useState<string | null>(null);
  const [rightTabs, setRightTabs] = useState<OpenTab[]>([]);
  const [activeRightTabPath, setActiveRightTabPath] = useState<string | null>(null);
  const [focusedGroup, setFocusedGroup] = useState<'left' | 'right'>('left');
  const [focusCompareMode, setFocusCompareMode] = useState(false);
  const preFocusPanelsRef = useRef<{ left: boolean; right: boolean }>({
    left: true,
    right: true,
  });

  // All exit paths (last tab, split toggle, case change, removed file)
  // must restore the exact panel choices saved when comparison began.
  useLayoutEffect(() => {
    if (rightTabs.length) {
      if (!tabs.length) setFocusedGroup('right');
      return;
    }
    setFocusedGroup('left');
    if (!focusCompareMode) return;
    setLeftOpen(preFocusPanelsRef.current.left);
    setRightOpen(preFocusPanelsRef.current.right);
    setFocusCompareMode(false);
  }, [rightTabs.length, tabs.length, focusCompareMode]);

  const focusedTab = focusedGroup === 'right' && activeRightTabPath
    ? rightTabs.find(t => t.path === activeRightTabPath)
    : tabs.find(t => t.path === activeTabPath);

  const openTabInRightGroup = (tab: OpenTab) => {
    setRightTabs((prev) => {
      if (prev.some((t) => t.path === tab.path)) return prev;
      return [...prev, { ...tab, pinned: true }];
    });
    setActiveRightTabPath(tab.path);
    setFocusedGroup('right');
  };

  const handleOpenFileInRight = (node: TreeNode) => {
    openTabInRightGroup({
      path: node.path,
      name: node.name,
      relPath: node.relPath,
      readonly: node.readonly,
      pinned: true,
    });
    showToast(`已在右侧对照区打开：${node.name}`);
  };

  const handleOpenFile = (node: TreeNode, pinned: boolean) => {
    if (rightTabs.length > 0 && focusedGroup === 'right') {
      openTabInRightGroup({
        path: node.path,
        name: node.name,
        relPath: node.relPath,
        readonly: node.readonly,
        pinned: true,
      });
      return;
    }
    setTabs((prev) => {
      const exists = prev.find((t) => t.path === node.path);
      if (exists) {
        return pinned
          ? prev.map((t) => (t.path === node.path ? { ...t, pinned: true } : t))
          : prev;
      }
      if (!pinned) {
        const previewIdx = prev.findIndex((t) => !t.pinned);
        const nextTab: OpenTab = {
          path: node.path,
          name: node.name,
          relPath: node.relPath,
          readonly: node.readonly,
          pinned: false,
        };
        if (previewIdx >= 0) {
          const copy = [...prev];
          copy[previewIdx] = nextTab;
          return copy;
        }
        return [...prev, nextTab];
      }
      return [
        ...prev,
        {
          path: node.path,
          name: node.name,
          relPath: node.relPath,
          readonly: node.readonly,
          pinned: true,
        },
      ];
    });
    setActiveTabPath(node.path);
    setFocusedGroup('left');
  };

  const handleCloseTab = (path: string) => {
    const next = tabs.filter(t => t.path !== path);
    setTabs(prev => prev.filter(t => t.path !== path));
    setActiveTabPath(current => current === path ? next.at(-1)?.path ?? null : current);
  };

  const handleCloseRightTab = (path: string) => {
    const next = rightTabs.filter(t => t.path !== path);
    setRightTabs(prev => prev.filter(t => t.path !== path));
    setActiveRightTabPath(current => current === path ? next.at(-1)?.path ?? null : current);
    if (!next.length) setFocusedGroup('left');
  };

  const handleToggleSplit = () => {
    if (rightTabs.length > 0) {
      setRightTabs([]);
      setActiveRightTabPath(null);
      setFocusedGroup('left');
      return;
    }
    const candidate =
      tabs.find((t) => t.path !== activeTabPath) ||
      allFiles.find((f) => f.path !== activeTabPath) ||
      tabs[0] ||
      allFiles[0];
    if (candidate) {
      openTabInRightGroup({
        path: candidate.path,
        name: candidate.name,
        relPath: candidate.relPath,
        readonly: candidate.readonly,
        pinned: true,
      });
      showToast('已开启双独立标签组对照（左侧工作稿 · 右侧证据对照）');
    }
  };

  const handleToggleFocusCompare = () => {
    if (focusCompareMode) {
      setLeftOpen(preFocusPanelsRef.current.left);
      setRightOpen(preFocusPanelsRef.current.right);
      setFocusCompareMode(false);
      showToast('已退出专注对照，恢复侧栏');
    } else {
      if (!rightTabs.length && !tabs.length && !allFiles.length) {
        showToast('请先打开需要对照的文件');
        return;
      }
      preFocusPanelsRef.current = { left: leftOpen, right: rightOpen };
      setLeftOpen(false);
      setRightOpen(false);
      if (rightTabs.length === 0) {
        handleToggleSplit();
      }
      setFocusCompareMode(true);
      showToast('已进入专注对照模式（按 ⌘⇧\\ 恢复侧栏）');
    }
  };

  const handlePopoutTab = async (tab: OpenTab) => {
    try {
      await backend.openDocumentPopoutWindow({
        caseId: activeCase?.id || 'default',
        filePath: tab.path,
        fileName: tab.name,
        relPath: tab.relPath,
        readonly: tab.readonly,
      });
      showToast(`已在独立窗口打开「${tab.name}」（可点右上角图钉置顶）`);
    } catch (e) {
      showToast(String(e));
    }
  };

  const startDragSplitter = (e: React.PointerEvent, side: 'left' | 'right') => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = side === 'left' ? leftWidth : rightWidth;
    const onMove = (ev: PointerEvent) => {
      const dx = ev.clientX - startX;
      if (side === 'left') {
        setLeftWidth(Math.max(200, Math.min(380, startW + dx)));
      } else {
        setRightWidth(Math.max(260, Math.min(480, startW - dx)));
      }
    };
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return {
    leftOpen,
    setLeftOpen,
    rightOpen,
    setRightOpen,
    leftWidth,
    rightWidth,
    tabs,
    setTabs,
    activeTabPath,
    setActiveTabPath,
    rightTabs,
    setRightTabs,
    activeRightTabPath,
    setActiveRightTabPath,
    focusedTab,
    focusedGroup,
    setFocusedGroup,
    focusCompareMode,
    openTabInRightGroup,
    handleOpenFileInRight,
    handleOpenFile,
    handleCloseTab,
    handleCloseRightTab,
    handleToggleSplit,
    handleToggleFocusCompare,
    handlePopoutTab,
    startDragSplitter,
  };
}
