import { afterEach, expect, it, vi } from 'vitest';
import { backend, parseAndValidateAiSessions } from '../../src/lib/backend';

afterEach(()=>vi.unstubAllGlobals());
const entry={id:'e',query:'虚构问题',verifiedText:'答复',trace:'',cites:[]};
const session={id:'s',scope:'case',title:'虚构会话',updatedAt:'12:00',entries:[entry]};
it.each([
  [session,session], [{...session,entries:[entry,entry]}],
  [{...session,entries:[{...entry,cites:[null]}]}],
  [{...entry,cites:[{label:{}}]}],
  [{...session,entries:[{...entry,verifiedText:{}}]}],
  [{...session,entries:[{...entry,generatedFile:{}}]}],
  [{...session,scope:'doc'}], [{...session,title:{}}],
].map(items=>({items})))('S03 reject malformed or ambiguous AI records %#',({items})=>{
  expect(()=>parseAndValidateAiSessions(JSON.stringify(items))).toThrow();
});
it('S03 valid document and old flat conversations remain readable',()=>{
  const doc={...session,id:'d',scope:'doc',docRelPath:'example.txt'};
  expect(parseAndValidateAiSessions(JSON.stringify([session,doc]))).toEqual([session,doc]);
  expect(parseAndValidateAiSessions(JSON.stringify([{query:'历史提问'}]))[0].entries[0].cites).toEqual([]);
});
it.each(['[null]','{}','[{"id":"a"},{"id":"a"}]','[{"id":"a","rects":[null]}]'])(
  'S03 damaged annotations cannot overwrite original records %s',async raw=>{
    const setItem=vi.fn();
    vi.stubGlobal('localStorage',{getItem:()=>raw,setItem});
    vi.stubGlobal('navigator',{});
    await expect(backend.loadCaseAnnotations('test')).rejects.toThrow();
    await expect(backend.updateAnnotations('test',()=>[])).rejects.toThrow();
    expect(setItem).not.toHaveBeenCalled();
  });
it.each([{piDraft:{}},{tabs:[null]},{expandedFolders:[null]},{customOrder:{}}])(
  'S03 reject damaged reading state %#',async patch=>{
    vi.stubGlobal('localStorage',{getItem:()=>JSON.stringify({tabs:[],expandedFolders:[],piDraft:'',...patch})});
    await expect(backend.loadCaseUiState('test')).rejects.toThrow();
  });

it('S03 a late workspace write cannot replace the latest edit or delay another case', async()=>{
  const { ReadingState }=await import('../../src/lib/readingState');
  const view=new ReadingState();
  const gate=Promise.withResolvers<void>();
  const raw=new Map<string,string>();
  vi.stubGlobal('localStorage',{getItem:(k:string)=>raw.get(k)??null,setItem:(k:string,v:string)=>raw.set(k,v)});
  const real=backend.saveCaseUiState;
  const save=vi.spyOn(backend,'saveCaseUiState').mockImplementation(async(id,state)=>{
    if(state.piDraft==='较早')await gate.promise;
    await real(id,state);
  });
  const state={tabs:[],splitTabPath:null,activeTabPath:null,expandedFolders:[],piDraft:'较早'};
  try {
    const first=view.save('A',state,vi.fn());
    const last=view.save('A',{...state,piDraft:'最新'},vi.fn());
    await view.save('B',{...state,piDraft:'乙'},vi.fn());
    expect((await view.load('B'))?.piDraft).toBe('乙');
    gate.resolve();
    await Promise.all([first,last]);
    expect((await view.load('A'))?.piDraft).toBe('最新');
  }finally{gate.resolve();save.mockRestore()}
});
