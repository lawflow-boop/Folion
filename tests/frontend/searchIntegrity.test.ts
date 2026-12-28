import { expect, it } from 'vitest';
import { locateExcerpt, paragraphsOf, searchPreviews } from '../../src/lib/knowledgeSearch';
import { demoName } from '../../src/lib/demoTree';

const sample=(content:string, path='/demo/甲/笔记.txt')=>({name:'笔记.txt',content,path,ext:'txt',isText:true,size:content.length});
it.each(['.','..','a/../b','a\\b',''])('R12 reject non-filename %s',name=>expect(()=>demoName(name)).toThrow());
it('R12 use a directory boundary and all terms in the same paragraph',()=>{
 const content='前一条\r\n\r\n合同\r\n\r\n确认\r\n\r\n[第 18 页]\n已经确认合同A';
 expect(paragraphsOf(content)).toHaveLength(4);
 const hits=searchPreviews([sample(content),sample(content,'/demo/甲副本/笔记.txt')],'/demo/甲/','合同a 确认');
 expect(hits).toHaveLength(1);
 expect(hits[0]).toMatchObject({paraIndex:3,page:18,relPath:'笔记.txt'});
});
it('R12 cap the whole result set and preserve paragraph order',()=>{
 const text=Array.from({length:501},(_,i)=>'样本'+i).join('\n\n');
 const hits=searchPreviews([sample(text)],'/demo/甲','样本');
 expect(hits).toHaveLength(500);expect(hits.at(-1)?.paraIndex).toBe(499);
});
it('R12 a stale excerpt cannot be silently assigned to another paragraph',()=>{
 const paras=['标题','甲方\n付款','乙方付款'];
 expect(locateExcerpt(paras,0,'…甲方付款…')).toBe(1);
 expect(locateExcerpt(paras,0,'付款')).toBe(-1);
 expect(locateExcerpt(paras,0,'无此段')).toBe(-1);
 expect(locateExcerpt(paras,2,'付款')).toBe(2);
});
it('R12 lowercase expansion must not move the excerpt beyond the hit',()=>{
 const hits=searchPreviews([sample('İ'.repeat(120)+'原文X😀')],'/demo/甲','原文x');
 expect(hits[0].snippet).toContain('原文X😀');
});
