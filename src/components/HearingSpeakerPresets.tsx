import {hearingProfiles, type HearingProfile, type SpeakerPreset} from '../lib/hearingPresets';

export function HearingSpeakerPresets({auto, selection, onSwitch, options, selected, onSelect, caption}: {
  auto: HearingProfile;
  selection: HearingProfile | '';
  onSwitch: (value: HearingProfile | '') => void;
  options: SpeakerPreset[];
  selected: string;
  onSelect: (option: SpeakerPreset) => void;
  caption?: string;
}) {
  return <div className="@container mb-2 min-w-0 space-y-1.5">
    <div className="flex flex-wrap items-center gap-1.5">
      <span className="text-[11px] text-[var(--text-tertiary)]">{caption || '快捷身份'}</span>
      <select aria-label="身份建议类型" title="仅调整本场的身份建议，不修改案件或已有笔录"
        value={selection} onChange={e => onSwitch(e.target.value as HearingProfile | '')}
        className="h-6 max-w-full rounded-[6px] border border-[var(--hairline)] bg-[var(--bg-paper)] px-1 text-[11.5px] text-[var(--text-secondary)]">
        <option value="">自动 · {hearingProfiles[auto]}</option>
        {Object.entries(hearingProfiles).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {[options.slice(0,4),options.slice(4)].map((group,index) =>
      <div className={index === 0 ? 'grid grid-cols-2 gap-1 @min-[330px]:grid-cols-4' : 'flex flex-wrap gap-1'} key={index}>
        {group.map(p => <button type="button" key={p.label}
          aria-pressed={selected === p.label} onClick={() => onSelect(p)}
          title={p.label}
          className={`max-w-full truncate rounded-[5px] px-2 py-1 text-[11.5px] font-medium transition-colors focus-visible:outline-[var(--accent)] ${selected === p.label
            ? 'bg-[var(--accent-fill)] text-white'
            : index === 0 ? 'bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent-border)]'
            : 'bg-[var(--bg-paper)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]'}`}>
          {p.label}
        </button>)}
      </div>)}
  </div>;
}
