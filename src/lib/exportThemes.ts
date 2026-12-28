// Centralized palettes for standalone exported SVG assets, vector icons, and speaker markers.
// Per DESIGN.md v1.1, UI chrome uses CSS custom properties in tokens.css; static palettes live here.

export const FILE_TYPE_ACCENTS = {
  default: '#64748b',
  pdf: '#C24136',
  word: '#2563A8',
  excel: '#1E7E4C',
  image: '#7E57C2',
  av: '#C27803',
  markdown: '#1F5C58',
  text: '#5A5A5F',
  ppt: '#8C6239',
  paperFill: '#FFFFFF',
} as const;

export const FOLDER_VECTOR_PALETTE = {
  readonly: { back: '#7c8a96', frontTop: '#9aa7b3', frontBottom: '#808e9b' },
  writable: { back: '#4a90d9', frontTop: '#6cb4f5', frontBottom: '#4b95e0' },
} as const;

export const SPEAKER_PALETTE = [
  '#1e5a4a',
  '#64748b',
  '#b45309',
  '#6d4aff',
  '#0e7490',
  '#be4b62',
] as const;

export const HEARING_ROLE_COLORS = {
  judge: '#64748b',
  opposing: '#d97706',
  other: '#9ca3af',
} as const;

export const LEGAL_GRAPH_SVG_THEME = {
  edge: {
    contract: '#1e3a5f',
    payment: '#0f766e',
    guarantee: '#b45309',
    entity: '#6b21a8',
    other: '#475569',
  },
  node: {
    our: { fill: '#111827', stroke: '#111827', text: '#ffffff', sub: '#d1d5db' },
    opposing: { fill: '#fef2f2', stroke: '#b91c1c', text: '#7f1d1d', sub: '#b91c1c' },
    subject: { fill: '#eff6ff', stroke: '#1d4ed8', text: '#1e3a8a', sub: '#3b82f6' },
    third: { fill: '#ffffff', stroke: '#94a3b8', text: '#0f172a', sub: '#64748b' },
  },
  labelBg: '#ffffff',
  labelStroke: '#cbd5e1',
} as const;

export const COURT_TIMELINE_SVG_THEME = {
  canvasBg: '#f8fafc',
  cardBg: '#ffffff',
  cardBorder: '#e2e8f0',
  axisLine: '#cbd5e1',
  titleText: '#0f172a',
  dateText: '#1e293b',
  detailText: '#475569',
  metaText: '#64748b',
  dotStroke: '#ffffff',
  category: {
    fact: '#1d4ed8',
    risk: '#dc2626',
    procedure: '#0f766e',
    money: '#b45309',
  },
} as const;
