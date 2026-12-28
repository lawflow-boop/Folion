import {expect,it} from 'vitest';
import {paragraphsOf,searchPreviews,locateExcerpt} from '../../src/lib/knowledgeSearch';

const search=(content:string,query:string)=>searchPreviews([{
  name:'虚构.txt',content,path:'/demo/虚构.txt',ext:'txt',isText:true,size:content.length,
}],'/demo',query);

it('R20 page markers on consecutive lines split the page even without blank lines',()=>{
  const content='[第 1 页]\n文件甲\n[第2页]\n文件乙';
  expect(search(content,'文件乙')[0].page).toBe(2);
  expect(search(content,'文件甲 文件乙')).toEqual([]);
});
it('R20 the second paragraph on a marked page retains its page',()=>{
  const content='[第3页]\n前段\n\n后段\n\n[第 4 页]\n末段';
  expect(search(content,'后段')[0].page).toBe(3);
  expect(search(content,'末段')[0].page).toBe(4);
});
it('R20 whitespace-only lines and older line endings delimit paragraphs',()=>{
  for(const gap of ['\r\r','\r\n  \r\n','\n\t\n']){
    expect(paragraphsOf('上段'+gap+'下段')).toEqual(['上段','下段']);
  }
});
it('R20 ordinary quoted page numbers do not join unrelated paragraphs',()=>{
  expect(search('参见[第 2 页]附件\n\n下一段','附件 下一段')).toEqual([]);
  expect(search('参见[第 2 页]附件','附件')[0].page).toBeUndefined();
});

it('R20 same-page paragraphs keep their own excerpts and ambiguous matches stay unresolved',()=>{
  const target='[第 58 页]\n核对标志';
  const content=target+'\n\n无关尾段';
  const hit=search(content,'核对标志')[0];
  expect(hit.snippet).toBe(target);
  expect(search(content,'核对标志 无关尾段')).toEqual([]);
  expect(locateExcerpt([...paragraphsOf(content),target],1,hit.snippet)).toBe(-1);
});
