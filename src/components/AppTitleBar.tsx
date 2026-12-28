import React from 'react';
import {
  ChevronDown,
  Inbox,
  PanelLeft,
  PanelRight,
  Plus,
  Search,
  Settings,
  Wrench,
} from 'lucide-react';
import type { AppMode, CaseProceeding, CaseSummary, ThemeMode } from '../types';
import { isTauri } from '../lib/backend';

export interface AppTitleBarProps {
  theme: ThemeMode;
  leftOpen: boolean;
  rightOpen: boolean;
  mode: AppMode;
  showSettings: boolean;
  activeCase: CaseSummary | null;
  proceedings: CaseProceeding[];
  activeProceeding: CaseProceeding | null;
  hearingRecording: boolean;
  inboxCount: number;
  onToggleLeft: () => void;
  onToggleRight: () => void;
  onOpenCmdPalette: () => void;
  onSelectProceeding: (proceedingId: string) => void;
  onSwitchMode: (mode: AppMode) => void;
  onOpenCaseSearch: () => void;
  onOpenToolkit: () => void;
  onOpenInbox: () => void;
  onOpenNewCase: () => void;
  onToggleSettings: () => void;
}

export const AppTitleBar: React.FC<AppTitleBarProps> = ({
  theme,
  leftOpen,
  rightOpen,
  mode,
  showSettings,
  activeCase,
  proceedings,
  activeProceeding,
  hearingRecording,
  inboxCount,
  onToggleLeft,
  onToggleRight,
  onOpenCmdPalette,
  onSelectProceeding,
  onSwitchMode,
  onOpenCaseSearch,
  onOpenToolkit,
  onOpenInbox,
  onOpenNewCase,
  onToggleSettings,
}) => {
  return (
    <header
      data-tauri-drag-region
      onMouseDown={(e) => {
        if (!isTauri() || e.button !== 0) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest('button, input, select, textarea, a, [role="button"]')) return;
        if (e.detail === 2) {
          import('@tauri-apps/api/window')
            .then(({ getCurrentWindow }) => getCurrentWindow().toggleMaximize())
            .catch(() => {});
        } else {
          import('@tauri-apps/api/window')
            .then(({ getCurrentWindow }) => getCurrentWindow().startDragging())
            .catch(() => {});
        }
      }}
      className="grid h-[46px] shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-2 items-center border-b border-[var(--hairline)] bg-[var(--bg-toolbar)] px-3 backdrop-blur-xl select-none"
    >
      {/* Left: Traffic-light safe zone + Sidebar toggle + Case switcher */}
      <div
        data-tauri-drag-region
        className="flex h-full min-w-0 items-center gap-1.5"
        style={{ paddingLeft: isTauri() ? '72px' : '4px' }}
      >
        <div
          data-tauri-drag-region
          title="Folion（案界） · 1.0.0-beta.3"
          className="mr-0.5 flex shrink-0 items-center gap-1.5 select-none"
        >
          <img
            src={theme === 'dark' ? '/folion-egret-white.png' : '/folion-egret.png'}
            alt="Folion"
            className="h-[18px] w-[18px] object-contain"
          />
          <span className="hidden text-[13px] font-semibold tracking-[0.01em] text-[var(--text-primary)] xl:inline">
            Folion · 案界
          </span>
        </div>
        <button
          type="button"
          onClick={onToggleLeft}
          title="收起/展开案卷树 (⌘1)"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${
            leftOpen
              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          <PanelLeft size={15} strokeWidth={1.5} />
        </button>

        <button
          type="button"
          onClick={onOpenCmdPalette}
          title="切换案件或快速查找文件 (⌘K)"
          className="flex h-7 min-w-0 max-w-[300px] items-center gap-1.5 rounded-[7px] px-2 text-[13px] font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
        >
          <span className="truncate">
            {activeCase ? activeCase.name : '请选择或新建案件'}
          </span>
          {!isTauri() && (
            <span className="hidden shrink-0 rounded-[4px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-tertiary)] xl:inline">
              示例数据
            </span>
          )}
          <ChevronDown
            size={13}
            strokeWidth={1.6}
            className="shrink-0 text-[var(--text-tertiary)]"
          />
        </button>

        {activeCase && activeProceeding && proceedings.length > 1 && (
          <div className="flex max-w-[36%] shrink-0 items-center gap-0.5 overflow-x-auto rounded-[7px] bg-[var(--bg-subtle)] p-[2px]">
            {proceedings.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => onSelectProceeding(p.id)}
                className={`shrink-0 whitespace-nowrap rounded-[5px] px-2 py-0.5 text-[11px] font-medium transition-colors ${
                  p.id === activeProceeding.id
                    ? 'bg-[var(--bg-paper)] text-[var(--accent)] shadow-xs'
                    : 'text-[var(--text-tertiary)] hover:text-[var(--text-primary)]'
                }`}
              >
                {p.stage}
              </button>
            ))}
          </div>
        )}

        {hearingRecording && (showSettings || mode !== 'hearing') && (
          <button
            type="button"
            onClick={() => onSwitchMode('hearing')}
            title="庭审后台实时录音转写持续进行中，点击立即返回庭审界面"
            className="flex h-6 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-[var(--danger-soft)] px-2.5 text-[11px] font-medium text-[var(--danger)] hover:opacity-90"
          >
            <span className="h-[6px] w-[6px] animate-pulse rounded-full bg-[var(--danger)]" />
            <span>转写中<span className="hidden 2xl:inline"> · 返回庭审</span></span>
          </button>
        )}
      </div>

      {/* Center: macOS Segmented Mode Switcher (2 modes) */}
      <div className="relative inline-grid h-[28px] w-[192px] grid-cols-2 rounded-[8px] bg-[var(--bg-subtle)] p-[2px]">
        <div
          style={{
            transition: 'transform 220ms var(--ease-out)',
            transform:
              mode === 'hearing'
                ? 'translateX(100%)'
                : 'translateX(0)',
          }}
          className="pointer-events-none absolute left-[2px] top-[2px] h-[24px] w-[calc(50%-2px)] rounded-[6px] bg-[var(--bg-paper)] shadow-xs"
        />
        <button
          type="button"
          onClick={() => onSwitchMode('reading')}
          className={`relative z-10 text-[12px] font-medium ${
            !showSettings && mode === 'reading'
              ? 'text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          案件处理
        </button>
        <button
          type="button"
          onClick={() => onSwitchMode('hearing')}
          className={`relative z-10 text-[12px] font-medium ${
            !showSettings && mode === 'hearing'
              ? 'text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)]'
          }`}
        >
          庭审辅助
        </button>
      </div>

      {/* Right: Global Case Search + Toolkit + Inbox + New Case + Settings + Right Pane Toggle */}
      <div
        data-tauri-drag-region
        className="flex h-full items-center justify-end gap-1.5"
      >
        <button
          type="button"
          onClick={onOpenCaseSearch}
          title="全卷跨文件检索 (⌘⇧F)"
          className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Search size={13.5} strokeWidth={1.6} />
          <span className="sr-only xl:not-sr-only">全卷检索</span>
        </button>

        <button
          type="button"
          onClick={onOpenToolkit}
          title="案卷实务工具箱：证据汇编连续编页 / 不可逆涂黑脱敏 / SHA-256 查重"
          className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Wrench size={13.5} strokeWidth={1.6} />
          <span className="sr-only xl:not-sr-only">工具箱</span>
        </button>

        <button
          type="button"
          onClick={onOpenInbox}
          title="智能收件箱 (⌘I)"
          className="flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[7px] px-2.5 text-[12.5px] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        >
          <Inbox size={14} strokeWidth={1.5} />
          <span className="sr-only xl:not-sr-only">收件箱</span>
          {inboxCount > 0 && (
            <span className="tabular flex h-4 min-w-4 items-center justify-center rounded-full bg-[var(--accent-fill)] px-1 text-[10.5px] font-semibold text-white">
              {inboxCount}
            </span>
          )}
        </button>

        <button
          type="button"
          onClick={onOpenNewCase}
          className="flex h-7 shrink-0 items-center gap-1 whitespace-nowrap rounded-[7px] bg-[var(--accent-fill)] px-2.5 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
        >
          <Plus size={13} strokeWidth={1.8} />
          <span>新建案件</span>
        </button>

        <button
          type="button"
          onClick={onToggleSettings}
          title="设置 (⌘,)"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${
            showSettings
              ? 'bg-[var(--accent-soft)] text-[var(--accent)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'
          }`}
        >
          <Settings size={15} strokeWidth={1.5} />
        </button>

        <button
          type="button"
          onClick={onToggleRight}
          title="收起/展开右侧 AI 助手 (⌘3)"
          className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] ${
            rightOpen
              ? 'bg-[var(--bg-active)] text-[var(--text-primary)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
          }`}
        >
          <PanelRight size={15} strokeWidth={1.5} />
        </button>
      </div>
    </header>
  );
};
