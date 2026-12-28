import type {DeliverableGraphData, DeliverableTimelineItem, TreeNode} from '../types';
import {checkedTimelineEvent, timelineSummaryLine} from './timelineDate';
import {citationTarget, sourcePage} from './deliverySources';

// Match the outer payload, not brackets inside quoted labels or trailing prose.
function endOfJson(text: string, start: number) {
  let depth = 0, quoted = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (quoted && c === '\\') { i++; continue; }
    if (c === '"') quoted = !quoted;
    if (quoted) continue;
    if (c === '[' || c === '{') depth++;
    if ((c === ']' || c === '}') && --depth === 0) return i + 1;
  }
  return -1;
}

// Plain prose is supported. Once a structured payload starts, never recover
// a plausible subset of a damaged list or publish an incomplete graph.
function structured(raw: string, graph: boolean) {
  const marker = /```json\s*/i.exec(raw);
  const start = marker ? marker.index + marker[0].length
    : raw.search(graph ? /\{\s*"(?:nodes|edges)"\s*:/ : /\[\s*\{/);
  if (start < 0) return null;
  const end = marker ? raw.indexOf('```',start) : endOfJson(raw, start);
  const error = '结构化数据不完整，请重新生成';
  if (end <= start) throw new Error(error);
  const after = raw.slice(end + (marker ? 3 : 0));
  if (/```json/i.test(after)) throw new Error(error);
  const prose = (raw.slice(0,marker?.index ?? start) + after).trim();
  try {
    return {data:JSON.parse(raw.slice(start,end)) as unknown,prose};
  } catch {
    throw new Error(error);
  }
}

function record(value: unknown): Record<string,unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('时间轴或关系图条目无效，请重新生成');
  }
  return value as Record<string,unknown>;
}

function field(value: unknown, numeric=false) {
  if (value == null) return '';
  if (typeof value === 'string' || (numeric && typeof value === 'number' && Number.isFinite(value))) {
    return String(value).trim();
  }
  throw new Error('时间轴或关系图字段格式无效，请重新生成');
}

function source(item: Record<string,unknown>, files: TreeNode[]) {
  const name = field(item.sourceFile || item.source);
  const hit = name ? citationTarget(name, files) : null;
  const page = sourcePage(item.page);
  if (page && hit?.page && page !== hit.page) throw new Error('出处页码不一致，请核对后重新生成');
  return {sourceFile:hit?.file.name ?? (name || undefined),relPath:hit?.file.relPath,page:page ?? hit?.page};
}

export function parseTimelineResponse(rawText: string, files: TreeNode[]) {
  const block = structured(rawText,false);
  if (!block) return {events:[] as DeliverableTimelineItem[],cleanText:rawText};
  if (!Array.isArray(block.data)) throw new Error('时间轴缺少有效的事件列表');
  const events = block.data.map(value => {
    const item = record(value);
    const date = field(item.date);
    const title = field(item.title);
    if (!date && !title) throw new Error('时间轴事件缺少日期和标题');
    return checkedTimelineEvent({
      date, title:title || '关键节点', detail:field(item.detail ?? item.description),
      party:field(item.party) || undefined, ...source(item,files),
    });
  });
  if (!events.length && !block.prose) throw new Error('未返回时间轴内容');
  return {events,cleanText:block.prose || events.map(timelineSummaryLine).join('\n')};
}

export function parseGraphResponse(rawText: string, files: TreeNode[]): {
  graphData?: DeliverableGraphData; cleanText: string;
} {
  const block = structured(rawText,true);
  if (!block) return {cleanText:rawText};
  const data = record(block.data);
  if (!Array.isArray(data.nodes) || !data.nodes.length || !Array.isArray(data.edges)) {
    throw new Error('关系图缺少主体或关系列表');
  }
  const ids = new Set<string>();
  const nodes: DeliverableGraphData['nodes'] = data.nodes.map(value => {
    const node = record(value);
    const id = field(node.id,true), label = field(node.label);
    if (!id || !label || ids.has(id)) throw new Error('关系图主体编号重复或缺少主体信息');
    ids.add(id);
    const category = node.category;
    return {id,label,role:field(node.role),
      category:category === 'our' || category === 'opposing' || category === 'subject' ? category : 'third'};
  });
  const edges: DeliverableGraphData['edges'] = data.edges.map(value => {
    const edge = record(value);
    const from = field(edge.from,true), to = field(edge.to,true), label = field(edge.label);
    if (!ids.has(from) || !ids.has(to) || !label) throw new Error('关系图的关联主体不存在或缺少关系说明');
    const category = edge.category;
    return {from,to,label,amount:field(edge.amount,true) || undefined,...source(edge,files),
      category:category === 'contract' || category === 'payment' || category === 'entity' ||
        category === 'guarantee' ? category : 'other'};
  });
  return {graphData:{nodes,edges},cleanText:block.prose || rawText};
}
