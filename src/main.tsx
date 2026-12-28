import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/tokens.css';
import App from './App';
import { PopoutViewer } from './components/PopoutViewer';

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="flex h-screen w-screen flex-col bg-[var(--bg-viewport)] text-[var(--text-primary)]">
          {/* Preserve macOS window drag region even during error recovery */}
          <div
            data-tauri-drag-region
            className="flex h-[38px] shrink-0 items-center justify-center gap-2 border-b border-[var(--hairline)] bg-[var(--shell-frame)] text-[12px] font-medium text-[var(--text-secondary)]"
          >
            <img src="/folion-egret.png" alt="Folion" className="h-4 w-4 dark:invert" />
            <span>Folion（案界） · 界面保护恢复</span>
          </div>
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
            <div className="text-[15px] font-semibold text-[var(--danger)]">
              当前面板发生渲染异常（您的案卷与数据安全无损）
            </div>
            <pre className="max-w-[580px] overflow-auto rounded-[8px] border border-[var(--hairline)] bg-[var(--bg-paper)] p-3 text-left text-[11.5px] text-[var(--text-secondary)]">
              {this.state.error.message}
            </pre>
            <button
              type="button"
              onClick={() => {
                this.setState({ error: null });
                window.location.reload();
              }}
              className="rounded-[8px] bg-[var(--accent-fill)] px-4 py-2 text-[12.5px] font-medium text-white hover:bg-[var(--accent-hover)]"
            >
              重新加载工作台
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

const isPopout =
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('popout') === '1';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <AppErrorBoundary>{isPopout ? <PopoutViewer /> : <App />}</AppErrorBoundary>
  </React.StrictMode>
);
