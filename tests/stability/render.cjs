// Run with Node and Playwright on NODE_PATH. Each test uses a fresh offline browser context.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
let browser, server, url;
before(async () => {
  server = await (await import('vite')).createServer({root:process.env.repo,server:{host:'127.0.0.1',port:0,strictPort:false,hmr:false}});
  await server.listen();
  url = server.resolvedUrls.local[0];
  browser = await chromium.launch({channel: 'chrome'});
});
after(async () => { await browser?.close(); await server?.close(); });
const h = 'clearfolio_hearing_sessions_demo-case-1_proc-1';
const p = 'clearfolio_proceedings_demo-case-1';
const a = 'clearfolio_active_proc_demo-case-1';
const first = {id:'proc-1', stage:'一审', role:'我方为被告', caseNumber:'甲编号'};
const second = {id:'proc-2', stage:'二审', role:'我方为被上诉人', caseNumber:'乙编号'};
const session = {id:'s', title:'示例', createdAt:'2026', lines:[
  {id:'line',role:'judge',speaker:'审判长：',text:'请说明',time:'13:41:00'}
]};
async function open(t, data={}) {
  const page = await browser.newPage({viewport:{width:1440,height:900}});
  t.after(() => page.close());
  page.setDefaultTimeout(8000);
  await page.route('**/*', r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  await page.addInitScript(seed => {
    if (sessionStorage.seeded) return;
    for (const [k,v] of Object.entries(seed)) localStorage.setItem(k,typeof v==='string'?v:JSON.stringify(v));
    sessionStorage.seeded='1';
  }, {clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'offline',autoAnalyzeCase:false,autoOcr:false},
    [p]:[first,second],[a]:first.id,[h]:[session],...data});
  await page.goto(url);
  await page.getByText('案件处理',{exact:true}).first().waitFor();
  await page.getByTitle('手动编辑案件基本信息').waitFor();
  return page;
}
const read = (page,key) => page.evaluate(k=>JSON.parse(localStorage.getItem(k)),key);
const click = (page,name) => page.getByText(name,{exact:true}).first().click();
const getKey=id=>'folion_post_hearing_v1_demo-case-1_proc-1_'+id;
const official=(id,title)=>({caseId:'demo-case-1',proceedingId:'proc-1',sessionId:id,sessionTitle:title,officialRawText:'正式笔录-'+title,speechMatches:{},unrecordedNotes:[]});
const body=async page=>(await page.locator('body').innerText()).split('\n');
const post=async page=>{await click(page,'庭审辅助');await click(page,'庭后笔录核对')};
const refresh=async page=>{await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor()};
test('fix11: stale notes can be explicitly rebound or removed without losing other notes',async t=>{
  const k=getKey('s');
  const notes=['甲批注','乙批注'].map((note,i)=>({id:'r'+i,officialIndex:1,officialExcerpt:'旧原文',note}));
  const page=await open(t,{[k]:{...official('s','甲'),unrecordedNotes:notes}});
  await post(page);
  const input=page.getByPlaceholder(/^在此粘贴法院正式笔录/);
  if(!await input.isVisible()) await page.getByRole('button',{name:/编辑正式笔录文本/}).click();
  await input.fill('第 8 页\n新原文');
  await page.getByText(/原笔录已变更.*甲批注/).first().waitFor();
  assert.equal((await read(page,k)).unrecordedNotes.filter(n=>n.officialChanged).length,2);
  await page.setViewportSize({width:1024,height:680});
  const combo=page.getByRole('combobox',{name:'重新关联补登意见 1'});
  for(const theme of ['light','dark']){
    await page.evaluate(theme=>document.documentElement.dataset.theme=theme,theme);
    await page.waitForTimeout(250);
    const box=combo.locator('xpath=../..');
    const pos=await box.evaluate(el=>[el.clientWidth,el.scrollWidth]);
    assert.equal(pos[0],pos[1]);await box.screenshot({path:theme+'.png'});
  }
  await combo.selectOption('1');
  await page.getByRole('button',{name:/移除待复核补登意见/}).click();
  await refresh(page);
  const saved=(await read(page,k)).unrecordedNotes;
  assert.equal(saved.length,1);
  assert.equal(saved[0].note,'甲批注');
  assert.equal(saved[0].officialPage,8);
  assert.equal(saved[0].officialExcerpt,'新原文');
  assert.ok(!saved[0].officialChanged);
});

for(const external of [true,false]) test('fix11: evidence Word export reviews AI purpose, external='+external,async t=>{
  const page=await open(t);
  await page.evaluate(async external=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs=async({files})=>({outputRelPath:'sample.pdf',totalPages:files.length,
      pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1}))});
    backend.generateEvidenceListDocx=async req=>{window.req=req;return {outputRelPath:'sample.docx'}};
    backend.runPiQuery=async()=>({verifiedText:JSON.stringify({content:'示例',purpose:external?
      '参照（2026）\n浙01民终987654号判决认定本项事实':'证明本案（2026）沪0104民初18422号的送达时间'})});
  },external);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'证据汇编与四列 Word 清单');
  await click(page,'全选');
  await click(page,'AI 起草证明目的');
  await page.getByText(/份证据的证明内容与证明目的起草/).first().waitFor();
  await click(page,'生成汇编 PDF');
  await click(page,'生成四列 Word 清单');
  await page.waitForFunction(()=>window.req || document.body.innerText.includes('已暂停导出'));
  const req=await page.evaluate(()=>window.req);
  if(!external)require('fs').writeFileSync('list.json',JSON.stringify({...req,outputPath:process.cwd()+'/list.docx'}));
  if(external){
    assert.equal(req,undefined);
    assert.match((await body(page)).join(' '),/疑似外部裁判/);
  }else assert.match(req.groups[0].items[0].purpose,/18422/);
});
