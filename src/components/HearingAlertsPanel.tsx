import { X } from 'lucide-react';
import type { AlertSource, HearingAlert, useHearingAlerts } from '../hooks/useHearingAlerts';

type Alerts = ReturnType<typeof useHearingAlerts>;

interface PanelProps {
  alerts: Alerts;
  onLocate: (id:string) => void;
  onPreview: (cite: AlertSource) => void;
}

function AlertText({item, onPreview, onLocate}: {item:HearingAlert} & Omit<PanelProps,'alerts'>) {
  return (
    <div className="space-y-1.5 pb-2 text-[12.5px] leading-relaxed text-[var(--text-primary)] [overflow-wrap:anywhere]">
      <p>{item.advice}</p>
      {item.question && <p><strong>可追问　</strong>{item.question}</p>}
      {item.statement && <p><strong>建议发言　</strong>{item.statement}</p>}
      {item.previous && <button type="button" onClick={()=>onLocate(item.previous!.id)}
        className="block w-full rounded-[5px] px-1 py-1 text-left text-[11.5px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]">
        <span className="block font-medium tabular-nums text-[var(--accent)] underline underline-offset-2">定位前文 · {item.previous.time}</span>
        {item.previous.text}
      </button>}
      {item.quote && (
        <blockquote className="border-l-2 border-[var(--hairline-strong)] pl-2 text-[11.5px] text-[var(--text-secondary)]">
          {item.typed?'本次提问':'原发言'}　{item.quote}
        </blockquote>
      )}
      {item.cites.map((cite, index) => {
        const where = cite.page && cite.page > 0 ? '第 ' + cite.page + ' 页' : '第 ' + (cite.paraIndex + 1) + ' 段';
        return (
          <button key={index} type="button" title={cite.relPath + ' · ' + where}
            onClick={() => onPreview(cite)}
            className="block w-full rounded-[5px] py-0.5 text-left text-[11.5px] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]">
            <span className="block font-medium tabular-nums text-[var(--accent)] underline decoration-[var(--hairline-strong)] underline-offset-2">
              {item.comparedSource===index && '表述差异 · '}{cite.fileName} · {where}
            </span>
            {cite.snippet && <span className="block text-[var(--text-secondary)]">{cite.snippet}</span>}
          </button>
        );
      })}
      <span className="block text-[11.5px] text-[var(--text-tertiary)]">{item.engine}</span>
    </div>
  );
}

export function HearingAlertsPanel({alerts, onPreview, onLocate}: PanelProps) {
  if (!alerts.active || !alerts.items.length) return null;
  return (
    <section aria-label={alerts.enabled ? "本场主动提醒" : "本场手动拟答"} className="divide-y divide-[var(--hairline)] border-b border-[var(--hairline)]">
      {alerts.items.map((item, index) => (
        <article key={item.id} className="py-1 first:pt-0">
          <div className="flex items-center gap-2 text-[11.5px]">
            <span className="rounded bg-[var(--warning-soft)] px-1 text-[var(--warning)]">{item.manual?'未核验 · 本机拟答':'未核验 · 主动提醒'}</span>
            <time className="ml-auto tabular-nums text-[var(--text-tertiary)]">{item.time}</time>
            <button type="button" aria-label={'忽略提醒 · ' + item.title} onClick={() => alerts.dismiss(item.id)}
              className="flex h-6 w-6 shrink-0 items-center justify-center rounded-[6px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] active:bg-[var(--bg-active)]">
              <X size={13} strokeWidth={1.5} />
            </button>
          </div>
          <details open={index === 0}>
            <summary className="cursor-pointer py-1 text-[13px] font-semibold text-[var(--text-primary)] [overflow-wrap:anywhere]">
              {item.title}
            </summary>
            <AlertText item={item} onPreview={onPreview} onLocate={onLocate} />
          </details>
        </article>
      ))}
    </section>
  );
}
