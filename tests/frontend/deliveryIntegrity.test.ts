import {expect,it} from 'vitest';
import {parseTimelineResponse,parseGraphResponse} from '../../src/lib/structuredDeliverables';
import {resolveCitationToFile} from '../../src/lib/deliverySources';
import {computeSafeRenderScale} from '../../src/lib/svgExport';
import type {TreeNode} from '../../src/types';

const file=(relPath:string,readonly=false):TreeNode=>({
  id:relPath,kind:'file',name:relPath.split('/').at(-1)!,relPath,readonly,
  path:'/demo/'+relPath,children:[],ext:'pdf',size:100,
});
const one=file('甲/合同.pdf'), two=file('乙/合同.pdf');
const graph={nodes:[{id:'a',label:'甲'},{id:'b',label:'乙'}],edges:[{from:'a',to:'b',label:'交付'}]};
const event={date:'2026-02-01',title:'付款',sourceFile:'甲/合同.pdf'};
const fenced=(value:unknown)=>'说明\n```json\n'+JSON.stringify(value)+'\n```';

it('R17 no arbitrary link when two files have the same name',()=>{
  expect(resolveCitationToFile('合同.pdf',[one,two])).toBeNull();
  expect(resolveCitationToFile('乙/合同.pdf',[one,two])).toBe(two);
});
it('R17 a missing path cannot become a similar file in another folder',()=>{
  expect(resolveCitationToFile('丙/合同.pdf',[one])).toBeNull();
});
it('R17 hash characters within a filename are not page numbers',()=>{
  const numbered=file('合同#附录.pdf');
  expect(resolveCitationToFile('合同#附录.pdf',[one,numbered])).toBe(numbered);
});
it('R17 structured citations keep string page numbers and zero amounts',()=>{
  const data={...graph,edges:[{...graph.edges[0],amount:0,page:'7',sourceFile:'甲/合同.pdf'}]};
  expect(parseGraphResponse(fenced(data),[one]).graphData?.edges[0]).toMatchObject({page:7,amount:'0'});
  expect(parseTimelineResponse(fenced([{...event,page:'3'}]),[one]).events[0].page).toBe(3);
});
it('R17 an unspecified page is not labeled page one',()=>{
  expect(parseTimelineResponse(fenced([event]),[one]).events[0].page).toBeUndefined();
  expect(parseGraphResponse(fenced(graph),[one]).graphData?.edges[0].page).toBeUndefined();
});
it.each([0,-5,1.5,'0x10'])('R17 invalid source page %s prevents a false receipt',page=>{
  expect(()=>parseTimelineResponse(fenced([{...event,page}]),[one])).toThrow();
  expect(()=>parseGraphResponse(fenced({...graph,edges:[{...graph.edges[0],page}]}),[])).toThrow();
});
it.each([
  {...graph,nodes:[...graph.nodes,graph.nodes[0]]},
  {...graph,nodes:[null,...graph.nodes]},
  {...graph,edges:[{from:'a',to:'z',label:'交付'}]},
  {...graph,edges:[...graph.edges,null]},
  {...graph,edges:[{...graph.edges[0],amount:{value:12}}]},
])('R17 cannot present a partial graph as complete %#',value=>{
  expect(()=>parseGraphResponse(fenced(value),[])).toThrow();
});
it.each([[event,null],[event,{date:'2026-01-01',title:{invalid:true}}]])(
  'R17 invalid timeline member is not silently omitted %#',(a,b)=>{
    expect(()=>parseTimelineResponse(fenced([a,b]),[])).toThrow();
});
it('R17 unclosed JSON fences do not yield a completed timeline',()=>{
  expect(()=>parseTimelineResponse('```json\n'+JSON.stringify([event]),[])).toThrow();
});
it('R17 textual responses and valid structured responses remain readable',()=>{
  expect(parseTimelineResponse('虚构文本',[]).cleanText).toBe('虚构文本');
  expect(parseGraphResponse('虚构文本',[]).cleanText).toBe('虚构文本');
  expect(parseTimelineResponse(fenced([event]),[one]).events[0].relPath).toBe(one.relPath);
  expect(parseGraphResponse(fenced(graph),[]).graphData?.edges).toHaveLength(1);
});
it('R17 large canvas dimensions stay within both pixel and edge limits after rounding',()=>{
  for(const [w,h] of [[940,5500],[800,16000],[5000,5000],[4001,3000],[940,900]]){
    const scale=computeSafeRenderScale(w,h);
    const a=Math.round(scale*w),b=Math.round(scale*h);
    expect(Math.max(a,b)).toBeLessThanOrEqual(4096);
    expect(a*b).toBeLessThanOrEqual(12000000);
  }
});
