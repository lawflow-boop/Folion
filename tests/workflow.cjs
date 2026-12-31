// Each test uses a fresh offline browser context.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
let browser, server, url;
before(async () => {
  server = await (await import('vite')).createServer({server: {host:"127.0.0.1", port: 0, strictPort:false, hmr: false}});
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
  const context = await browser.newContext({viewport:{width:1440,height:900}});
  const page = await context.newPage();
  t.after(() => context.close());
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
test('1. partial proceedings retain siblings through extraction',async t=>{
  const page=await open(t,{[p]:[first,second,{id:'proc-3',stage:'执行'}],[a]:second.id});
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.getByText(/已由 AI/).first().waitFor();
  assert.deepEqual((await read(page,p)).map(s=>s.id),['proc-1','proc-2','proc-3']);
});
for (const [proc,label,role,typed] of [[first,'证人','other',true],[first,'被告','ours',false],[second,'被上诉人','ours',false]]) {
  test('2/13. speaker '+label,async t=>{
    const key=h.replace('proc-1',proc.id);
    const page=await open(t,{[a]:proc.id,[key]:[session]});
    await click(page,'庭审辅助');
    await page.getByRole('button',{name:/说话人.*1/}).last().click();
    await click(page,'改身份');
    if (typed) await page.locator('input:focus').fill(label);
    else await page.getByRole('button',{name:label,exact:true}).last().click();
    await click(page,'确定');
    await page.waitForFunction(([k,s])=>JSON.parse(localStorage.getItem(k))[0].lines[0].speaker===s,[key,label+'：']);
    assert.equal((await read(page,key))[0].lines[0].role,role);
  });
}
test('4. renaming a parent preserves the bound subtree',async t=>{
  const page=await open(t,{[p]:[first,{...second,boundFolderRel:'6.庭审事宜/1.庭前准备'}]});
  await page.getByTitle(/^6.庭审事宜（/).first().click({button:'right'});
  await click(page,'重命名文件夹…');
  await page.getByPlaceholder('6.庭审事宜').fill('新目录');
  await click(page,'保存新名称');
  await page.getByText(/已重命名为/).first().waitFor();
  const bound = (await read(page,p))[1].boundFolderRel;
  assert.equal(bound,'新目录/1.庭前准备');
  const rel = await page.evaluate(async () => {
    const {backend}=await import('/src/lib/backend.ts');
    const [demo]=await backend.listCases('');
    const tree=await backend.readCaseTree(demo.path);
    return tree.find(n=>n.name==='新目录').children[0].relPath;
  });
  assert.equal(rel,bound);
});
test('8. merely opening a case never overwrites malformed hearing history',async t=>{
  const history=[session,{id:'bad',title:'异常',lines:{}}];
  const page=await open(t,{[h]:history});
  await click(page,'庭审辅助');
  await page.getByText('本功能仅适用于模拟庭审',{exact:false}).first().waitFor();
  assert.deepEqual(await read(page,h),history);
  assert.ok((await page.locator('body').innerText()).includes('请说明'));
});
test('9. offline results never claim a clean semantic review',async t=>{
  const page=await open(t);
  await click(page,'语义安检'); await click(page,'开始语义安检');
  await page.getByText(/仅检查|仅完成本地|大模型语义安检完成/).first().waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/大模型语义安检完成/);
});
test('11. semantic review receives selected proceeding',async t=>{
  const page=await open(t,{[a]:second.id});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=async req=>{window.promptSeen=req.query;return {engine:'api:demo',verifiedText:'[]'}};
  });
  await click(page,'语义安检'); await click(page,'开始语义安检');
  await page.waitForFunction(()=>window.promptSeen);
  assert.match(await page.evaluate(()=>window.promptSeen),/乙编号/);
});
test('12. a failed save retains the form for retry',async t=>{
  const page=await open(t,{[a]:second.id});
  await page.evaluate(key=>{
    const orig=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if(k===key){Storage.prototype.setItem=orig;window.failed=true;throw new DOMException('quota','QuotaExceededError')}
      orig.call(this,k,v);
    };
  },p);
  await page.getByTitle('手动编辑案件基本信息').click();
  const input=page.getByPlaceholder(/^案号（如/);
  await input.fill('手工编号'); await click(page,'保存');
  await page.waitForFunction(()=>window.failed);
  assert.doesNotMatch(await page.locator('body').innerText(),/已更新「二审」/);
  assert.equal(await input.inputValue(),'手工编号');
  await click(page,'保存');
  await page.getByText(/已更新「二审」/).first().waitFor();
  assert.equal((await read(page,p))[1].caseNumber,'手工编号');
});

test('11. the evidence list request uses the current proceeding', async t => {
  const page = await open(t, {[a]:second.id});
  await page.evaluate(async () => {
    const { backend } = await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs = async ({ files }) => ({
      outputRelPath:'sample.pdf', totalPages:files.length,
      pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1})),
    });
    backend.generateEvidenceListDocx = async req => {
      window.evidenceRequest = req;
      return {outputRelPath:'sample.docx'};
    };
  });
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'证据汇编与四列 Word 清单');
  await click(page,'全选');
  await click(page,'生成汇编 PDF');
  await click(page,'生成四列 Word 清单');
  await page.waitForFunction(()=>window.evidenceRequest);
  const req = await page.evaluate(()=>window.evidenceRequest);
  assert.ok(req.groups[0].items.length);
  assert.match(req.subtitle,/乙编号/);
});

test('11. LawLink JSON uses the current proceeding', async t => {
  const page = await open(t, {[a]:second.id,
    'clearfolio_deadlines_v1_demo-case-1':[{id:'d',title:'虚构事项',proceedingId:second.id,dueDate:'2026-01-01',note:''}]});
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'法定期限与 LawLink');
  const download = page.waitForEvent('download');
  await click(page,'导出 LawLink JSON');
  const file = await (await download).path();
  const data = JSON.parse(require('node:fs').readFileSync(file,'utf8'));
  assert.equal(data.caseNumber,'乙编号');
});

test('9. valid clean response followed by a malformed response loses the success message',async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const replies=['[]','not-json'];
    backend.runPiQuery=async()=>({engine:'api:demo',verifiedText:replies.shift()});
  });
  await click(page,'语义安检'); await click(page,'开始语义安检');
  await page.getByText(/大模型语义安检完成/).waitFor();
  await page.getByRole('button',{name:/重新.*安检/}).click();
  await page.getByText(/大模型语义安检失败/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/大模型语义安检完成/);
});

test('7/14. excluded claim lines are visible in the tool', async t => {
  const page = await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'金额大写与标的汇总');
  await page.getByPlaceholder(/^例如：\n货款本金/).fill('20元\n泰铢50万\n10元，10元');
  assert.match(await page.locator('body').innerText(), /2 行未计入/);
});

test('4. demo folder moves keep child previews and reject recursive moves', async t=>{
  const page=await open(t);
  const result=await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [{path}]=await backend.listCases('');
    const tree=await backend.readCaseTree(path);
    const source=tree.find(n=>n.name==='6.庭审事宜');
    const child=source.children[0].children[0];
    const before=await backend.readFileText(child.path);
    const rejected=await backend.moveFile(path,source.path,source.children[0].path).then(()=>false,()=>true);
    const target=tree.find(n=>n.name==='1.我方诉辩文件');
    const moved=await backend.moveFile(path,source.path,target.path);
    const newPath=moved+child.path.slice(source.path.length);
    const after=await backend.readFileText(newPath);
    return {rejected, matches:before.content===after.content && after.path===newPath && !!before.content};
  });
  assert.deepEqual(result,{rejected:true,matches:true});
});

// Cross-proceeding ownership, full review coverage and retry after quota errors.
const fail=async(page,key)=>page.evaluate(key=>{
  const orig=Storage.prototype.setItem;
  Storage.prototype.setItem=function(k,v){
    if(k===key){Storage.prototype.setItem=orig;window.failed=true;throw new DOMException('no space','QuotaExceededError')}
    orig.call(this,k,v);
  };
},key);
const setupReview=async(page,content)=>{
 await page.evaluate(async body=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [c]=await backend.listCases('');
   await backend.updateCaseMetadata({...c,casePath:c.path});
   const k='clearfolio_demo_cases_v1',s=JSON.parse(localStorage.getItem(k));
   for(const f of Object.values(s.files)) f.content=body;
   localStorage.setItem(k,JSON.stringify(s));
 },content);
 await page.reload();await page.getByText('案件处理',{exact:true}).first().waitFor();await page.waitForTimeout(230);
};
test('review primary case number from second',async t=>{
 const page=await open(t,{[a]:second.id,[p]:[{...first,caseNumber:'（2026）沪0104民初18422号'},{...second,caseNumber:'（2026）沪01民终123号'}]});
 await setupReview(page,'本案一审案号为（2026）沪0104民初18422号。');
 await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.runPiQuery=async req=>{window.seen=req.query;return {needsConfig:true,engine:'needs_config',verifiedText:''}}});
 await click(page,'语义安检'); await click(page,'开始语义安检');
 await page.waitForFunction(()=>window.seen);

 await page.getByText(/未执行大模型安检/).first().waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(), /疑似外部裁判/);
 assert.match(await page.evaluate(()=>window.seen.split('白名单')[1].split('\n')[0]), /沪0104民初18422号/);
});
test('semantic review covers long paragraphs and the final batch',async t=>{
 const page=await open(t);
 await setupReview(page,['首段'+ '字'.repeat(425)+'段尾未覆盖',...Array(125).fill('正文'.repeat(180)), '末段未覆盖'].join('\n'));
 await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.runPiQuery=async req=>{window.seen=(window.seen||'')+req.query;return {engine:'api:mock',verifiedText:'[]'}}});
 await click(page,'语义安检'); await click(page,'开始语义安检');
 await page.waitForFunction(()=>window.seen);

 await page.getByText(/大模型语义安检完成/).first().waitFor();
 const prompt=await page.evaluate(()=>window.seen);
 for(const part of ['首段','段尾未覆盖','末段未覆盖','第127段']) assert.ok(prompt.includes(part),part);
});
const deadline=async page=>{
 await page.getByTitle(/^案卷实务工具箱/).click();
 await click(page,'法定期限与 LawLink');
};
async function add(page){
 const row=page.getByPlaceholder(/^手工登记期限/).locator('..');
 await row.locator('input').first().fill('一审举证期限');
 await row.locator('input[type=date]').fill('2026-11-23');
 await row.locator('button').click();

}
test('deadline ownership',async t=>{
 const page=await open(t,{[p]:[{...first,caseNumber:'（2026）沪0104民初18422号'},second]});
 await deadline(page);await add(page);
 await page.evaluate(k=>localStorage.setItem(k,'proc-2'),a);await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor();
 await deadline(page);

 assert.equal(await page.getByText('一审举证期限',{exact:true}).count(),0);
 assert.ok(await page.getByText('导出 LawLink JSON',{exact:true}).isDisabled());
 await page.evaluate(k=>localStorage.setItem(k,'proc-1'),a);
 await page.reload();await deadline(page);
 const down=page.waitForEvent('download');await click(page,'导出 LawLink JSON');
 const json=JSON.parse(require('fs').readFileSync(await (await down).path(),'utf8'));
 assert.equal(json.deadlines[0].title,'一审举证期限');
 assert.equal(json.caseNumber,'（2026）沪0104民初18422号');
});
test('deadline quota',async t=>{
 const page=await open(t);await deadline(page);await fail(page,'clearfolio_deadlines_v1_demo-case-1');await add(page);

 await page.waitForFunction(()=>window.failed);
 const field=page.getByPlaceholder(/^手工登记期限/);
 assert.equal(await field.inputValue(),'一审举证期限');
 assert.match(await page.locator('body').innerText(),/保存失败|未能保存/);
 await field.locator('..').locator('button').click();
 assert.equal((await read(page,'clearfolio_deadlines_v1_demo-case-1')).length,1);
});
test('primary quota',async t=>{
 const page=await open(t);const number=()=>page.evaluate(async()=>(await (await import('/src/lib/backend.ts')).backend.listCases(''))[0].caseNumber);
 const initial=await number(); await fail(page,p);
 await page.getByTitle('手动编辑案件基本信息').click(); await page.getByPlaceholder(/^案号（如/).fill('修改后编号');await click(page,'保存');
 await page.waitForFunction(()=>window.failed);

 assert.equal(await number(),initial);
 assert.equal((await read(page,p))[0].caseNumber,'甲编号');
 await click(page,'保存');await page.getByText(/已更新「一审」/).first().waitFor();
 assert.equal(await number(),'修改后编号');
 assert.equal((await read(page,p))[0].caseNumber,'修改后编号');
});
test('pending draft and renamed folder',async t=>{
 const page=await open(t,{[a]:second.id,[p]:[first,{...second,boundFolderRel:'6.庭审事宜'}]});
 await page.getByTitle('手动编辑案件基本信息').click();
 await page.getByTitle(/^6.庭审事宜（/).first().click({button:'right'});
 await click(page,'重命名文件夹…');await page.getByPlaceholder('6.庭审事宜').fill('新目录');
 await click(page,'保存新名称');await page.getByText(/已重命名为/).first().waitFor();
 const previous=(await read(page,p))[1].boundFolderRel;
 await page.getByPlaceholder(/^案号（如/).fill('新编号');await click(page,'保存');

 await page.getByText(/已更新「二审」/).first().waitFor();
 assert.equal(previous,'新目录');
 assert.equal((await read(page,p))[1].boundFolderRel,'新目录');
});
for (const action of ['switch','clear']) test('discard stale evidence after '+action,async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.mergeAndBatesPdfs=async({files})=>({
     totalPages:files.length,outputRelPath:'一审已汇编.pdf',
     pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1})),
   });
 });
 const openTools=async()=>{await page.getByTitle(/^案卷实务工具箱/).click();await page.waitForTimeout(250);await click(page,'证据汇编与四列 Word 清单')};
 await openTools();await click(page,'全选');await click(page,'生成汇编 PDF');await page.getByText('生成四列 Word 清单',{exact:true}).waitFor();

 if(action==='clear'){
   await page.getByRole('button',{name:'清空',exact:true}).last().click();
 }else{
   await page.keyboard.press('Escape');await page.keyboard.press('Escape');
   await page.getByRole('button',{name:'二审',exact:true}).last().click();
   await page.getByTitle('移除「二审」程序').waitFor();
   await openTools();
 }
 assert.equal(await page.getByText('生成四列 Word 清单',{exact:true}).count(),0);
});
test('post-hearing save failure retains note for retry',async t=>{
 const k='folion_post_hearing_v1_demo-case-1_proc-1_s';
 const page=await open(t,{[k]:{caseId:'demo-case-1',proceedingId:'proc-1',sessionId:'s',sessionTitle:'示例',officialRawText:'示例正式笔录内容',speechMatches:{},unrecordedNotes:[]}});
 await click(page,'庭审辅助'); await click(page,'庭后笔录核对');
 await page.getByRole('button',{name:/正式笔录条目/}).click();
 await page.getByPlaceholder(/^本场手记未录/).first().fill('虚构登记意见');

 await fail(page,k);
 await click(page,'记为本场未记录');await page.waitForFunction(()=>window.failed);
 assert.equal((await read(page,k)).unrecordedNotes.length,0);
 assert.doesNotMatch(await page.locator('body').innerText(),/已登记正式笔录/);
 assert.equal(await page.getByPlaceholder(/^本场手记未录/).first().inputValue(),'虚构登记意见');
 await click(page,'记为本场未记录');
 assert.equal((await read(page,k)).unrecordedNotes.length,1);
});

test('backend failure keeps the old proceeding and the editable draft',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.updateCaseMetadata=async()=>{throw new Error('模拟文件只读')};
 });
 await page.getByTitle('手动编辑案件基本信息').click();
 const input=page.getByPlaceholder(/^案号（如/);
 await input.fill('新编号');await click(page,'保存');
 await page.getByText(/模拟文件只读/).first().waitFor();
 assert.equal((await read(page,p))[0].caseNumber,'甲编号');
 assert.equal(await input.inputValue(),'新编号');
});

test('unassigned legacy deadlines require explicit ownership in a multi-stage case',async t=>{
 const key='clearfolio_deadlines_v1_demo-case-1';
 const page=await open(t,{[a]:second.id,[key]:[{id:'d',title:'旧期限',dueDate:'2026-11-23'}]});
 await deadline(page);
 assert.ok(await page.getByText('导出 LawLink JSON',{exact:true}).isDisabled());
 await click(page,'归入当前程序');
 assert.equal((await read(page,key))[0].proceedingId,second.id);
 assert.ok(await page.getByText('导出 LawLink JSON',{exact:true}).isEnabled());
});

test('legacy date field survives confirmation and export without silently assigning the stage',async t=>{
  const key='clearfolio_deadlines_v1_demo-case-1';
  const entry={id:'d',title:'虚构事项',date:'2026-01-01',note:''};
  const page=await open(t,{[a]:second.id,[key]:[entry]});
  await deadline(page);
  assert.deepEqual(await read(page,key),[entry]);
  assert.equal(await page.getByText('归入当前程序',{exact:true}).count(),1);
  await click(page,'归入当前程序');
  const down=page.waitForEvent('download');
  await click(page,'导出 LawLink JSON');
  const json=JSON.parse(require('fs').readFileSync(await (await down).path(),'utf8'));
  assert.equal(json.deadlines[0].dueDate,entry.date);
  assert.equal(json.caseNumber,second.caseNumber);
});

// Recovery, cross-session isolation and citation boundaries.
const getKey=id=>'folion_post_hearing_v1_demo-case-1_proc-1_'+id;
const official=(id,title)=>({caseId:'demo-case-1',proceedingId:'proc-1',sessionId:id,sessionTitle:title,officialRawText:'正式笔录-'+title,speechMatches:{},unrecordedNotes:[]});
const body=async page=>(await page.locator('body').innerText()).split('\n');
const blockWrites=async(page,key)=>page.evaluate(key=>{
  const orig=Storage.prototype.setItem;window.resumeWrites=()=>Storage.prototype.setItem=orig;
  Storage.prototype.setItem=function(k,v){
    if(k===key){window.failed=true;throw new DOMException('no space','QuotaExceededError')}
    orig.call(this,k,v);
  };
},key);
const post=async page=>{await click(page,'庭审辅助');await click(page,'庭后笔录核对')};
const tools=async page=>{await page.getByTitle(/^案卷实务工具箱/).click();await page.waitForTimeout(240);await click(page,'法定期限与 LawLink')};
const go=async(page,name)=>{await page.getByRole('button',{name,exact:true}).last().click();await page.getByTitle('移除「'+name+'」程序').waitFor()};
test('post textarea on quota',async t=>{
 const page=await open(t);
 await post(page);await blockWrites(page,getKey('s'));
 const input=page.getByPlaceholder(/^在此粘贴法院正式笔录/);
 await input.fill('新输入的正式笔录');await page.waitForFunction(()=>window.failed);
 const note=page.getByPlaceholder(/^填写核对意见/).first();
 await note.fill('新录入的核对意见');
 assert.equal(await input.inputValue(),'新输入的正式笔录');
 assert.equal(await note.inputValue(),'新录入的核对意见');
 assert.equal(await read(page,getKey('s')),null);
 await page.evaluate(()=>window.resumeWrites());
 await click(page,'重试保存核对');
 const saved=await read(page,getKey('s'));
 assert.equal(saved.officialRawText,'新输入的正式笔录');
 assert.equal(saved.speechMatches.line.note,'新录入的核对意见');
});
test('post cross-session drafts',async t=>{
 const page=await open(t,{[getKey('s')]:official('s','甲'),[getKey('s2')]:official('s2','乙'),[h]:[session,{...session,id:'s2',title:'第二场示例'}]});
 await post(page);
 await page.getByRole('button',{name:/正式笔录条目/}).click();
 const input=page.getByPlaceholder(/^本场手记未录/).first();
 await input.fill('只属于甲的意见');
 await page.getByLabel('关闭庭后笔录核对').click();
 await click(page,'第二场示例');await click(page,'庭后笔录核对');
 if(!await input.isVisible()) await page.getByRole('button',{name:/正式笔录条目/}).click();
 await page.getByText(/正式笔录-乙/).first().waitFor();
 assert.equal(await input.inputValue(),'');
});
test('post unreadable data',async t=>{
 const k=getKey('s');const page=await open(t,{[k]:'{"officialRawText":"旧记录",'});
 await post(page);await page.getByPlaceholder(/^在此粘贴法院正式笔录/).fill('新记录');
 assert.equal(await page.evaluate(k=>localStorage.getItem(k),k),'{"officialRawText":"旧记录",');
});
test('toolkit draft retention',async t=>{
 const page=await open(t);const input=page.getByPlaceholder(/^手工登记期限/);
 await tools(page);
 await input.fill('尚未保存的甲程序期限');
 await input.locator('..').locator('input[type=date]').fill('2026-12-25');
 await blockWrites(page,'clearfolio_deadlines_v1_demo-case-1');await input.locator('..').locator('button').click();
 await page.waitForFunction(()=>window.failed);
 const afterFail=await input.inputValue();
 await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await go(page,'二审');await tools(page);
 assert.equal(await input.inputValue(),'');
 await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await go(page,'一审');await tools(page);
 assert.equal(afterFail,'尚未保存的甲程序期限');assert.equal(await input.inputValue(),afterFail);
});
test('unrelated toolkit input',async t=>{
 const page=await open(t);
 const openTool=async()=>{await page.getByTitle(/^案卷实务工具箱/).click();await page.waitForTimeout(240);await click(page,'金额大写与标的汇总')};
 const input=page.getByPlaceholder(/^例如：\n货款本金/);
 await openTool();await input.fill('唯一测试货款 12345元');await page.keyboard.press('Escape');await page.keyboard.press('Escape');
 await go(page,'二审');await go(page,'一审');await openTool();
 assert.equal(await input.inputValue(),'唯一测试货款 12345元');
});
test('post cleared after late read',async t=>{
 const page=await open(t,{[getKey('s')]:official('s','甲'),[getKey('s2')]:official('s2','乙'),[h]:[session,{...session,id:'s2',title:'第二场示例'}]});
 await post(page);await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.readFileText=async()=>new Promise(r=>window.resolveLoad=()=>r({content:'只属于甲场的笔录'}))});
 const list=page.locator('select').filter({hasText:/从本案文件选取法院正式笔录/}).first();
 await list.selectOption({index:1});await page.waitForFunction(()=>!!window.resolveLoad);
 await page.getByLabel('关闭庭后笔录核对').click();await click(page,'第二场示例');await page.waitForTimeout(100);
 await page.evaluate(()=>window.resolveLoad());await page.waitForTimeout(100);await click(page,'庭后笔录核对');
 await page.getByRole('button',{name:/正式笔录条目/}).click();
 assert.ok((await body(page)).some(x=>x.includes('正式笔录-乙')));
 assert.ok(!(await body(page)).some(x=>x.includes('只属于甲场的笔录')));
 assert.equal((await read(page,getKey('s'))).officialRawText,'正式笔录-甲');
});
test('late manual failure',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
 const {backend}=await import('/src/lib/backend.ts');
 backend.updateCaseMetadata=async()=>new Promise((_,r)=>window.reject=()=>r(new Error('仅用于模拟存盘失败')));
 });
 await page.getByTitle('手动编辑案件基本信息').click();
 const number=page.getByPlaceholder(/^案号（如/);
 const select=page.locator('select').filter({hasText:'6.庭审事宜'}).first();
 await number.fill('变更新号');await select.selectOption({value:"6.庭审事宜"});
 await click(page,'保存');await page.waitForFunction(()=>!!window.reject);
 await page.waitForTimeout(100);await page.evaluate(()=>window.reject());await page.getByText(/仅用于模拟存盘失败/).first().waitFor();
 assert.equal(await select.inputValue(),'6.庭审事宜');
 assert.equal(await number.inputValue(),'变更新号');
 assert.equal((await read(page,p))[0].caseNumber,'甲编号');
});
test('AI quota',async t=>{
 const page=await open(t);
 await page.evaluate(async key=>{
 const {backend}=await import('/src/lib/backend.ts');
 const [c]=await backend.listCases('');
 await backend.updateCaseMetadata({...c,casePath:c.path,caseNumber:'甲编号'});
 backend.extractCaseProfileAi=async()=>({summary:await backend.updateCaseMetadata({...c,casePath:c.path,caseNumber:'提炼后新号'}),secondary:null});
 },p);
 await page.evaluate(key=>{
   const orig=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){
     if(k===key && v.includes('提炼后新号')){window.failed=true;throw new DOMException('full','QuotaExceededError')}
     orig.call(this,k,v);
   };
 },p);
 await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();await page.waitForFunction(()=>window.failed);
 await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor();
 assert.equal((await read(page,p))[0].caseNumber,'提炼后新号');
 assert.ok((await body(page)).some(x=>x.includes('提炼后新号')));
});
test('external judgment copied into procedural folder',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [c]=await backend.listCases('');
   await backend.updateCaseMetadata({...c,casePath:c.path});
   const k='clearfolio_demo_cases_v1',s=JSON.parse(localStorage.getItem(k));
   const no='（2026）京01民终887766号';
   for(const f of Object.values(s.files)) f.content='以下引用另案裁判'+no+'作为参考。';
   const name='另案判决书'+no+'.pdf', relPath='0.程序文书（收）/'+name;
   s.trees[c.path].push({name,path:c.path+'/'+relPath,id:'external',kind:'file',ext:'pdf',readonly:true,relPath,size:100,children:[]});
   localStorage.setItem(k,JSON.stringify(s));
 });
 await page.reload(); await page.getByTitle('手动编辑案件基本信息').waitFor();await page.waitForTimeout(300);
 await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.runPiQuery=async req=>{window.seen=req.query;return {needsConfig:true,engine:'needs_config',verifiedText:''}}});
 await click(page,'语义安检'); await click(page,'开始语义安检');
 await page.waitForFunction(()=>window.seen);await page.waitForTimeout(80);
 assert.ok((await body(page)).some(x=>x.includes('疑似外部裁判')));
 assert.doesNotMatch(await page.evaluate(()=>window.seen.split('白名单')[1].split('\n')[0]),/京01民终887766号/);
});
test('interrupted write with consistent original values',async t=>{
 const page=await open(t,{[p]:[{...first,caseNumber:'（2026）沪0104民初18422号'},second]});
 await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.updateCaseMetadata=async()=>new Promise(()=>window.stalled=true)});
 await page.getByTitle('手动编辑案件基本信息').click();
 await page.getByPlaceholder(/^案号（如/).fill('未写入案件文件的编号');await click(page,'保存');await page.waitForFunction(()=>window.stalled);
 await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor();
 assert.equal((await read(page,p))[0].caseNumber,'（2026）沪0104民初18422号');
 assert.ok(!(await body(page)).some(x=>x.includes('未写入案件文件')));
});
test('interruption after the file commit recovers only changed primary fields',async t=>{
 const page=await open(t,{[p]:[{...first,boundFolderRel:'6.庭审事宜'},second]});
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const write=backend.updateCaseMetadata.bind(backend);
   backend.updateCaseMetadata=async req=>{
     await write(req);
     return new Promise(()=>window.committed=true);
   };
 });
 await page.getByTitle('手动编辑案件基本信息').click();
 await page.getByPlaceholder(/^案号（如/).fill('已写入案件文件的编号');
 await click(page,'保存');await page.waitForFunction(()=>window.committed);
 assert.equal((await read(page,p))[0].caseNumber,first.caseNumber);
 await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor();
 const list=await read(page,p);
 assert.equal(list[0].caseNumber,'已写入案件文件的编号');
 assert.equal(list[0].boundFolderRel,'6.庭审事宜');
 assert.deepEqual(list[1],second);
});
test('a failed edit cannot roll back a sibling updated while the form was open',async t=>{
 const page=await open(t);
 await page.getByTitle('手动编辑案件基本信息').click();
 await page.getByPlaceholder(/^案号（如/).fill('本次未保存的编号');
 await page.evaluate(async key=>{
   const {backend}=await import('/src/lib/backend.ts');
   const list=JSON.parse(localStorage.getItem(key));
   list[1].court='另一次保存的示例法院';
   localStorage.setItem(key,JSON.stringify(list));
   backend.updateCaseMetadata=async()=>{throw new Error('模拟拒绝写入')};
 },p);
 await click(page,'保存');await page.getByText(/模拟拒绝写入/).first().waitFor();
 assert.equal((await read(page,p))[1].court,'另一次保存的示例法院');
});

// Concurrent edits, navigation, source identity and report integrity.
const manual=async(page,name)=>{await page.getByTitle('手动编辑案件基本信息').click();await page.getByPlaceholder(/^案号（如/).fill(name)};
const refresh=async page=>{await page.reload();await page.getByTitle('手动编辑案件基本信息').waitFor()};
const report=async page=>page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  return [(await backend.listCases(''))[0].caseNumber,JSON.parse(localStorage['clearfolio_proceedings_demo-case-1']).map(x=>[x.caseNumber,x.boundFolderRel]),Object.keys(localStorage).filter(x=>x.includes('pending_profile'))];
});
test('manual when AI completes in between',async t=>{
 const page=await open(t,{[p]:[{...first,court:''},second]});
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  const [c]=await backend.listCases('');
  const save=backend.updateCaseMetadata.bind(backend);
  backend.extractCaseProfileAi=()=>new Promise(r=>window.ai=async()=>r({summary:await save({...c,casePath:c.path,caseNumber:'自动编号',court:'提炼中的临时法院'}),secondary:null}));
  backend.updateCaseMetadata=req=>new Promise(r=>window.man=async()=>r(await save(req)));
 });
 await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();await page.waitForFunction(()=>!!window.ai);
 await manual(page,'人工编号');await click(page,'保存');await page.waitForFunction(()=>!!window.man);
 await page.evaluate(()=>window.ai());await page.waitForTimeout(90);await page.evaluate(()=>window.man());await page.waitForTimeout(150);
 await page.getByText(/已更新「一审」/).first().waitFor();
 await refresh(page);
 const [disk, rows, journals]=await report(page);
 assert.equal(disk,'人工编号');assert.equal(rows[0][0],disk);assert.deepEqual(journals,[]);
 const court=await page.evaluate(async()=>(await (await import('/src/lib/backend.ts')).backend.listCases(''))[0].court);
 assert.equal((await read(page,p))[0].court||'',court||'');
});
test('new folder and number recover after native commit',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const save=backend.updateCaseMetadata.bind(backend);
   backend.updateCaseMetadata=async req=>{await save(req);return new Promise(()=>window.commit=true)};
 });
 await manual(page,'甲提交');
 await page.locator('select').filter({hasText:'6.庭审事宜'}).first().selectOption('6.庭审事宜');
 await click(page,'保存');await page.waitForFunction(()=>window.commit);
 await refresh(page);assert.deepEqual((await report(page))[1][0],['甲提交','6.庭审事宜']);
});
test('unlink clears the page and source replacement invalidates existing opinions',async t=>{
 const k=getKey('s'); const page=await open(t,{[k]:{...official('s','甲'),officialRawText:'第 2 页\n甲方已支付'}});
 await post(page);
 const l=page.locator('select').filter({hasText:'关联正式笔录条目'}).first();
 await l.selectOption('1');await page.getByRole('button',{name:'笔录异议',exact:true}).first().click();
 await l.selectOption('');await page.waitForTimeout(100);
 assert.equal(await l.inputValue(),'');
 const match=(await read(page,k)).speechMatches.line;
 assert.equal(match.officialIndex,undefined);assert.equal(match.officialPage,undefined);
 await l.selectOption('1');
 if(!await page.getByPlaceholder(/^在此粘贴法院正式笔录/).isVisible()) await page.getByRole('button',{name:/编辑正式笔录文本/}).click();
 await page.getByPlaceholder(/^在此粘贴法院正式笔录/).fill('第 8 页\n乙方未支付');
 const text=await page.evaluate(async k=>{
   const {buildPostHearingObjectionReport}=await import('/src/lib/postHearingCompare.ts');
   return buildPostHearingObjectionReport({caseName:'示例',sessionTitle:'示例',proceedingStage:'一审'},JSON.parse(localStorage['clearfolio_hearing_sessions_demo-case-1_proc-1'])[0].lines,JSON.parse(localStorage[k])).split('\n').filter(x=>x.includes('第 2 页')||x.includes('乙方')||x.includes('待复核'));
 },k);
 assert.match(text.join(' '),/更正后待复核 1 条/);
 assert.doesNotMatch(text.join(' '),/乙方未支付|第 2 页/);
});
test('pending retry preserves later records and allows draft recovery',async t=>{
 const k=getKey('s'); const page=await open(t); await post(page);
 await blockWrites(page,k);await page.getByPlaceholder(/^在此粘贴法院正式笔录/).fill('本地失败草稿');
 await page.evaluate(({k,d})=>{window.resumeWrites();localStorage.setItem(k,JSON.stringify(d));},{k,d:{...official('s','甲'),unrecordedNotes:[{id:'n',officialIndex:1,officialExcerpt:'甲',note:'另一次核对',updatedAt:'1'}]}});
 const btn=page.getByText('重试保存核对',{exact:true});if(await btn.count())await btn.click();
 const data=await read(page,k);assert.equal(data.unrecordedNotes.length,1);
 assert.equal(data.officialRawText,'正式笔录-甲');
 assert.equal(await page.getByPlaceholder(/^在此粘贴法院正式笔录/).inputValue(),'本地失败草稿');
 await page.getByText(/记录已变更/).first().waitFor();
 await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=JSON.parse(text)}}}));
 await click(page,'复制草稿并载入最新记录');
 await page.waitForFunction(()=>window.copied);
 assert.equal(await page.evaluate(()=>window.copied.officialRawText),'本地失败草稿');
 assert.equal((await read(page,k)).unrecordedNotes[0].note,'另一次核对');
 assert.equal(await page.getByText(/记录已变更/).count(),0);
});
test('post load preserves a concurrently entered note',async t=>{
 const k=getKey('s'); const page=await open(t); await post(page);
 await page.evaluate(async()=>{const {backend}=await import('/src/lib/backend.ts');backend.readFileText=async()=>new Promise(r=>window.done=()=>r({content:'已选正式笔录'}))});
 await page.locator('select').filter({hasText:/从本案文件选取法院正式笔录/}).first().selectOption({index:1});await page.waitForFunction(()=>!!window.done);
 await page.getByPlaceholder(/^填写核对意见/).first().fill('等待读取时输入的意见');
 await page.evaluate(()=>window.done());await page.waitForTimeout(120);
 const data=await read(page,k);assert.equal(data.officialRawText,'已选正式笔录');assert.equal(data.speechMatches.line.note,'等待读取时输入的意见');
});
const tableKey='clearfolio_tabular_v2_demo-case-1';
const table={caseId:'demo-case-1',version:2,activeSheetId:'a',sheets:[{id:'a',name:'演示表',extractionMode:'per_file',feedToAi:true,templateName:'演示表',selectedRelPaths:['已移除示例.pdf'],columns:[{id:'date',type:'date',name:'日期',prompt:''}],rows:[{id:'x',fileName:'已移除示例.pdf',relPath:'已移除示例.pdf',cells:{date:{status:'verified',page:1,value:'2025年2月1日',confidence:'high',quote:'',reasoning:''}}}]}]};
test('pending item cross-proceeding',async t=>{
 const k='folion_post_hearing_v1_demo-case-1_proc-2_demo2';
 const data={...official('demo2','二审专属场次'),proceedingId:'proc-2',unrecordedNotes:[{id:'n',officialIndex:1,officialExcerpt:'甲',note:'二审意见',updatedAt:'1'}]};
 const page=await open(t,{[k]:data,[h.replace('proc-1','proc-2')]:[{...session,id:'demo2',title:'二审专属场次'}]});
 await page.getByTitle(/^查看本案待核事项/).click();await page.getByText(/二审专属场次/).first().waitFor();
 await click(page,'前往庭审核对');await page.waitForTimeout(230);
 await page.getByText(/庭后正式笔录逐条核对 · 二审专属场次/).waitFor();
 assert.equal(await page.evaluate(k=>localStorage.getItem(k),a),second.id);
});
test('pending corrupt partial case',async t=>{
 const page=await open(t);
 assert.deepEqual(await page.evaluate(async({k,h})=>{
    const mod=await import('/src/lib/postHearingCompare.ts');
    const good={caseId:'demo-case-1',proceedingId:'proc-1',sessionId:'s',sessionTitle:'示例',officialRawText:'输入',speechMatches:{line:{utteranceId:'line',note:'待核',decision:'objection'}},unrecordedNotes:[]};
    const good2={...good,sessionId:'z',speechMatches:{},unrecordedNotes:[{id:'a',officialIndex:1,note:'须核',officialExcerpt:'甲'}]};
    const store=new Map([[k,JSON.stringify(good)],[k.slice(0,-1)+'z',JSON.stringify(good2)],[h,localStorage.getItem(h)]]);
    Object.defineProperty(window,'localStorage',{configurable:true,value:{length:store.size,key:i=>Array.from(store.keys())[i],getItem:key=>store.get(key)}});
    const list=()=>mod.scanCasePostHearingAttention('demo-case-1').map(x=>x.sessionId);
    const bad=list();store.set(k,'{}');return [bad,list()];
 },{k:getKey('s'),h}),[['z'],['z']]);
});
test('redaction blocked shows actual residuals', async t=>{
 const page=await open(t);
 await page.setViewportSize({width:1024,height:680});
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  backend.redactPdfFile=async()=>({blocked:true,redactedCount:0,affectedPages:[],
   residualLocations:['第 1 页正文'],warning:'复核仍有残留，已拦截输出（第 1 页正文）。'});
 });
 await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'PDF 不可逆涂黑脱敏');
 await click(page,'生成不可逆脱敏版 PDF');
 await page.getByText(/复核仍有残留/).first().waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/内嵌附件|附件原件/);
 assert.equal(await page.getByText('打开核验',{exact:true}).count(),0);
});
test('redaction settings pending', async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  backend.redactPdfFile=req=>new Promise(r=>{
    window.requested=req.customTerms;
    window.finish=()=>r({redactedCount:1,affectedPages:[1],outputRelPath:'示例_脱敏版.pdf',residualLocations:[],unverifiedPages:[],blocked:false});
  });
 });
 await page.getByTitle(/^案卷实务工具箱/).click();await page.waitForTimeout(250);await click(page,'PDF 不可逆涂黑脱敏');
 const input=page.getByPlaceholder(/^例如：\n张三/);
 await input.fill('示例甲');await click(page,'生成不可逆脱敏版 PDF');await page.waitForFunction(()=>!!window.finish);
 await input.fill('示例甲\n示例乙');await page.evaluate(()=>window.finish());
 await page.getByText('生成不可逆脱敏版 PDF',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.requested),['示例甲']);
 assert.equal(await page.getByText('打开核验',{exact:true}).count(),0);
 await click(page,'生成不可逆脱敏版 PDF');
 await page.waitForFunction(()=>window.requested.length===2);
 await page.evaluate(()=>window.finish());await page.getByText('打开核验',{exact:true}).waitFor();
 await input.fill('示例甲');
 assert.equal(await page.getByText('打开核验',{exact:true}).count(),0);
});
test('secondary manual edit wins when AI resolves mid-save',async t=>{
 const page=await open(t,{[a]:second.id});
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  const save=backend.updateCaseMetadata.bind(backend);
  backend.extractCaseProfileAi=()=>new Promise(r=>window.ai=async()=>r({summary:(await backend.listCases(''))[0],secondary:{caseNumber:'自动二审编号'}}));
  backend.updateCaseMetadata=req=>new Promise(r=>window.man=async()=>r(await save(req)));
 });
 await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();await page.waitForFunction(()=>!!window.ai);
 await page.getByTitle('手动编辑案件基本信息').click();await page.getByPlaceholder(/^案号（如/).fill('人工二审编号');await click(page,'保存');await page.waitForFunction(()=>!!window.man);
 await page.evaluate(()=>window.ai());await page.waitForTimeout(100);await page.evaluate(()=>window.man());await page.waitForTimeout(200);assert.equal((await read(page,p))[1].caseNumber,'人工二审编号');
});

test('a delayed AI reply cannot revert a committed manual edit', async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  const [c]=await backend.listCases('');
  backend.extractCaseProfileAi=()=>new Promise(r=>window.ai=()=>r({summary:{...c,caseNumber:'旧编号'},secondary:null}));
 });
 await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
 await page.waitForFunction(()=>!!window.ai);
 await manual(page,'人工终值');await click(page,'保存');await page.getByText(/已更新「一审」/).waitFor();
 await page.evaluate(()=>window.ai());
 await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.includes('pending_profile')));
 assert.equal((await read(page,p))[0].caseNumber,'人工终值');
 await refresh(page);assert.equal((await report(page))[0],'人工终值');
});

test('no new binding when interrupted before native commit', async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.updateCaseMetadata=async()=>new Promise(()=>window.stalled=true);
 });
 await manual(page,'未提交');
 await page.locator('select').filter({hasText:'6.庭审事宜'}).first().selectOption('6.庭审事宜');
 await click(page,'保存');await page.waitForFunction(()=>window.stalled);await refresh(page);
 assert.deepEqual((await report(page))[1][0],[first.caseNumber,undefined]);
});

test('typed transcript wins over an older file read', async t=>{
 const page=await open(t);await post(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.readFileText=()=>new Promise(r=>window.done=()=>r({content:'旧笔录'}));
 });
 await page.locator('select').filter({hasText:/从本案文件选取法院正式笔录/}).first().selectOption({index:1});
 await page.waitForFunction(()=>!!window.done);
 await page.getByPlaceholder(/^在此粘贴法院正式笔录/).fill('手工输入');
 await page.evaluate(()=>window.done());
 await page.waitForTimeout(100);
 assert.equal((await read(page,getKey('s'))).officialRawText,'手工输入');
});

test('folder-only edit commits locally without rewriting identical case metadata', async t=>{
 const page=await open(t,{[p]:[{...first,role:'我方为原告',caseNumber:'（2026）沪0104民初18422号'},second]});
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  backend.updateCaseMetadata=async()=>{window.unnecessaryWrite=true;throw Error('unexpected file write')};
 });
 await page.getByTitle('手动编辑案件基本信息').click();
 await page.locator('select').filter({hasText:'6.庭审事宜'}).first().selectOption('6.庭审事宜');
 await click(page,'保存');await page.waitForTimeout(90);
 assert.ok(!await page.evaluate(()=>window.unnecessaryWrite));
 await refresh(page);
 assert.equal((await read(page,p))[0].boundFolderRel,'6.庭审事宜');
});

test('fix11: a delayed secondary result updates only that proceeding after a primary save', async t => {
  const page = await open(t, {[a]:second.id});
  await page.evaluate(async () => {
    const {backend} = await import('/src/lib/backend.ts');
    const [summary] = await backend.listCases('');
    backend.extractCaseProfileAi = () => new Promise(resolve => {
      window.reply = () => resolve({summary, secondary:{caseNumber:'自动二审编号'}});
    });
  });
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>!!window.reply);
  await go(page,'一审');
  await manual(page,'人工一审编号');
  await click(page,'保存');
  await page.getByText(/已更新「一审」/).waitFor();
  await page.evaluate(()=>window.reply());
  await page.getByText(/已由 AI 自动提炼|未应用较早的提炼结果/).first().waitFor();
  assert.deepEqual((await read(page,p)).map(x=>x.caseNumber),['人工一审编号','自动二审编号']);
  await refresh(page);
  assert.equal((await report(page))[0],'人工一审编号');
});

for (const folder of ['6.庭审事宜','']) test('fix11: retry after partial commit retains '+(folder || 'unbinding'), async t=>{
  const page=await open(t,{[p]:[{...first,boundFolderRel:folder?undefined:'6.庭审事宜'},second]});
  await page.evaluate(key=>{
    const orig=Storage.prototype.setItem;
    window.resumeWrites=()=>Storage.prototype.setItem=orig;
    Storage.prototype.setItem=function(k,v){
      if(k===key && v.includes('示例新编号'))throw new DOMException('no space','QuotaExceededError');
      orig.call(this,k,v);
    };
  },p);
  await manual(page,'示例新编号');
  await page.locator('select').filter({hasText:'6.庭审事宜'}).first().selectOption(folder);
  await click(page,'保存');
  await page.getByText(/本机程序概况保存失败/).first().waitFor();
  assert.equal((await report(page))[0],'示例新编号');
  await page.evaluate(()=>window.resumeWrites());
  await click(page,'保存');
  await page.getByText(/已更新「一审」|已更新程序目录/).first().waitFor();
  await refresh(page);
  const [,rows,journals]=await report(page);
  assert.deepEqual(rows[0],['示例新编号',folder||undefined]);
  assert.equal(rows[1][0],second.caseNumber);
  assert.deepEqual(journals,[]);
});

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
  await page.getByRole('combobox',{name:'重新关联补登意见 1'}).selectOption('1');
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
      '参照（2026）浙01民终987654号判决认定本项事实':'证明本案（2026）沪0104民初18422号的送达时间'})});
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
  if(external){
    assert.equal(req,undefined);
    assert.match((await body(page)).join(' '),/疑似外部裁判/);
  }else assert.match(req.groups[0].items[0].purpose,/18422/);
});

for(const delayed of [false,true]) test('five: secondary save during primary extraction, delayed reply='+delayed,async t=>{
  const page=await open(t,{[p]:[{...first,caseNumber:'（2026）沪0104民初18422号'},second]});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [c]=await backend.listCases('');
    const save=backend.updateCaseMetadata.bind(backend);
    backend.extractCaseProfileAi=()=>new Promise(resolve=>window.commitAi=async()=>{
      const summary=await save({...c,casePath:c.path,caseNumber:'提炼后主案编号',court:'模拟新机构',claimAmount:'30元'});
      window.finish=()=>resolve({summary,secondary:null});
    });
    backend.updateCaseMetadata=req=>new Promise(resolve=>window.man=async()=>resolve(await save(req)));
  });
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>!!window.commitAi);
  await go(page,'二审');
  await manual(page,'人工二审编号');
  await click(page,'保存');
  await page.waitForFunction(()=>!!window.man);
  await page.evaluate(()=>window.commitAi());
  if(!delayed){
    await page.evaluate(()=>window.finish());
    // The response arrived, but the secondary save still owns the case lock.
    await page.waitForFunction(async()=> (await navigator.locks.query()).pending
      .some(l=>l.name==='clearfolio_profile_demo-case-1'));
  }
  await page.evaluate(()=>window.man());
  await page.getByText(/已更新「二审」/).first().waitFor();
  if(delayed) await page.evaluate(()=>window.finish());
  await page.waitForFunction(()=>!Object.keys(localStorage).some(k=>k.includes('pending_profile')));
  await refresh(page);
  const [disk,rows,journals]=await report(page);
  assert.equal(disk,'提炼后主案编号');
  assert.deepEqual(rows.map(r=>r[0]),[disk,'人工二审编号']);
  assert.equal((await read(page,p))[0].court,'模拟新机构');
  assert.deepEqual(journals,[]);
  assert.equal(await page.evaluate(async()=>(await (await import('/src/lib/backend.ts')).backend.listCases(''))[0].claimAmount),'30元');
});

for(const switched of [false,true])test('five: failed transcript import can retry into its original session, switched='+switched,async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
    backend.pickAudioFile=async()=>'/mock/test.wav';
    backend.transcribeImportedAudio=()=>new Promise(resolve=>window.done=()=>resolve([
      {speakerRole:'judge',speakerLabel:'法官',text:'模拟导入笔录',time:'10:10:10'},
    ]));
  });
  await click(page,'庭审辅助');await click(page,'导入录音转写');
  await page.waitForFunction(()=>!!window.done);
  if(switched){await click(page,'案件处理');await go(page,'二审')}
  await blockWrites(page,h);
  await page.evaluate(()=>window.done());await page.waitForFunction(()=>window.failed);
  assert.doesNotMatch((await body(page)).join(' '),/已完成离线转写/);
  assert.equal((await read(page,h))[0].lines.length,1);
  await page.evaluate(()=>window.resumeWrites());
  if(switched)await click(page,'庭审辅助');
  await click(page,'重试保存转写');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===2,h);
  await refresh(page);
  assert.deepEqual((await read(page,h))[0].lines.map(x=>x.text),['请说明','模拟导入笔录']);
  if(switched)assert.doesNotMatch(JSON.stringify(await read(page,h.replace('proc-1','proc-2'))),/模拟导入笔录/);
});

for(const scenario of ['filename','split','pending','incomplete'])test('five: evidence export '+scenario,async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [c]=await backend.listCases('');
    await backend.updateCaseMetadata({...c,casePath:c.path});
    const key='clearfolio_demo_cases_v1',s=JSON.parse(localStorage[key]);
    const name='银行流水___2026.pdf';
    s.trees[c.path].push({name,path:c.path+'/'+name,id:'sample1234',kind:'file',ext:'pdf',readonly:true,relPath:name,size:100,children:[]});
    localStorage.setItem(key,JSON.stringify(s));
  });
  await refresh(page);
  await page.evaluate(async scenario=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs=async({files})=>({outputRelPath:'sample.pdf',totalPages:files.length,
      pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1}))});
    backend.generateEvidenceListDocx=async req=>{window.req=req;return {outputRelPath:'sample.docx'}};
    let calls=0;
    backend.runPiQuery=async()=>{
      if(++calls===1 && scenario==='pending')await new Promise(resolve=>window.release=resolve);
      return {verifiedText:JSON.stringify({content:'模拟事实',purpose:scenario==='split'?'参照（2026）\n浙01民终987654号判决':
        (scenario==='incomplete' && calls===1?'':'证明送达')})};
    };
  },scenario);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'证据汇编与四列 Word 清单');
  await click(page,'全选');await click(page,'生成汇编 PDF');
  const button=page.getByRole('button',{name:'生成四列 Word 清单'});
  await button.waitFor();
  if(scenario!=='filename'){
    await click(page,'AI 起草证明目的');
    if(scenario==='pending'){
      await page.waitForFunction(()=>!!window.release);
      assert.ok(await button.isDisabled());
      await page.evaluate(()=>window.release());
    }
    await page.getByText(/份证据的证明内容与证明目的起草/).first().waitFor();
  }
  if(scenario==='incomplete'){
    assert.ok(await button.isDisabled());
    assert.match((await body(page)).join(' '),/未完成/);
    return;
  }
  await button.click();
  await page.waitForFunction(()=>window.req||document.body.innerText.includes('已暂停导出'));
  const req=await page.evaluate(()=>window.req);
  if(scenario==='split'){
    assert.equal(req,undefined);
    assert.match((await body(page)).join(' '),/疑似外部裁判/);
  }else{
    const items=req.groups.flatMap(g=>g.items);
    assert.ok(items.some(x=>x.name==='银行流水___2026'));
    if(scenario==='pending')assert.ok(items.every(i=>i.purpose==='证明送达'));
  }
});

test('five: import cannot start a second picker while the first is open',async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
    backend.pickAudioFile=()=>new Promise(r=>window.cancelPicker=()=>r(null));
  });
  await click(page,'庭审辅助');
  const start=page.getByText('导入录音转写',{exact:true}).locator('..');
  await start.click();
  await page.waitForFunction(()=>!!window.cancelPicker);
  assert.equal(await page.getByRole('button',{name:'导入录音转写',disabled:false}).count(),0);
  await page.evaluate(()=>window.cancelPicker());
  await page.getByRole('button',{name:'导入录音转写',disabled:false}).waitFor();
});

for(const mode of ['added','independent','guidance'])test('six: evidence export '+mode,async t=>{
  const page=await open(t);
  await page.evaluate(async mode=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs=async({files})=>({outputRelPath:'sample.pdf',totalPages:files.length,
      pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1}))});
    backend.generateEvidenceListDocx=async req=>{window.req=req;return {outputRelPath:'sample.docx'}};
    let first=true;
    backend.runPiQuery=async()=>{
      if(first && mode==='added')await new Promise(resolve=>window.release=resolve);
      first=false;
      return {verifiedText:JSON.stringify({
        content:mode==='independent'?'载明租赁合同（2026）':'签订合同',
        purpose:mode==='independent'?'1号仓库已交付':mode==='guidance'?'参照指导案例\n123号':'证明送达',
      })};
    };
  },mode);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'证据汇编与四列 Word 清单');
  await page.locator('label:visible').filter({hasText:/[.]pdf/i}).first().click();
  await click(page,'AI 起草证明目的');
  if(mode==='added'){
    await page.waitForFunction(()=>!!window.release);
    await click(page,'全选');await page.evaluate(()=>window.release());
  }
  await page.getByText(/份证据的证明内容与证明目的起草/).first().waitFor();
  await click(page,'生成汇编 PDF');
  const button=page.getByRole('button',{name:'生成四列 Word 清单'});
  await button.waitFor();
  if(mode==='added'){
    assert.ok(await button.isDisabled());
    await click(page,'AI 起草证明目的');
    await page.waitForFunction(()=>!Array.from(document.querySelectorAll('button')).find(b=>b.innerText.includes('生成四列 Word 清单')).disabled);
  }
  await button.click();
  await page.waitForFunction(()=>window.req||document.body.innerText.includes('已暂停导出'));
  const req=await page.evaluate(()=>window.req);
  if(mode==='guidance')assert.equal(req,undefined);
  else{
    const items=req.groups.flatMap(g=>g.items);
    if(mode==='added')assert.ok(items.length>1 && items.every(i=>i.purpose==='证明送达'));
    else assert.equal(items[0].purpose,'1号仓库已交付');
  }
});

for(const switchEarly of [false,true])test('six: restore unsaved original session exactly once, switch early='+switchEarly,async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
    backend.pickAudioFile=async()=>'/mock/test.wav';
    backend.transcribeImportedAudio=sid=>new Promise(resolve=>{
      window.sid=sid;
      window.complete=()=>resolve([{speakerRole:'judge',speakerLabel:'法官',text:'新场次笔录',time:'10:10:10'}]);
    });
  });
  await click(page,'庭审辅助');await blockWrites(page,h);await click(page,'新建庭审');
  await page.waitForFunction(()=>window.failed);
  await click(page,'导入录音转写');await page.waitForFunction(()=>!!window.complete);
  const sid=await page.evaluate(()=>window.sid);
  const switchProc=async()=>{await click(page,'案件处理');await go(page,'二审');await click(page,'庭审辅助')};
  if(switchEarly)await switchProc();
  await page.evaluate(()=>window.complete());
  await page.getByText('重试保存转写',{exact:true}).waitFor();
  if(!switchEarly)await switchProc();
  // Cross-window locks are asynchronous. Keep quota blocked until this
  // retry actually attempts its write, then verify that a third try saves.
  await page.evaluate(()=>window.failed=false);
  await click(page,'重试保存转写');
  await page.waitForFunction(()=>window.failed);
  assert.equal((await read(page,h)).length,1);
  await page.evaluate(()=>window.resumeWrites());
  await click(page,'重试保存转写');
  await page.waitForFunction(k=>JSON.parse(localStorage[k]).length===2,h);
  const saved=await read(page,h);
  assert.equal(saved.length,2);
  assert.deepEqual(saved[0],session);
  assert.deepEqual(saved.find(s=>s.id===sid).lines.map(l=>l.text),['新场次笔录']);
  assert.doesNotMatch(JSON.stringify(await read(page,h.replace('proc-1','proc-2'))),/新场次笔录/);
  await page.getByText('导入录音转写',{exact:true}).waitFor();
  await refresh(page);
  assert.deepEqual(await read(page,h),saved);
});

test('six: file import needs offline model even with cloud live recognition configured',async t=>{
  const page=await open(t,{clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'offline',
    hearingAsrEngine:'xfyun',xfyunAppId:'mock',xfyunApiKey:'mock',autoAnalyzeCase:false,autoOcr:false}});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:null});
    backend.pickAudioFile=async()=>{window.picked=true;return null};
  });
  await click(page,'庭审辅助');await click(page,'导入录音转写');
  await page.waitForFunction(()=>window.picked||document.body.innerText.includes('离线语音模型'));
  assert.ok(!await page.evaluate(()=>window.picked));
  assert.match((await body(page)).join(' '),/导入录音.*离线语音模型/);
});

test('six: validate rates and round half cents in displayed and copied totals',async t=>{
  const page=await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'利息 / 违约金计算器');
  await page.getByLabel('本金基数（元）').fill('10030');
  await page.getByLabel('起算日期').fill('2026-01-01');
  await page.getByLabel('截止日期').fill('2026-01-02');
  await page.getByLabel('计息方式').selectOption('custom_daily');
  const rate=page.getByLabel('日利率（万分之）：');
  for(const value of ['5','０５','５．０']){
    await rate.fill(value);
    assert.match((await body(page)).join(' '),/¥ 5\.02.*10,035\.02.*伍元零贰分/);
  }
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:async v=>{window.copied=v}}}));
  await click(page,'复制分段明细');
  assert.match(await page.evaluate(()=>window.copied),/5\.02 元（人民币伍元零贰分）/);
  for(const value of ['abc','-1','','5%','1.2.3','Infinity']){
    await rate.fill(value);
    assert.equal(await rate.getAttribute('aria-invalid'),'true');
    assert.doesNotMatch((await body(page)).join(' '),/按每日万分之/);
  }
  await rate.fill('0');
  assert.match((await body(page)).join(' '),/按每日万分之0计/);
});

const switchCase=async(page,n)=>{
 await page.keyboard.press('Meta+k');await page.getByPlaceholder(/^搜索案件、本案文件/).waitFor();
 const target=n===1?'261201 星辰科技 vs 远航供应链 买卖合同纠纷':'261118 景和资本 vs 启明医疗 股权回购仲裁案';
 await page.getByText(target,{exact:true}).last().click();await page.getByPlaceholder(/^搜索案件、本案文件/).waitFor({state:'hidden'});await page.waitForTimeout(200)
};
for(const failure of [false,true])test('rotate: save across case change '+failure,async t=>{
 const page=await open(t);
 await click(page,'庭审辅助');
 if(failure)await blockWrites(page,h);
 const edit=page.getByPlaceholder(/^也可手工补充/);
 await edit.fill('仅限第一案的模拟发言');await edit.press('Enter');
 await page.getByText('仅限第一案的模拟发言',{exact:true}).first().waitFor();
 if(failure)await page.waitForFunction(()=>window.failed);
 await click(page,'案件处理');await switchCase(page,2);await click(page,'庭审辅助');
 assert.doesNotMatch((await body(page)).join(' '),/仅限第一案的模拟发言/);
 if(failure)await page.evaluate(()=>window.resumeWrites());
 await click(page,'案件处理');await switchCase(page,1);await click(page,'庭审辅助');
 await page.getByText('仅限第一案的模拟发言',{exact:true}).first().waitFor({timeout:1800});
 assert.equal((await read(page,h))[0].lines.at(-1).text,'仅限第一案的模拟发言');
 await refresh(page);
 assert.equal((await read(page,h))[0].lines.filter(l=>l.text==='仅限第一案的模拟发言').length,1);
});
test('rotate: new transcript with edits made while import pending',async t=>{
const page=await open(t);await page.evaluate(async()=>{
 const {backend}=await import('/src/lib/backend.ts');backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
 backend.pickAudioFile=async()=>'/mock/test.wav';backend.transcribeImportedAudio=()=>new Promise(resolve=>window.done=()=>resolve([{speakerRole:'judge',speakerLabel:'法官',text:'模拟导入笔录',time:'10:10:10'}]))});
 await click(page,'庭审辅助');await blockWrites(page,h);await click(page,'新建庭审');await page.waitForFunction(()=>window.failed);
 await click(page,'导入录音转写');await page.waitForFunction(()=>!!window.done);
 const edit=page.getByPlaceholder(/^也可手工补充/);
 await edit.fill('人工补充材料');await edit.press('Enter');await page.waitForTimeout(120)
 await click(page,'案件处理');await go(page,'二审');await page.evaluate(()=>window.resumeWrites());await page.evaluate(()=>window.done());
 await page.waitForFunction(k=>JSON.parse(localStorage[k]).length===2,h);
 const saved=await read(page,h);
 assert.deepEqual(saved.map(s=>s.lines.map(l=>l.text)),[['请说明'],['人工补充材料','模拟导入笔录']]);
 await refresh(page);
 assert.deepEqual(await read(page,h),saved);
});

test('eleven: amount summaries never flip debits or compound fee allocations',async t=>{
  const page=await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'金额大写与标的汇总');
  const input=page.getByPlaceholder(/^例如：\n货款本金/);
  for(const [label,total] of [['原告净资产-100元','200'],['被告期末结余－200元','100'],['原告净资产负100元','300'],
    ['诉讼费由原告（反诉被告）张三负100元','400']]){
    await input.fill(label+'\n应收款300元');
    assert.ok((await body(page)).includes('¥ '+total+'.00'),label);
  }
  await page.keyboard.press('Escape');
  await input.waitFor({state:'detached'});
  assert.equal(await page.getByText('Folion · 界面保护恢复',{exact:true}).count(),0);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'金额大写与标的汇总');
  assert.match(await input.inputValue(),/反诉被告/);
});

test('eleven: court fee amount and copied text use the same validated number',async t=>{
  const page=await open(t);
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=text}}));
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'诉讼费 / 保全费 / 执行费');
  const input=page.getByPlaceholder(/输入标的金额/);
  for(const amount of ['100000','１０００００','10万元','１００，０００．００','0.001亿元']){
    await input.fill(amount);await click(page,'复制明细');
    assert.ok((await body(page)).includes('¥ 2,300.00'),amount);
    assert.match(await page.evaluate(()=>window.copied),/标的额 100,000.00 元.*\n1. 一审案件受理费：2,300.00 元/);
  }
  for(const amount of ['','1,00,000','1.2.3','10万美元','1e5','-50','0','12.345','10元20元']){
    await input.fill(amount);
    assert.equal(await page.getByText('复制明细',{exact:true}).count(),0,amount);
    assert.equal(await page.getByText('财产案件受理费（全额）',{exact:true}).count(),0);
    assert.equal(await input.getAttribute('aria-invalid'),'true');
  }
  await input.fill('0.01');await click(page,'复制明细');
  assert.match(await page.evaluate(()=>window.copied),/标的额 0.01 元/);
});

for(const late of [false,true])test('eleven: clear starts a new manual evidence batch, late='+late,async t=>{
  const page=await open(t);
  await page.evaluate(async late=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs=async({files})=>({outputRelPath:'sample.pdf',totalPages:files.length,
      pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1}))});
    backend.generateEvidenceListDocx=async req=>{window.req=req;return {outputRelPath:'sample.docx'}};
    backend.runPiQuery=async()=>{
      if(late)await new Promise(r=>window.finishDraft=r);
      return {verifiedText:JSON.stringify({content:'旧批内容',purpose:'旧批目的'})};
    };
  },late);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'证据汇编与四列 Word 清单');
  const files=page.locator('label:visible').filter({hasText:/[.]pdf/i});
  await files.first().click();await click(page,'AI 起草证明目的');
  if(late)await page.waitForFunction(()=>!!window.finishDraft);
  else await page.getByText(/份证据的证明内容与证明目的起草/).first().waitFor();
  await page.getByRole('button',{name:'清空',exact:true}).last().click();
  await files.nth(1).click();
  if(late)await page.evaluate(()=>window.finishDraft());
  await click(page,'生成汇编 PDF');
  const button=page.getByRole('button',{name:'生成四列 Word 清单'});
  await button.waitFor();assert.ok(await button.isEnabled());await button.click();
  await page.waitForFunction(()=>!!window.req);
  assert.doesNotMatch(JSON.stringify(await page.evaluate(()=>window.req)),/旧批/);
});

async function prepareElevenImport(page){
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
    backend.pickAudioFile=async()=>'/mock/test.wav';
    backend.transcribeImportedAudio=()=>new Promise(resolve=>window.done=()=>resolve([
      {speakerRole:'judge',speakerLabel:'法官',text:'模拟导入笔录',time:'10:10:10'},
    ]));
  });
}
test('eleven: explicit import backs up partial history and persists after reload',async t=>{
  const page=await open(t,{[h]:[session,null]});
  await prepareElevenImport(page);await click(page,'庭审辅助');await click(page,'导入录音转写');
  await page.waitForFunction(()=>!!window.done);await page.evaluate(()=>window.done());
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines.length===2||document.body.innerText.includes('重试保存转写'),h);
  assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('clearfolio_recovery_')).map(k=>JSON.parse(localStorage[k]))),[[session,null]]);
  await refresh(page);
  assert.deepEqual((await read(page,h))[0].lines.map(l=>l.text),['请说明','模拟导入笔录']);
});

for(const mode of ['edit','quota','import','simultaneous'])test('eleven: concurrent hearing '+mode,async t=>{
  const page=await open(t);
  const other=await page.context().newPage();
  await other.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
  await other.goto(url);await other.getByTitle('手动编辑案件基本信息').waitFor();
  if(mode==='import')await prepareElevenImport(page);
  for(const tab of [page,other])await click(tab,'庭审辅助');
  const append=async(tab,text)=>{
    const input=tab.getByPlaceholder(/^也可手工补充/);
    await input.fill(text);await input.press('Enter');
    await tab.getByText(text,{exact:false}).first().waitFor();
  };
  if(mode==='quota'){
    await blockWrites(page,h);await append(page,'甲暂存');await page.waitForFunction(()=>window.failed);
  }
  if(mode==='import'){
    await click(page,'导入录音转写');await page.waitForFunction(()=>!!window.done);
  }
  if(mode==='simultaneous')await Promise.all([append(page,'甲新增'),append(other,'乙新增')]);
  else{
    await append(other,'乙新增');await other.waitForFunction(k=>localStorage[k].includes('乙新增'),h);
    if(mode==='quota')await page.evaluate(()=>window.resumeWrites());
    if(mode==='import')await page.evaluate(()=>window.done());
    else await append(page,'甲新增');
  }
  const mine=mode==='import'?'模拟导入笔录':'甲新增';
  await page.waitForFunction(([k,text])=>localStorage[k].includes(text),[h,mine],{timeout:2500});
  if(mode==='simultaneous')await page.waitForFunction(k=>localStorage[k].includes('乙新增'),h,{timeout:2500});
  await refresh(page);
  const saved=JSON.stringify(await read(page,h));
  for(const text of ['乙新增',mine,'请说明',...(mode==='quota'?['甲暂存']:[])])
    assert.equal(saved.split(text).length,2,text+' '+saved);
});

test('S01. signs, rejected rows, subtotal and clipboard agree',async t=>{
  const page=await open(t);
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'金额大写与标的汇总');
  const field=page.getByPlaceholder(/^例如：\n货款本金/);
  await field.fill('原告毛利-100元\n应收款300元\n\n被告海棠负100元\n港幣20元');
  const body=await page.locator('body').innerText();
  assert.match(body,/2 行未计入/);
  assert.match(body,/第 4 行.*被告海棠负100元.*承担/);
  assert.match(body,/第 5 行.*港幣20元.*币种/);
  assert.match(body,/贰佰元整/);
  await click(page,'复制大小写');
  await page.waitForFunction(async()=> (await navigator.clipboard.readText()).includes('200.00'));
  assert.match(await page.evaluate(()=>navigator.clipboard.readText()), /贰佰元整/);
  await field.fill('诉讼费由被上诉人王小明负100元\n上诉人结存-30元');
  assert.match(await page.locator('body').innerText(), /柒拾元整/);
});
test('S02. stale manual profile never replaces a different saved version',async t=>{
  const page=await open(t);
  await page.getByTitle('手动编辑案件基本信息').click();
  await page.getByPlaceholder(/^案号（如/).fill('本窗新编号');
  await page.evaluate(async key=>{
    const list=JSON.parse(localStorage.getItem(key)); list[0].caseNumber='另窗已保存';
    localStorage.setItem(key,JSON.stringify(list));
    const {backend}=await import('/src/lib/backend.ts');
    const original=backend.updateCaseMetadata.bind(backend);
    backend.updateCaseMetadata=async req=>{window.wrote=true;return original(req)};
  },p);
  await click(page,'保存');
  await page.waitForFunction(()=>window.wrote || document.body.innerText.includes('其他窗口'));
  assert.equal(await page.evaluate(()=>!!window.wrote),false);
  assert.equal((await read(page,p))[0].caseNumber,'另窗已保存');
  assert.equal(await page.getByPlaceholder(/^案号（如/).inputValue(),'本窗新编号');
});
test('S07. late speaker classification preserves manual identity through reload',async t=>{
  const page=await open(t,{[h]:[{...session,lines:[{...session.lines[0],clusterId:'c'}]}]});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock'});
    backend.pickAudioFile=async()=>'/mock/test.wav';
    backend.transcribeImportedAudio=()=>new Promise(resolve=>window.done=()=>resolve([
      {speakerRole:'judge',speakerLabel:'法官',text:'模拟发言',time:'10:10:10',relabelCluster:['c','法官','judge']},
    ]));
  });
  await click(page,'庭审辅助');
  await click(page,'导入录音转写');
  await page.waitForFunction(()=>!!window.done);
  await page.getByRole('button',{name:/说话人.*1/}).last().click();
  await click(page,'改身份');
  await page.locator('input:focus').fill('证人');
  await click(page,'确定');
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines[0].speaker==='证人：',h);
  await page.evaluate(()=>window.done());
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines.length===2,h);
  await refresh(page);
  const [manual,late]=(await read(page,h))[0].lines;
  assert.equal(manual.speaker,'证人：');
  assert.equal(manual.role,'other');
  assert.equal(late.role,'judge');
});
test('S01. fixed matrix audited individually in the calculator', async t=>{
  const page=await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'金额大写与标的汇总');
  const field=page.getByPlaceholder(/^例如：\n货款本金/);
  const rows=['原告','被告','上诉人','被上诉人'].flatMap(role=>[
    ...['净资产','期末结余','现金流','毛利','净利润','账户结余','结存','损益','毛利润','现金流量']
      .map(label=>[role+label+'-100元','贰佰元整']),
    ...['王小明','张三','李某某','示例公司','第2人张三']
      .map(label=>['诉讼费由'+role+label+'负100元','肆佰元整']),
  ]);
  const alternate=process.env.FOLION_QA_ORDER==='alternate';
  for(const [input,expected] of alternate?rows.reverse():rows){
    await field.fill(alternate?'应收款300元\n'+input:input+'\n应收款300元');
    const screen=await page.locator('body').innerText();
    assert.ok(screen.includes(expected)&&screen.includes('共识别 2 笔金额'),input);
  }
});

test('audit. first manual edit with no cached profile survives reload',async t=>{
  const page=await open(t,{[p]:[]});
  await manual(page,'首次保存编号');
  await click(page,'保存');
  await page.waitForFunction(k=>JSON.parse(localStorage[k])?.[0]?.caseNumber==='首次保存编号'
    || document.body.innerText.includes('其他窗口'),p,{timeout:4000});
  await refresh(page);
  assert.equal((await read(page,p))[0]?.caseNumber,'首次保存编号');
});
for(const edited of [0,1]) test('audit. removal respects a newer saved proceeding '+edited,async t=>{
  const page=await open(t,{[a]:second.id});
  await page.evaluate(([key,i])=>{
    const list=JSON.parse(localStorage[key]);
    list[i].caseNumber='另窗新编号';
    localStorage.setItem(key,JSON.stringify(list));
  },[p,edited]);
  await page.getByTitle('移除「二审」程序').click();
  await page.waitForFunction(k=>JSON.parse(localStorage[k]).length===1 ||
    document.body.innerText.includes('其他窗口'),p,{timeout:4000});
  const saved=await read(page,p);
  assert.equal(saved[edited]?.caseNumber,'另窗新编号');
  assert.equal(saved.length,edited+1);
});
test('audit. adding a proceeding does not restore a removed sibling',async t=>{
  const page=await open(t);
  await page.getByTitle(/^在本案下新增/).click();
  await page.evaluate(([k,row])=>localStorage.setItem(k,JSON.stringify([row])),[p,{...first,caseNumber:'新主程序'}]);
  await click(page,'添加程序');
  await page.waitForFunction(k=>JSON.parse(localStorage[k]).some(s=>s.stage==='执行'),p,{timeout:4000});
  assert.deepEqual((await read(page,p)).map(s=>[s.stage,s.caseNumber]),[['一审','新主程序'],['执行','']]);
});
test('audit. folder rename updates latest bindings without rolling back a sibling',async t=>{
  const page=await open(t,{[p]:[first,{...second,boundFolderRel:'6.庭审事宜/1.庭前准备'}]});
  await page.getByTitle(/^6.庭审事宜（/).first().click({button:'right'});
  await click(page,'重命名文件夹…');
  await page.getByPlaceholder('6.庭审事宜').fill('新目录');
  await page.evaluate(k=>{
    const list=JSON.parse(localStorage[k]);list[0].caseNumber='新主程序';
    localStorage.setItem(k,JSON.stringify(list));
  },p);
  await click(page,'保存新名称');
  await page.getByText(/已重命名为/).first().waitFor();
  const list=await read(page,p);
  assert.equal(list[1].boundFolderRel,'新目录/1.庭前准备');
  assert.equal(list[0].caseNumber,'新主程序');
});
test('audit. an empty cache after external removal is not a fresh case',async t=>{
  const page=await open(t,{[p]:[first]});
  await manual(page,'不得恢复');
  await page.evaluate(k=>localStorage.setItem(k,'[]'),p);
  await click(page,'保存');
  await page.getByText(/其他窗口已更改/).first().waitFor({timeout:3000});
  assert.deepEqual(await read(page,p),[]);
});
test('audit. stale AI extraction cannot start with an obsolete case number',async t=>{
  const page=await open(t);
  await page.evaluate(async key=>{
    const list=JSON.parse(localStorage[key]);list[0].caseNumber='已保存的新案号';
    localStorage.setItem(key,JSON.stringify(list));
    const {backend}=await import('/src/lib/backend.ts');
    backend.extractCaseProfileAi=async()=>{window.started=true;throw new Error('不应启动')};
  },p);
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>window.started || document.body.innerText.includes('其他窗口'),null,{timeout:3000});
  assert.equal(await page.evaluate(()=>!!window.started),false);
  assert.equal((await read(page,p))[0].caseNumber,'已保存的新案号');
});
test('audit. AI merge waits for the case writer and preserves its newer fields',async t=>{
  const page=await open(t,{[a]:second.id});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.extractCaseProfileAi=()=>new Promise(r=>window.respond=async()=>r({
      summary:(await backend.listCases(''))[0],secondary:{caseNumber:'自动案号',court:'模拟法院'}}));
  });
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>!!window.respond);
  await page.evaluate(()=>new Promise(ready=>{
    navigator.locks.request('clearfolio_profile_demo-case-1',()=>new Promise(resolve=>{
      window.unlock=resolve;ready(true);
    }));
  }));
  await page.evaluate(()=>window.respond());
  await page.waitForFunction(async key=>JSON.parse(localStorage[key])[1].court ||
    (await navigator.locks.query()).pending.some(l=>l.name==='clearfolio_profile_demo-case-1'),p,{timeout:3000});
  const during=await read(page,p);
  await page.evaluate(k=>{
    const list=JSON.parse(localStorage[k]);list[1].caseNumber='人工案号';
    localStorage.setItem(k,JSON.stringify(list));window.unlock();
  },p);
  assert.equal(during[1].court,undefined);
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[1].court==='模拟法院',p,{timeout:3000});
  assert.equal((await read(page,p))[1].caseNumber,'人工案号');
});

for (const proc of [first,second]) test('recheck. an open form preserves later untouched fields '+proc.stage,async t=>{
  const page=await open(t,{[a]:proc.id});
  await page.evaluate(async secondary=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [c]=await backend.listCases('');
    backend.extractCaseProfileAi=()=>new Promise(resolve=>{
      window.extracted=()=>resolve(secondary
        ? {summary:c,secondary:{court:'新法院',caseNumber:'自动编号'}}
        : {summary:{...c,court:'新法院',claimAmount:'850元',caseNumber:'自动编号'},secondary:null});
    });
  },proc===second);
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>!!window.extracted);
  await manual(page,'人工新案号');
  await page.evaluate(()=>window.extracted());
  await page.waitForFunction(k=>JSON.parse(localStorage[k]).some(s=>s.court==='新法院'),p);
  await click(page,'保存');
  await page.getByText(/已更新「/).first().waitFor();
  await refresh(page);
  const saved=(await read(page,p)).find(s=>s.id===proc.id);
  assert.equal(saved.caseNumber,'人工新案号');
  assert.equal(saved.court,'新法院');
  if(proc===first) {
    const summary=await page.evaluate(async()=> (await (await import('/src/lib/backend.ts')).backend.listCases(''))[0]);
    assert.equal(summary.court,'新法院');
    assert.equal(summary.claimAmount,'850元');
  }
});

test('recheck. intentional clearing survives an AI refresh in the editor',async t=>{
  const page=await open(t,{[p]:[{...first,court:'旧法院'},second]});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [c]=await backend.listCases('');
    backend.extractCaseProfileAi=()=>new Promise(resolve=>{
      window.extracted=()=>resolve({summary:{...c,court:'自动法院'},secondary:null});
    });
  });
  await page.getByTitle('由 AI 根据全案材料自动提炼/更新案件概况').click();
  await page.waitForFunction(()=>!!window.extracted);
  await manual(page,'保留人工案号');
  const court=page.getByPlaceholder('审理法院或仲裁委');
  await court.fill('');
  await page.evaluate(()=>window.extracted());
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].court==='自动法院',p);
  assert.equal(await court.inputValue(),'');
  await click(page,'保存');
  await page.getByText(/已更新「/).first().waitFor();
  await refresh(page);
  assert.equal((await read(page,p))[0].court||'','');
});

const hearingChatKey = 'clearfolio_hearing_chat_demo-case-1_proc-1';
const hearingSuggestionsKey = 'clearfolio_hearing_suggestions_demo-case-1_proc-1';
async function askHearing(page, text) {
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=async()=>({verifiedText:'模拟答复',engine:'api:mock',cites:[]});
  });
  await click(page,'庭审辅助');
  const field=page.getByPlaceholder(/^结合当前庭审笔录/);
  await field.fill(text);
  await field.press('Enter');
  await page.getByText('模拟答复',{exact:true}).first().waitFor();
}

test('S03. damaged chat and suggestions survive mount and are protected before writing',async t=>{
  const page=await open(t,{[hearingChatKey]:'{invalid-chat',[hearingSuggestionsKey]:'{invalid-suggestions'});
  await askHearing(page,'虚构问题一');
  await page.waitForFunction(key=>localStorage[key]?.includes('模拟答复'),hearingChatKey);
  const values=await page.evaluate(()=>Object.values(localStorage));
  assert.ok(values.includes('{invalid-chat'));
  assert.ok(values.includes('{invalid-suggestions'));
  assert.equal((await read(page,hearingChatKey))[0].query,'虚构问题一');
});

test('S03. two open windows preserve independently added hearing questions',async t=>{
  const firstPage=await open(t);
  const next=await firstPage.context().newPage();
  await next.goto(url);
  await next.getByTitle('手动编辑案件基本信息').waitFor();
  await askHearing(firstPage,'虚构问题甲');
  await askHearing(next,'虚构问题乙');
  await next.waitForFunction(key=>JSON.parse(localStorage[key] || '[]').some(t=>t.query==='虚构问题乙' && t.answer==='模拟答复'),hearingChatKey);
  await next.reload();
  await next.getByTitle('手动编辑案件基本信息').waitFor();
  assert.deepEqual((await read(next,hearingChatKey)).map(turn=>turn.query),['虚构问题甲','虚构问题乙']);
});

test('S01. trailing signs before notes are excluded from the displayed total',async t=>{
  const page=await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'金额大写与标的汇总');
  await page.getByPlaceholder(/^例如：\n货款本金/).fill('100元-（退款）\n200元（含税）\n- 20元');
  const text=await page.locator('body').innerText();
  assert.match(text,/1 行未计入/);
  assert.match(text,/壹佰捌拾元整/);
});

test('S03. if the recovery copy cannot be saved the damaged chat remains untouched',async t=>{
  const page=await open(t,{[hearingChatKey]:'{invalid-chat'});
  await page.evaluate(()=>{
    const original=Storage.prototype.setItem;
    Storage.prototype.setItem=function(key,value){
      if(key.startsWith('clearfolio_recovery_')) throw new DOMException('full','QuotaExceededError');
      return original.call(this,key,value);
    };
  });
  await askHearing(page,'虚构问题二');
  await page.getByText(/庭审对话未能保存/).first().waitFor();
  assert.equal(await page.evaluate(key=>localStorage[key],hearingChatKey),'{invalid-chat');
});

test('S03. one damaged entry does not hide a readable hearing answer or cause an initial write',async t=>{
  const valid={id:'t',query:'虚构问题',answer:'原答复',time:'10:00',cites:[]};
  const source=JSON.stringify([valid,null]);
  const page=await open(t,{[hearingChatKey]:source});
  await click(page,'庭审辅助');
  await page.getByText('原答复',{exact:true}).waitFor();
  assert.equal(await page.evaluate(key=>localStorage[key],hearingChatKey),source);
  await askHearing(page,'新问题');
  await page.waitForFunction(key=>localStorage[key]?.includes('模拟答复'),hearingChatKey);
  assert.deepEqual((await read(page,hearingChatKey)).map(t=>t.query),['虚构问题','新问题']);
  assert.ok(await page.evaluate(source=>Object.values(localStorage).includes(source),source));
});

test('S08. hearing toolbar fits a narrow pane with a nonempty transcript',async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1024,height:680});
  await click(page,'庭审辅助');
  const clear=page.getByTitle('清空本场笔录内容');
  await clear.waitFor();
  const widths=await clear.evaluate(b=>{
    const toolbar=b.parentElement.parentElement;
    return [toolbar.scrollWidth,toolbar.clientWidth,b.getBoundingClientRect().right,toolbar.getBoundingClientRect().right];
  });
  assert.ok(widths[0]<=widths[1] && widths[2]<=widths[3],JSON.stringify(widths));
});

test('S08. hearing clipboard rejection, success and exact text',async t=>{
  const page=await open(t);
  await click(page,'庭审辅助');
  const copy=page.getByRole('button',{name:'复制',exact:true});
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,value:{
    writeText:async text=>{window.attempted=text;throw new Error('denied')}
  }}));
  await copy.click();
  await page.waitForFunction(()=>window.attempted);
  await page.waitForFunction(()=>/复制失败|已复制本场/.test(document.body.innerText));
  assert.match(await page.locator('body').innerText(),/复制失败/);
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.written=text}});
  await copy.click();
  await page.getByText('已复制本场笔录 Markdown 文本').waitFor();
  assert.equal(await page.evaluate(()=>window.written),'- [13:41:00] **审判长：**请说明');
});

async function previewWord(page){
  const docx=require('node:child_process').execFileSync('python3',['-c',`
from io import BytesIO
from zipfile import ZipFile
import sys
b=BytesIO()
with ZipFile(b,'w') as z:
 z.writestr('[Content_Types].xml','<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
 z.writestr('_rels/.rels','<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
 z.writestr('word/document.xml','<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>虚构浮窗原文</w:t></w:r></w:p></w:body></w:document>')
sys.stdout.buffer.write(b.getvalue())`]).toString('base64');
  await page.evaluate(async data=>{
    const {backend}=await import('/src/lib/backend.ts');
    const mime='application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    backend.readFileText=async path=>({path,hasNativePreview:true});
    backend.readFileBinaryDataUrl=async path=>({path,mime,dataUrl:'data:'+mime+';base64,'+data});
  },docx);
  await click(page,'庭审辅助');
  await page.getByPlaceholder(/^快速检索本案证据/).fill('docx');
  await page.getByTitle(/docx（点击直接浮层/).click();
  const line=page.locator('.docx-original-host').getByText('虚构浮窗原文',{exact:true}).first();
  await line.waitFor();
  await line.evaluate(el=>{
    const range=document.createRange();
    range.selectNodeContents(el);
    const sel=getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
}
test('S08. floating Word annotation persists only under its source case',async t=>{
  const page=await open(t);
  await previewWord(page);
  await page.getByTitle('琥珀黄',{exact:true}).click();
  await page.waitForFunction(()=>/已保存.*标注|预览中已记录标注/.test(document.body.innerText));
  const key='clearfolio_annos_demo-case-1';
  const saved=await read(page,key);
  assert.equal(saved?.[0]?.quote,'虚构浮窗原文');
  assert.match(saved[0].filePath,/\.docx$/);
  await page.reload();
  await page.getByTitle('手动编辑案件基本信息').waitFor();
  assert.deepEqual(await read(page,key),saved);
  assert.equal(await read(page,'clearfolio_annos_demo-case-2'),null);
});

test('S08. the preview sends an excerpt to the assistant draft only',async t=>{
  const page=await open(t);
  await previewWord(page);
  await page.getByRole('button',{name:'问助手',exact:true}).click();
  await page.getByText(/已加入阅卷区助手草稿/).first().waitFor();
  await page.keyboard.press('Escape');
  await click(page,'案件处理');
  assert.ok(await page.locator('textarea:visible').evaluateAll(fields=>fields.some(f=>f.value.includes('虚构浮窗原文'))));
});

test('S08. PDF selection keeps a note until it has been submitted to the original case',async t=>{
  const page=await open(t);
  const pdf=require('node:child_process').execFileSync('python3',['-c',`
import fitz,sys
doc=fitz.open()
doc.new_page(width=400,height=520).insert_text((50,100),'Sample evidence',fontsize=14)
sys.stdout.buffer.write(doc.tobytes())`]).toString('base64');
  await page.evaluate(async data=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.readFileText=async path=>({path,hasNativePreview:true});
    backend.readFileBinaryDataUrl=async path=>({path,mime:'application/pdf',dataUrl:'data:application/pdf;base64,'+data});
  },pdf);
  await click(page,'庭审辅助');
  await page.getByPlaceholder(/^快速检索本案证据/).fill('采购框架');
  await page.getByTitle(/采购框架.*pdf（点击直接浮层/).click();
  const line=page.locator('.textLayer span').filter({hasText:'Sample evidence'}).first();
  await line.waitFor();
  await line.evaluate(el=>{
    const range=document.createRange();
    range.selectNodeContents(el);
    const sel=getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
  });
  await page.locator('[data-pdf-sel-pop]').getByText('批注',{exact:true}).click();
  const note=page.getByPlaceholder('输入批注回车…');
  await note.fill('浮窗笔记');
  await note.press('Enter');
  await page.getByText('已保存高亮标注').first().waitFor();
  const [item]=await read(page,'clearfolio_annos_demo-case-1');
  assert.equal(item.note,'浮窗笔记');
  assert.equal(item.page,1);
  assert.equal(item.quote,'Sample evidence');
  assert.ok(item.rects.length);
});

test('S08. a reading quote keeps the complete selection and the unsent draft',async t=>{
  const page=await open(t);
  const field=page.locator('textarea:visible').first();
  await field.fill('虚构的未发送问题');
  const paragraph=page.locator('[data-para-idx]').filter({hasText:'分两批供应'}).first();
  await paragraph.waitFor();
  const quote=await paragraph.evaluate(el=>{
    const text=[...el.childNodes].find(n=>n.nodeType===3 && n.textContent.includes('分两批供应'));
    const range=document.createRange();range.selectNodeContents(text);
    const sel=getSelection();sel.removeAllRanges();sel.addRange(range);
    el.dispatchEvent(new MouseEvent('mouseup',{bubbles:true}));
    return text.textContent.trim();
  });
  assert.ok(quote.length>60);
  await page.locator('[data-sel-pop]').getByText('问助手').click();
  const draft=await field.inputValue();
  assert.ok(draft.includes('虚构的未发送问题') && draft.includes(quote));
});
const readingState='clearfolio_state_demo-case-1';
const otherState='clearfolio_state_demo-case-2';
const chatState='clearfolio_pi_demo-case-1';
const draftBox=page=>page.getByPlaceholder(/提问、修订 Word/);
const emptyView={tabs:[],activeTabPath:null,splitTabPath:null,expandedFolders:[],piDraft:''};
const aiConfig={initialized:true,aiEngine:'api',aiBaseUrl:'http://127.0.0.1:1',autoAnalyzeCase:false,autoOcr:false};
test('R9. a rapid case switch preserves the last typed question',async t=>{
 const page=await open(t,{[otherState]:{...emptyView,piDraft:'乙案草稿'}});
 await page.locator('[data-para-idx]').first().waitFor();
 await draftBox(page).fill('甲案临时草稿');
 await switchCase(page,2);
 assert.equal(await draftBox(page).inputValue(),'乙案草稿');
 await switchCase(page,1);
 assert.equal(await draftBox(page).inputValue(),'甲案临时草稿');
 assert.equal((await read(page,readingState)).piDraft,'甲案临时草稿');
});
test('R9. folded folders never inherit another case expansion',async t=>{
 const page=await open(t,{[readingState]:{...emptyView,tabs:[{name:'旧文件',path:'/demo/moved',relPath:'moved',readonly:true,pinned:true}],expandedFolders:['甲案专属目录']},[otherState]:emptyView});
 await page.locator('[data-para-idx]').first().waitFor();
 await switchCase(page,2);
 await page.waitForTimeout(380);
 assert.deepEqual((await read(page,otherState)).expandedFolders,[]);
});
test('R9. a late restore does not replace a newly typed draft',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   // Delay only the incoming case's restore, not the outgoing save's version check.
   const load=backend.loadCaseUiState.bind(backend);
   backend.loadCaseUiState=async id=>{
     if(id!=='demo-case-2'||window.restoreDraft)return load(id);
     return new Promise(resolve=>{window.restoreDraft=()=>resolve({tabs:[],expandedFolders:[],piDraft:'更早的草稿'})});
   };
 });
 await switchCase(page,2);
 await page.waitForFunction(()=>!!window.restoreDraft);
 await draftBox(page).fill('新输入的草稿');
 await page.evaluate(()=>window.restoreDraft());
 await page.locator('[data-para-idx]').first().waitFor();
 assert.equal(await draftBox(page).inputValue(),'新输入的草稿');
});
test('R9. failed workspace storage keeps the draft across cases and reports failure',async t=>{
 const page=await open(t);
 await page.locator('[data-para-idx]').first().waitFor();
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.saveCaseUiState=async(_,state)=>{if(state.piDraft){window.blocked=true;throw new Error('test quota')}};
 });
 await draftBox(page).fill('写入失败保留');
 await page.waitForFunction(()=>window.blocked);
 assert.match(await page.locator('body').innerText(),/阅卷现场.*未.*保存|阅卷现场保存失败/);
 await switchCase(page,2);await switchCase(page,1);
 assert.equal(await draftBox(page).inputValue(),'写入失败保留');
});
for(const later of [false,true])test('R9. failed assistant request returns the unsent question, later='+later,async t=>{
 const page=await open(t);
 await page.locator('[data-para-idx]').first().waitFor();
 await page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  backend.runPiQuery=()=>new Promise((_,reject)=>window.rejectPi=()=>reject(new Error('模拟请求失败')));
 });
 const field=draftBox(page);await field.fill('尚未成功发送的问题');await field.press('Enter');
 await page.waitForFunction(()=>!!window.rejectPi);
 if(later)await field.fill('下一条问题');
 await page.evaluate(()=>window.rejectPi());
 await page.getByText(/模拟请求失败/).first().waitFor();
 assert.equal(await field.inputValue(),later?'下一条问题':'尚未成功发送的问题');
});
test('R9. corrupt AI citations cannot crash the view or be overwritten',async t=>{
 const data=[{id:'s',scope:'case',title:'旧记录',updatedAt:'1',entries:[{id:'u',query:'虚构问题',verifiedText:'答复',trace:'',cites:[null]}]}];
 const page=await open(t);
 const errors=[];page.on('pageerror',err=>errors.push(err.message));
 await page.evaluate(([k,v])=>localStorage.setItem(k,JSON.stringify(v)),[chatState,data]);
 await page.reload();
 await page.waitForFunction(()=>/发生渲染异常|读取历史会话异常|旧记录/.test(document.body.innerText));
 await page.waitForTimeout(220);
 assert.deepEqual(errors,[]);
 assert.match(await page.locator('body').innerText(),/读取历史会话异常/);
 assert.deepEqual(await read(page,chatState),data);
});
test('R9. two assistant windows append without losing an answer',async t=>{
 const firstPage=await open(t);
 const other=await firstPage.context().newPage();
 await other.goto(url);
 for(const page of [firstPage,other]){
   await page.locator('[data-para-idx]').first().waitFor();
   await page.evaluate(async()=>{
     const {backend}=await import('/src/lib/backend.ts');
     backend.runPiQuery=async req=>({verifiedText:'答复',trace:'本机模拟',cites:[]});
   });
 }
 await firstPage.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const save=backend.saveAiSessions.bind(backend);
   backend.saveAiSessions=async(...args)=>{
     await new Promise(resolve=>window.releaseWrite=resolve);
     return save(...args);
   };
 });
 await draftBox(firstPage).fill('甲窗问题');await draftBox(firstPage).press('Enter');
 await firstPage.waitForFunction(()=>!!window.releaseWrite);
 await draftBox(other).fill('乙窗问题');await draftBox(other).press('Enter');
 await other.waitForFunction(async key=>localStorage[key]?.includes('乙窗问题')||
    (await navigator.locks.query()).pending.some(l=>l.name.includes('demo-case-1')),chatState);
 await firstPage.evaluate(()=>window.releaseWrite());
 await firstPage.getByText('答复',{exact:true}).first().waitFor();
 await other.getByText('答复',{exact:true}).first().waitFor();
 const questions=(await read(other,chatState)).flatMap(s=>s.entries.map(e=>e.query));
 assert.deepEqual(questions.sort(),['甲窗问题','乙窗问题'].sort());
});
const dueKey='clearfolio_deadlines_v1_demo-case-1';
const dueItem={id:'test-01',title:'虚构,事项;甲',proceedingId:'proc-1',dueDate:'2028-02-29',note:'核对附件\n另行记录'};
test('R10. calendar preserves punctuation and multiline notes in a single event',async t=>{
  const page=await open(t,{[dueKey]:[dueItem]});await deadline(page);
  const download=page.waitForEvent('download');await click(page,'导出日历 .ics');
  const raw=require('node:fs').readFileSync(await (await download).path(),'utf8');
  const text=raw.replace(/\r\n /g,'');
  assert.ok(text.includes('DTSTART;VALUE=DATE:20280229'));
  assert.ok(text.includes('虚构\\,事项\\;甲'));
  assert.ok(text.includes('DESCRIPTION:核对附件\\n另行记录'));
  assert.match(text,/DTSTAMP:\d{8}T\d{6}Z/);
  assert.ok(raw.split('\r\n').every(s=>Buffer.byteLength(s)<=75));
  assert.ok(raw.endsWith('\r\n'));
});
test('R10. a non-existent saved date cannot be exported as a valid date',async t=>{
  const bad=[{...dueItem,dueDate:'2026-02-29'}];
  const page=await open(t,{[dueKey]:bad});await deadline(page);
  assert.ok(await page.getByText('导出日历 .ics',{exact:true}).isDisabled());
  assert.ok(await page.getByText('导出 LawLink JSON',{exact:true}).isDisabled());
  assert.deepEqual(await read(page,dueKey),bad);
});
for(const format of ['导出日历 .ics','导出 LawLink JSON'])test('R10. stale deadlines cannot be downloaded '+format,async t=>{
  const page=await open(t,{[dueKey]:[dueItem]});await deadline(page);
  let downloaded=false;page.on('download',()=>{downloaded=true});
  await page.evaluate(k=>localStorage.setItem(k,'[]'),dueKey);
  await click(page,format);
  await page.waitForFunction(()=>/已导出|期限记录异常或已变更/.test(document.body.innerText));
  assert.match(await page.locator('body').innerText(),/期限记录异常或已变更/);
  assert.equal(downloaded,false);
});
test('R10. invalid dates leave other valid deadlines available',async t=>{
  const bad={...dueItem,id:'bad',dueDate:'2025-02-29'};
  const page=await open(t,{[dueKey]:[bad,dueItem]});await deadline(page);
  await page.getByText(/期限日期无效/).first().waitFor();
  const download=page.waitForEvent('download');
  await click(page,'导出 LawLink JSON');
  const data=JSON.parse(require('node:fs').readFileSync(await (await download).path(),'utf8'));
  assert.deepEqual(data.deadlines,[dueItem]);
  assert.deepEqual(await read(page,dueKey),[bad,dueItem]);
});

const splitSource='3.我方证据/0.原始材料/采购框架协议及补充条款.pdf';
const splitTarget='0.程序文书（收）/(2026)沪0104民初18422号 开庭传票.pdf';
const demoRoot='~/Documents/案件管理/261201 星辰科技 vs 远航供应链 买卖合同纠纷';
const readyReader=async(page)=>page.locator('[data-para-idx]').first().waitFor();
const focusButton=page=>page.getByTitle(/^专注对照：/);
const exitRight=page=>page.getByTitle('关闭右侧对照区',{exact:true});
async function startSplit(page){
  await readyReader(page);
  await page.getByTitle(/^双独立标签组并排对照/).click();
  await exitRight(page).waitFor();
}
test('R11. Shift Backslash opens focus when the key is a pipe',async t=>{
 const page=await open(t);await readyReader(page);
 await page.evaluate(()=>window.dispatchEvent(new KeyboardEvent('keydown',{key:'|',code:'Backslash',shiftKey:true,metaKey:true,cancelable:true})));
 assert.equal(await focusButton(page).innerText(),'退出专注');
});
for(const action of ['close','lastTab','toggle','switch'])test('R11. leave focused comparison via '+action,async t=>{
 const page=await open(t);await readyReader(page);
 await focusButton(page).click();await exitRight(page).waitFor();
 assert.equal(await page.locator('[data-ai-drop-zone]').count(),0);
 if(action==='close')await exitRight(page).click();
 if(action==='lastTab')await page.getByTitle(splitTarget.split('/').pop(),{exact:true}).last().locator('button').click();
 if(action==='toggle')await page.getByTitle(/^双独立标签组并排对照/).click();
 if(action==='switch')await switchCase(page,2);
 assert.equal(await exitRight(page).count(),0);
 assert.equal(await focusButton(page).innerText(),'专注');
 assert.equal(await page.locator('[data-ai-drop-zone]').count(),1);
});
test('R11. moving a tab back to the main group removes that right tab',async t=>{
 const page=await open(t);await startSplit(page);
 await page.getByTitle('将此文档移至左侧主区').click();
 assert.equal(await exitRight(page).count(),0);
 assert.equal(await page.getByTitle(splitTarget.split('/').pop(),{exact:true}).count(),1);
});
for(const side of ['right','left'])test('R11. current document follows '+side+' selection through the actual request',async t=>{
 const page=await open(t);await startSplit(page);
 if(side==='left')await page.locator('[data-para-idx]').first().click();
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.runPiQuery=async req=>{window.requestedDoc=req.activeRelPath;return {verifiedText:'虚构核对结果',trace:'模拟',cites:[]}};
 });
 await page.getByRole('button',{name:'当前文档',exact:true}).click();
 const input=page.locator('[data-ai-drop-zone] textarea');
 await input.fill('请核对当前文件');await input.press('Enter');
 await page.waitForFunction(()=>window.requestedDoc!==undefined);
 const target=side==='right'?splitTarget:splitSource;
 assert.equal(await page.evaluate(()=>window.requestedDoc),target);
 await page.getByText('虚构核对结果',{exact:true}).first().waitFor();
 const [session]=await read(page,'clearfolio_pi_demo-case-1');
 assert.equal(session.docRelPath,target);
});
test('R11. a right-only saved view restores its comparison document',async t=>{
 const page=await open(t,{'clearfolio_state_demo-case-1':{tabs:[],activeTabPath:null,splitTabPath:demoRoot+'/'+splitTarget,piDraft:'',expandedFolders:[]}});
 await page.waitForFunction(()=>document.querySelector('[data-para-idx]')||document.querySelector('[title="关闭右侧对照区"]'));
 assert.equal(await exitRight(page).count(),1);
 assert.equal(await page.getByText('未打开文件',{exact:true}).count(),1);
 assert.equal(await page.getByTitle(splitTarget.split('/').pop(),{exact:true}).count(),1);
});
test('R11. a folder rename remaps expansion and custom order on disk',async t=>{
 const old='6.庭审事宜', child=old+'/1.庭前准备', key='clearfolio_state_demo-case-1';
 const seed={tabs:[{path:demoRoot+'/'+splitSource,name:'合同',relPath:splitSource,readonly:true,pinned:true}],activeTabPath:demoRoot+'/'+splitSource,expandedFolders:[old,child],customOrder:[old,child,old+'副本'],piDraft:''};
 const page=await open(t,{[key]:seed});await readyReader(page);
 await page.getByTitle(/^6.庭审事宜（/).first().click({button:'right'});
 await click(page,'重命名文件夹…');await page.getByPlaceholder(old).fill('新目录');
 await click(page,'保存新名称');await page.getByText(/已重命名为/).first().waitFor();
 await page.waitForTimeout(410);
 const view=await read(page,key);
 assert.deepEqual(view.expandedFolders,['新目录','新目录/1.庭前准备']);
 assert.deepEqual(view.customOrder,['新目录','新目录/1.庭前准备',old+'副本']);
});
for(const op of ['rename','move','duplicate','missing','traversal','recursive'])test('R11. demo file tree validates '+op,async t=>{
 const page=await open(t);
 const result=await page.evaluate(async op=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [{path}]=await backend.listCases('');
   const tree=await backend.readCaseTree(path);
   const owner=tree.find(f=>f.name==='3.我方证据');
   const to=tree.find(f=>f.name==='6.庭审事宜');
   const before=JSON.stringify(tree);
   if(op==='rename'||op==='move'){
     const doc=owner.children[0].children[0];
     const source=await backend.readFileText(doc.path);
     const target=op==='rename'?path+'/新父目录':to.path+'/'+owner.name;
     const action=op==='rename'?await backend.renameFile(path,owner.path,'新父目录')
                               :await backend.moveFile(path,owner.path,to.path);
     const updated=await backend.readCaseTree(path);
     const parent=op==='rename'?updated:updated.find(f=>f.path===to.path).children;
     const moved=parent.find(f=>f.path===target).children[0].children[0];
     const content=await backend.readFileText(moved.path);
     return [action===target,!updated.some(f=>f.path===owner.path),
       moved.path===target+doc.path.slice(owner.path.length),
       moved.relPath===moved.path.slice(path.length+1),
       source.content.length>0&&content.content===source.content];
   }
   let rejected=false;
   try{
     if(op==='traversal')await backend.renameFile(path,owner.path,'../越界');
     if(op==='recursive')await backend.moveFile(path,owner.path,owner.children[0].path);
     if(op==='duplicate')await backend.createCaseFolder(path,null,to.name);
     if(op==='missing')await backend.createCaseFolder(path,'不存在的目录','新子目录');
   } catch { rejected=true }
   return [rejected,before===JSON.stringify(await backend.readCaseTree(path))];
 },op);
 assert.deepEqual(result,op==='rename'||op==='move'?[true,true,true,true,true]:[true,true]);
});

test('R11. hearing append waits for a previous window write to become visible',async t=>{
  const page=await open(t), other=await page.context().newPage();
  await other.goto(url);
  await other.getByTitle('手动编辑案件基本信息').waitFor();
  for (const tab of [page,other]) await click(tab,'庭审辅助');
  const append=async(tab,text)=>{
    const field=tab.getByPlaceholder(/^也可手工补充/);
    await field.fill(text);await field.press('Enter');
  };
  const original=await page.evaluate(k=>localStorage[k],h);
  await append(page,'甲方同步发言');
  await page.waitForFunction(k=>localStorage[k].includes('甲方同步发言'),h);
  await other.waitForFunction(k=>localStorage[k].includes('甲方同步发言'),h);
  await other.evaluate(([key,old])=>{
    const get=Storage.prototype.getItem;
    let delayed=true;
    Storage.prototype.getItem=function(k){
      if(k===key && delayed){
        if(!window.staleRead){
          window.staleRead=true;
          setTimeout(()=>{
            delayed=false;
            dispatchEvent(new StorageEvent('storage',{key,oldValue:old,newValue:get.call(this,key),storageArea:this}));
          },40);
        }
        return old;
      }
      return get.call(this,k);
    };
  },[h,original]);
  await append(other,'乙方同步发言');
  await other.waitForFunction(k=>window.staleRead && localStorage[k].includes('乙方同步发言'),h);
  await page.waitForFunction(k=>localStorage[k].includes('乙方同步发言'),h);
  const lines=(await read(page,h))[0].lines.map(l=>l.text);
  assert.deepEqual(lines,['请说明','甲方同步发言','乙方同步发言']);
});
test('R11. demo creation respects nested folders and rejects duplicate case names',async t=>{
 const page=await open(t);
 const result=await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const req={rootDir:'/demo',name:'虚构新案',stage:'一审',role:'原告',folders:['文书','文书/往来','1.我方诉辩文件/0.定稿提交']};
   const c=await backend.createCase(req);
   const tree=await backend.readCaseTree(c.path);
   const rejected=await backend.createCase(req).then(()=>false,()=>true);
   return [tree.find(n=>n.name==='文书')?.children[0]?.name,tree.find(n=>n.name==='1.我方诉辩文件')?.children[0]?.readonly,rejected];
 });
 assert.deepEqual(result,['往来',false,true]);
});
test('R11. duplicate demo imports preserve the first preview and do not create a double slash',async t=>{
 const page=await open(t);
 const result=await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [{path}]=await backend.listCases('');
   await backend.importIntoExistingCase(['/demo/甲/模拟.txt','/demo/乙/模拟.txt'],path,null);
   const files=(await backend.readCaseTree(path)).filter(n=>n.kind==='file'&&n.name.includes('模拟'));
   return Promise.all(files.map(async n=>[n.relPath,n.path===path+'/'+n.name,(await backend.readFileText(n.path)).content]));
 });
 assert.equal(result.length,2);
 assert.notEqual(result[0][0],result[1][0]);
 assert.ok(result.every(([rel,ok])=>ok&&!rel.startsWith('/')));
 assert.match(result[0][2],/甲/);assert.match(result[1][2],/乙/);
});
test('R11. document badge recognizes draft and finalized labels without false positives',async t=>{
 const page=await open(t);
 const kinds=await page.evaluate(async()=>{
   const {detectVersionBadge}=await import('/src/lib/templates.ts');
   return ['analysis.docx','system.pdf','起诉状定稿.docx','提交版.pdf','答辩状工作稿.docx','草稿.md'].map(n=>detectVersionBadge(n).kind);
 });
 assert.deepEqual(kinds,['orig','orig','final','final','draft','draft']);
});
test('R11. demo quota failure cannot claim a created folder or leave a phantom node',async t=>{
 const page=await open(t);
 const result=await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [{path}]=await backend.listCases('');
   const before=JSON.stringify(await backend.readCaseTree(path));
   const save=Storage.prototype.setItem;
   Storage.prototype.setItem=function(k,v){
     if(k==='clearfolio_demo_cases_v1')throw new DOMException('quota','QuotaExceededError');
     return save.call(this,k,v);
   };
   const failed=await backend.createCaseFolder(path,null,'未能写入').then(()=>false,()=>true);
   return [failed,JSON.stringify(await backend.readCaseTree(path))===before];
 });
 assert.deepEqual(result,[true,true]);
});
test('R11. duplicate demo Word outputs return different files and preserve both versions',async t=>{
 const page=await open(t);
 const result=await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [{path}]=await backend.listCases('');
   const one=await backend.exportWordDraftToCase(path,'虚构文稿','第一版');
   const two=await backend.exportWordDraftToCase(path,'虚构文稿','第二版');
   return [one.path!==two.path,(await backend.readFileText(one.path)).content,(await backend.readFileText(two.path)).content,two.path===path+'/'+two.relPath];
 });
 assert.deepEqual(result,[true,'第一版','第二版',true]);
});

test('R11. compare exit preserves a previously hidden assistant',async t=>{
 const page=await open(t);await readyReader(page);
 await page.keyboard.press('Meta+3');
 await page.locator('[data-ai-drop-zone]').waitFor({state:'hidden'});
 await focusButton(page).click();await exitRight(page).click();
 assert.equal(await focusButton(page).innerText(),'专注');
 assert.equal(await page.locator('[data-ai-drop-zone]').count(),0);
 await page.getByTitle(/^6.庭审事宜（/).first().waitFor();
});
test('R11. same names with different paths preserve the correct document in each session',async t=>{
 const page=await open(t);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [{path}]=await backend.listCases('');
   const tabs=['甲','乙'].map(dir=>backend.addDemoFile(path,dir,'同名.txt',dir+'文件').path);
   localStorage.setItem('clearfolio_state_demo-case-1',JSON.stringify({
     tabs:[{path:tabs[0],name:'同名.txt',relPath:'甲/同名.txt',readonly:false,pinned:true}],
     activeTabPath:tabs[0],splitTabPath:tabs[1],expandedFolders:[],piDraft:''
   }));
 });
 await page.reload();await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.runPiQuery=async req=>({verifiedText:'答复-'+req.activeRelPath,trace:'本机模拟',cites:[]});
 });
 await click(page,'当前文档');
 for(const [dir,query] of [['乙','查右文'],['甲','查左文']]){
   if(dir==='乙')await page.getByText('乙文件',{exact:true}).first().click();
   else await page.locator('[data-para-idx]').first().click();
   const field=page.locator('[data-ai-drop-zone] textarea');
   await field.fill(query);await field.press('Enter');
   await page.getByText('答复-'+dir+'/同名.txt',{exact:true}).first().waitFor();
 }
 assert.deepEqual((await read(page,chatState)).map(s=>[s.docRelPath,s.entries.map(e=>e.query)]),
   [['甲/同名.txt',['查左文']],['乙/同名.txt',['查右文']]]);
});

const openSearch=async page=>{
  await page.keyboard.press('Meta+Shift+f');
  await page.getByPlaceholder(/全卷中检索关键词/).waitFor();
};
for(const area of ['case','all','knowledge'])test('R12. distinguish a failed index read from no match in '+area,async t=>{
 const page=await open(t);
 await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.searchCaseKnowledge=backend.searchAllCasesKnowledge=async()=>{window.hasSearched=true;throw new Error('模拟索引损坏')};
 });
 if(area==='knowledge'){
   await page.getByRole('button',{name:/Markdown.*份/}).last().click();
   await page.getByPlaceholder(/在全案 Markdown 镜像/).fill('虚构标记');
 }else{
   await openSearch(page);
   if(area==='all')await click(page,'全部案件');
   await page.getByPlaceholder(/检索（支持空格|全卷中检索关键词/).fill('虚构标记');
 }
 await page.waitForFunction(()=>window.hasSearched);
 await page.waitForFunction(()=>/检索失败|未检索到匹配段落|未在.*找到匹配项/.test(document.body.innerText));
 const text=await page.locator('body').innerText();
 assert.match(text,/检索失败/);
 assert.doesNotMatch(text,/未检索到匹配段落|未在.*找到匹配项/);
});
test('R12. missing original gets explicit feedback on a case hit',async t=>{
 const page=await open(t);await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.searchCaseKnowledge=async()=>[{fileName:'虚构旧名.txt',relPath:'旧目录/虚构旧名.txt',paraIndex:0,snippet:'已移动的虚构文件'}];
 });
 await openSearch(page);
 await page.getByPlaceholder(/全卷中检索关键词/).fill('虚构文件');
 await page.getByRole('button',{name:/已移动的虚构文件/}).click();
 assert.match(await page.locator('body').innerText(),/原文件已移动或不在本案目录中/);
});
for(const side of ['right','left'])test('R12. in-document search follows '+side+' panel without replacing its peer',async t=>{
 const page=await open(t);await startSplit(page);
 await page.getByText(/应到处所/).last().waitFor();
 if(side==='left')await page.locator('[data-para-idx]').first().click();
 await page.keyboard.press('Meta+f');
 const field=page.getByPlaceholder('文内搜索…');
 const term=side==='left'?'工业智能传感模组':'第三法庭';
 await field.fill(term);
 await field.press('Enter');
 assert.match(await field.locator('..').innerText(),/1\/1/);
 assert.equal(await page.getByText(/应到处所/).count(),1);
 assert.equal(await page.locator('.para-located').filter({hasText:term}).count(),1);
});
test('R12. find next advances from first result and clears obsolete highlights',async t=>{
 const page=await open(t);await readyReader(page);await page.keyboard.press('Meta+f');
 const field=page.getByPlaceholder('文内搜索…');
 await field.fill('第四条');
 await page.locator('#cf-para-2.para-located').waitFor();
 await field.press('Enter');
 assert.match(await field.locator('..').innerText(),/2\/2/);
 assert.equal(await page.locator('#cf-para-3.para-located').count(),1);
 assert.equal(await page.locator('.para-located').count(),1);
 await field.fill('不存在的段落');
 assert.equal(await page.locator('.para-located').count(),0);
});
test('R12. full case jump to a paragraph in the right pane',async t=>{
 const page=await open(t);await startSplit(page);
 await openSearch(page);
 await page.getByPlaceholder(/全卷中检索关键词/).fill('第三法庭');
 await page.getByRole('button',{name:/第三法庭/}).last().click();
 assert.equal(await page.locator('.para-located').filter({hasText:'第三法庭'}).count(),1);
});
for(const kind of ['multi','long','scope','all','many','file','exact'])test('R12. demo search '+kind,async t=>{
 const page=await open(t);await readyReader(page);
 const result=await page.evaluate(async kind=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [one,two]=await backend.listCases('');
   if(kind==='file') {
     const n=backend.addDemoFile(one.path,'文书','模拟..交付.txt','测试名');
     return n.name;
   }
   if(kind==='scope'){
     const path=one.path+'追加';
     const c=await backend.createCase({rootDir:path.slice(0,path.lastIndexOf('/')),name:path.split('/').at(-1),folders:[],role:'申请人',stage:'一审'});
     backend.addDemoFile(c.path,'文书','甲.txt','仅限另案材料');
     return (await backend.searchCaseKnowledge(one.id,one.path,'仅限另案材料')).length;
   }
   if(kind==='all')return (await backend.searchAllCasesKnowledge([one,two],'股权回购')).map(x=>x.caseId);
   const marker='核对标记';
   const data=kind==='many'?Array.from({length:41},(_,i)=>marker+i).join('\n\n'):kind==='long'?'甲'.repeat(250)+marker:marker+' 收件 测试';
   backend.addDemoFile(one.path,'文书','虚构.txt',data);
   const hits=await backend.searchCaseKnowledge(one.id,one.path,kind==='multi'?marker+' 测试':marker);
   return kind==='long'?hits[0]?.snippet:hits.length;
 },kind);
 if(kind==='long')assert.match(result,/核对标记/);
 else if(kind==='scope')assert.equal(result,0);
 else if(kind==='all')assert.ok(result.length>0&&result.every(x=>x==='demo-case-2'));
 else if(kind==='file')assert.equal(result,'模拟..交付.txt');
 else assert.equal(result,kind==='many'?41:1);
});
test('R12. partial cross-case results identify unsearched cases and keep valid hits',async t=>{
 const page=await open(t);await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   backend.searchAllCasesKnowledge=async(_,q,coverage)=>{
     coverage?.({unreadable:1,missing:2});
     return [{caseId:'demo-case-1',caseName:'虚构甲案',fileName:'虚构.txt',relPath:'虚构.txt',paraIndex:0,snippet:'仍可查阅的命中'}];
   };
 });
 await openSearch(page);await click(page,'全部案件');
 await page.getByPlaceholder(/在全部已关联案件中/).fill('仍可查阅');
 await page.getByRole('button',{name:/仍可查阅的命中/}).waitFor();
 assert.match(await page.locator('body').innerText(),/1 个案件索引读取失败.*2 个案件尚未建立索引/);
});
test('R12. a markdown heading omitted by indexing does not shift the source highlight',async t=>{
 const page=await open(t);await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const actual=backend.readFileText.bind(backend);
   backend.readFileText=async path=>({...await actual(path),hasNativePreview:false,content:'# 文件标题\n\n首段\n\n应定位的第二段'});
   backend.searchCaseKnowledge=async()=>[{fileName:'虚构.txt',relPath:'1.我方诉辩文件/民事起诉状（定稿提交版）.docx',paraIndex:1,snippet:'应定位的第二段'}];
 });
 await openSearch(page);await page.getByPlaceholder(/全卷中检索关键词/).fill('应定位');
 await page.getByRole('button',{name:/应定位的第二段/}).click();
 await page.locator('.para-located').first().waitFor();
 assert.match(await page.locator('.para-located').first().innerText(),/应定位的第二段/);
});

for(const mode of ['none','other-document','same-document','timeline'])test('R12. demo assistant cites only actual hits '+mode,async t=>{
 const page=await open(t);await readyReader(page);
 const res=await page.evaluate(async({mode,path})=>{
   const {backend}=await import('/src/lib/backend.ts');
   const [one,two]=await backend.listCases('');
   const c=mode==='none'||mode==='timeline'?two:one;
   return backend.runPiQuery({caseId:c.id,casePath:c.path,query:mode==='none'?'虚构无匹配XYZ':mode==='timeline'?'梳理全案时间线':'第三法庭',
     scope:c===two?'case':'doc',activeRelPath:c===two?null:path,allowPiCli:false});
 },{mode,path:mode==='other-document'?splitSource:splitTarget});
 if(mode==='same-document')assert.deepEqual(res.cites.map(c=>c.relPath),[splitTarget]);
 else if(mode!=='timeline')assert.deepEqual(res.cites,[]);
 assert.doesNotMatch(res.verifiedText,/128 万元|签署框架协议|货物交付签收/);
});

test('R12. a successful cross-case jump opens the matching file and paragraph',async t=>{
 const page=await open(t);await readyReader(page);
 await openSearch(page);await click(page,'全部案件');
 await page.getByPlaceholder(/在全部已关联案件中/).fill('投资方 创始股东');
 await page.getByRole('button',{name:/景和资本.*股权回购/}).filter({hasText:'投资方'}).first().click();
 await page.locator('.para-located').filter({hasText:'投资方'}).waitFor();
 assert.equal(await page.locator('[data-para-idx]').filter({hasText:'工业智能传感模组'}).count(),0);
});
test('R12. ordinary zero matches are distinct from an index read failure',async t=>{
 const page=await open(t);await readyReader(page);await openSearch(page);
 await page.getByPlaceholder(/全卷中检索关键词/).fill('虚构零命中6732');
 await page.getByText(/未在当前案件的已索引材料中找到匹配项/).waitFor();
 assert.doesNotMatch(await page.locator('body').innerText(),/检索失败/);
});
test('R12. an older failed search never replaces a newer success',async t=>{
 const page=await open(t);await readyReader(page);
 await page.evaluate(async()=>{
   const {backend}=await import('/src/lib/backend.ts');
   const original=backend.searchCaseKnowledge.bind(backend);
   backend.searchCaseKnowledge=async(...args)=>args[2]==='延迟'
     ? new Promise((_,reject)=>window.failSearch=()=>reject(new Error('模拟旧查询失败'))) : original(...args);
 });
 await openSearch(page);const field=page.getByPlaceholder(/全卷中检索关键词/);
 await field.fill('延迟');await page.waitForFunction(()=>!!window.failSearch);
 await field.fill('第三法庭');await page.getByRole('button',{name:/第三法庭/}).last().waitFor();
 await page.evaluate(()=>window.failSearch());
 assert.doesNotMatch(await page.locator('body').innerText(),/检索失败/);
 assert.equal(await page.getByRole('button',{name:/第三法庭/}).count(),1);
});

for(const side of ['left','right'])test('R12. Word search without page numbers uses a reversible text location '+side,async t=>{
 const page=await open(t);await readyReader(page);
 if(side==='right')await startSplit(page);
 const pdf=require('node:child_process').execFileSync('python3',['-c',`
import fitz,sys
doc=fitz.open()
doc.new_page(width=400,height=520).insert_text((50,100),'Visible document',fontsize=14)
sys.stdout.buffer.write(doc.tobytes())`]).toString('base64');
 await page.evaluate(async data=>{
   const {backend}=await import('/src/lib/backend.ts');
   const read=backend.readFileText.bind(backend);
   backend.readFileText=async path=>({...await read(path),hasNativePreview:true,content:'一段虚构正文\n\n文内定位标记'});
   backend.readFileBinaryDataUrl=async path=>({path,mime:'application/pdf',dataUrl:'data:application/pdf;base64,'+data});
   backend.searchCaseKnowledge=async()=>[{fileName:'虚构.docx',relPath:'1.我方诉辩文件/民事起诉状（定稿提交版）.docx',paraIndex:1,snippet:'文内定位标记'}];
 },pdf);
 await openSearch(page);await page.getByPlaceholder(/全卷中检索关键词/).fill('文内定位标记');
 await page.getByRole('button',{name:/文内定位标记/}).first().click();
 await page.waitForFunction(()=>document.querySelector('.para-located')||document.querySelector('[data-pdf-page]'));
 await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
 assert.equal(await page.locator('.para-located').filter({hasText:'文内定位标记'}).count(),1);
 await page.getByRole('button',{name:'返回原件',exact:true}).click();
 await page.locator('[data-pdf-page]').first().waitFor();
});

async function revisionReader(t, delayed=false) {
  const page=await open(t,{clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'offline',
    autoAnalyzeCase:false,autoOcr:false,redlineAuthor:'模拟审阅者'}});
  await readyReader(page);
  await page.evaluate(async wait=>{
    const {backend}=await import('/src/lib/backend.ts');
    const relPath='1.我方诉辩文件/民事起诉状（定稿提交版）.docx';
    backend.searchCaseKnowledge=async()=>[{fileName:'虚构.docx',relPath,paraIndex:0,snippet:'提交日期'}];
    window.readCount=0;
    backend.readDocxForRedline=async()=>{
      const n=++window.readCount;
      if(wait&&n===1)await new Promise(resolve=>window.releaseRead=resolve);
      return [{index:2,text:'模拟正文',sourceVersion:'revision-'+n}];
    };
    backend.applyDocxRedlineEdits=async(path,edits,owner,version)=>{
      window.savedRevision={path,edits,owner,version};
      throw Error('文件已变更，未写入修订');
    };
  },delayed);
  await openSearch(page);
  await page.getByPlaceholder(/全卷中检索关键词/).fill('提交日期');
  await page.getByRole('button',{name:/提交日期/}).first().click();
  const button=page.getByRole('button',{name:'修订 Word',exact:true});
  await button.click();
  return {page,button};
}

test('R14. manual Word editing displays the configured author',async t=>{
  const {page}=await revisionReader(t);
  await page.getByText('Word 原位真修订模式').waitFor();
  assert.match(await page.locator('body').innerText(),/作者：模拟审阅者/);
});

test('R14. a failed Word save preserves text and identifies the read version',async t=>{
  const {page}=await revisionReader(t);
  const field=page.locator('textarea').filter({hasText:'模拟正文'});
  await field.fill('第一行\n第二行');
  await page.getByRole('button',{name:/保存真修订/}).click();
  await page.getByText(/文件已变更，未写入修订/).first().waitFor();
  const saved=await page.evaluate(()=>window.savedRevision);
  assert.match(saved.path,/民事起诉状（定稿提交版）\.docx$/);
  assert.deepEqual(saved.edits,[{index:2,newText:'第一行\n第二行'}]);
  assert.equal(await page.locator('textarea').filter({hasText:'第一行'}).inputValue(),'第一行\n第二行');
  assert.equal(saved.version,'revision-1');
});

test('R14. a second click cannot start another Word load over the first',async t=>{
  const {page,button}=await revisionReader(t,true);
  await page.waitForFunction(()=>!!window.releaseRead);
  await button.evaluate(el=>el.click());
  const count=await page.evaluate(()=>{window.releaseRead();return window.readCount});
  await page.getByText('Word 原位真修订模式').waitFor();
  assert.equal(count,1);
});

test('R14. revision counts and paragraph numbers use tabular digits at minimum width',async t=>{
  const {page}=await revisionReader(t);
  await page.setViewportSize({width:1024,height:680});
  const save=page.getByRole('button',{name:/保存真修订/});
  const num=page.getByText('第 3 段',{exact:true}).first();
  for (const label of [save, num]) {
    assert.match(await label.evaluate(el=>getComputedStyle(el).fontVariantNumeric),/tabular-nums/);
  }
  assert.equal(await save.evaluate(el=>{
    const bar=el.parentElement.parentElement;
    return bar.scrollWidth===bar.clientWidth && document.documentElement.scrollWidth===1024;
  }),true);
});

test('R14. line breaks in a short revision do not hide earlier lines',async t=>{
  const {page}=await revisionReader(t);
  const field=page.locator('textarea').filter({hasText:'模拟正文'});
  await field.fill('甲\n乙\n丙');
  const size=await page.locator('textarea').filter({hasText:'丙'}).first()
    .evaluate(e=>({visible:e.clientHeight,total:e.scrollHeight}));
  assert.ok(size.total<=size.visible+1,JSON.stringify(size));
});

test('Beta. only proceeding metadata reaches the assistant even with legacy table storage',async t=>{
  const seed=structuredClone(table);
  seed.sheets[0].selectedRelPaths=[splitSource];
  seed.sheets[0].rows[0].relPath=splitSource;
  const page=await open(t,{[tableKey]:seed});
  await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=async req=>{
      window.q15=req;
      return {verifiedText:'已收到模拟问题',trace:'演示',cites:[]};
    };
  });
  await draftBox(page).fill('请核对金额');
  await draftBox(page).press('Enter');
  await page.waitForFunction(()=>!!window.q15);
  const req=await page.evaluate(()=>window.q15);
  assert.equal(req.query,'请核对金额');
  assert.doesNotMatch(req.contextPrefix,/2025年2月1日|已移除示例/);
  assert.match(req.contextPrefix,/甲编号/);
  assert.deepEqual(await read(page,tableKey),seed);
});

const openDedup = async page=>{
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'案卷 SHA-256 指纹查重');
};
const startDedup = page=>page.getByRole('button',{name:'开始全案查重',exact:true});
async function dedupFixture(t,mode='success'){
  const page=await open(t,mode==='closed'?{clearfolio_closed_cases_v1:['demo-case-1']}:{});
  await readyReader(page);
  await page.evaluate(async mode=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.requests=[];window.scans=0;
    backend.scanCaseDuplicates=async root=>{
      const files=['3.我方证据/0.原始材料/样本甲.pdf','模拟工作稿/副本乙.pdf'].map((relPath,i)=>({
        name:relPath.split('/').pop(),relPath,path:root+'/'+relPath,readonly:i===0
      }));
      const groups=[{hash:'a'.repeat(64),sizeBytes:78,files}];
      const n=++window.scans;
      if(mode==='late'&&n===1)await new Promise(r=>window.finishDup=r);
      if(mode==='failure'&&n===2)throw new Error('模拟读取失败');
      return n===1?groups:[];
    };
    // Both endpoints are inert spies. No system Trash call in this suite.
    backend.trashCaseItem=async(...args)=>window.requests.push(['generic',...args]);
    backend.trashDuplicate=async(...args)=>{
      window.requests.push(['verified',...args]);
      if(mode==='changed')throw new Error('副本已变化，请重新查重');
    };
  },mode);
  await openDedup(page);
  await startDedup(page).click();
  if(mode==='late')await page.waitForFunction(()=>!!window.finishDup);
  else await page.getByText(/副本乙.pdf/).first().waitFor();
  return page;
}

test('R16. failed rescan cannot leave actionable results',async t=>{
  const page=await dedupFixture(t,'failure');
  await startDedup(page).click();
  await page.waitForFunction(()=>window.scans===2);
  await startDedup(page).waitFor();
  assert.equal(await page.getByRole('button',{name:'移入废纸篓',exact:true}).count(),0);
  assert.match(await page.locator('body').innerText(),/模拟读取失败/);
});

for(const mode of ['late','success'])test('R16. leaving a duplicate scan invalidates '+mode,async t=>{
  const page=await dedupFixture(t,mode);
  await page.keyboard.press('Escape');
  await startDedup(page).waitFor({state:'hidden'});
  if(mode==='late')await page.evaluate(()=>window.finishDup());
  await openDedup(page);
  await startDedup(page).waitFor();
  assert.equal(await page.getByRole('button',{name:/副本乙.pdf/}).count(),0);
});

test('R16. legacy case and original flags cannot prevent removal',async t=>{
  const page=await dedupFixture(t,'closed');
  assert.equal(await page.locator('button:enabled').filter({hasText:'移入废纸篓'}).count(),2);
});

test('R16. review both copies before moving one, cancellation is inert',async t=>{
  const page=await dedupFixture(t);
  const actions=page.getByRole('button',{name:'移入废纸篓',exact:true});
  assert.equal(await actions.count(),2);
  const trash=actions.last();
  await trash.click();
  assert.deepEqual(await page.evaluate(()=>window.requests),[]);
  const dialog=page.getByRole('alertdialog');
  assert.match(await dialog.innerText(),/副本乙.pdf/);
  assert.match(await dialog.innerText(),/样本甲.pdf/);
  await dialog.getByRole('button',{name:'取消',exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.requests),[]);
  await trash.click();
  await page.keyboard.press('Escape');
  await dialog.waitFor({state:'hidden'});
  assert.ok(await trash.isVisible());
  assert.deepEqual(await page.evaluate(()=>window.requests),[]);
});

test('R16. the browser preview cannot claim a full case fingerprint scan',async t=>{
  const page=await open(t);await readyReader(page);
  await openDedup(page);await startDedup(page).click();
  await startDedup(page).waitFor();
  assert.match(await page.locator('body').innerText(),/查重仅在桌面端|请在桌面端查重/);
  assert.doesNotMatch(await page.locator('body').innerText(),/未发现.*重复/);
});

for(const mode of ['changed','success'])test('R16. confirmed duplicate recheck '+mode,async t=>{
  const page=await dedupFixture(t,mode);
  await page.getByRole('button',{name:'移入废纸篓',exact:true}).last().click();
  const dialog=page.getByRole('alertdialog');
  assert.ok(await dialog.getByText('取消',{exact:true}).evaluate(b=>b===document.activeElement));
  await dialog.getByText('确认移入废纸篓',{exact:true}).click();
  if(mode==='changed')await page.getByText(/副本已变化/).waitFor();
  else await page.waitForFunction(()=>window.scans===2);
  const requests=await page.evaluate(()=>window.requests);
  assert.equal(requests.length,1);
  assert.equal(requests[0][0],'verified');
  assert.deepEqual(requests[0].slice(2),['模拟工作稿/副本乙.pdf','3.我方证据/0.原始材料/样本甲.pdf','a'.repeat(64),78]);
  assert.equal(await page.getByRole('button',{name:'移入废纸篓',exact:true}).count(),0);
});

test('R16. legal text comparison keeps the entire changed character',async t=>{
  const page=await open(t);await readyReader(page);
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'法律文本差异比对');
  await page.getByPlaceholder(/粘贴原版合同条款/).fill('甲𠮷，10000.00元');
  await page.getByPlaceholder(/粘贴对比版本文本/).fill('甲𠮶，10001.00元');
  assert.deepEqual(await page.locator('del').allTextContents(),['𠮷','0']);
  assert.deepEqual(await page.locator('ins').allTextContents(),['𠮶','1']);
});

const r18Focus=async page=>{
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
};
const r18CaseFiles=async page=>page.evaluate(async()=>{
  const {backend}=await import('/src/lib/backend.ts');
  const [owner]=await backend.listCases('');
  const tree=await backend.readCaseTree(owner.path);
  const flat=nodes=>nodes.flatMap(n=>n.kind==='file'?[n]:flat(n.children||[]));
  const original=flat(tree).find(n=>n.name.includes('采购框架协议'));
  window.revTree=tree;window.revFile=original;
  backend.readCaseTree=async()=>structuredClone(window.revTree);
});
test('R18. closing a stale version while a new preview is pending',async t=>{
  const page=await open(t);await readyReader(page);await r18CaseFiles(page);
  const previous=await page.locator('[data-para-idx]').first().innerText();
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const original=backend.readFileText.bind(backend);
    window.revFile.modifiedMs=7878;
    backend.readFileText=async path=>{
      const data=await original(path);
      await new Promise(r=>window.allowPreview=r);
      return {...data,content:'已重读模拟新文本'};
    };
  });
  await r18Focus(page);await page.waitForFunction(()=>!!window.allowPreview);
  const during=await page.locator('body').innerText();
  await page.evaluate(()=>window.allowPreview());
  await page.getByText('已重读模拟新文本',{exact:false}).first().waitFor();
  assert.ok(!during.includes(previous));
});

test('R18. an explicitly requested directory refresh reports errors and keeps the previous tree',async t=>{
  const page=await open(t);await readyReader(page);await click(page,'庭审辅助');
  const scan=page.getByTitle(/^立即重新扫描案件文件夹/);
  await scan.waitFor();
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.readCaseTree=async()=>{window.attempt=true;throw Error('虚构目录不可读')};
  });
  await scan.click();await page.waitForFunction(()=>window.attempt);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const screen=await page.locator('body').innerText();
  assert.match(screen,/虚构目录不可读/);
  await page.getByPlaceholder(/^快速检索本案证据/).fill('采购框架');
  assert.match(await page.locator('body').innerText(),/采购框架协议/);
});

test('R18. a recovered folder resumes initial tab and draft restoration',async t=>{
  const page=await open(t,{[otherState]:{...emptyView,piDraft:'模拟乙案已保存提问'}});
  await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const readTree=backend.readCaseTree.bind(backend);
    window.folderUnavailable=true;
    backend.readCaseTree=async path=>{
      if(window.folderUnavailable&&path.includes('景和资本')){
        window.missedFolder=true;
        throw Error('模拟首次挂载失败');
      }
      const tree=await readTree(path);
      if(path.includes('景和资本'))window.treeAvailable=true;
      return tree;
    };
  });
  await switchCase(page,2);await page.waitForFunction(()=>window.missedFolder);
  await page.evaluate(()=>window.folderUnavailable=false);
  await r18Focus(page);await page.waitForFunction(()=>window.treeAvailable);
  await page.getByText('3.我方证据',{exact:true}).first().waitFor();
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await draftBox(page).inputValue(),'模拟乙案已保存提问');
  assert.ok(await page.locator('[data-para-idx]').count()>0);
});

test('R18. a focus event requests one tree and cannot starve a slow refresh',async t=>{
  const page=await open(t);await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const original=backend.readCaseTree.bind(backend);
    window.calls=0;
    const wait=new Promise(r=>window.resumeTree=r);
    backend.readCaseTree=async path=>{window.calls++;await wait;return original(path)};
    window.dispatchEvent(new Event('focus'));window.dispatchEvent(new Event('focus'));
  });
  const count=await page.evaluate(()=>{window.resumeTree();return window.calls});
  assert.equal(count,1);
});

test('R18. a newer case tree supersedes a pending tab restore',async t=>{
  const page=await open(t);await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const load=backend.loadCaseUiState.bind(backend);
    const read=backend.readCaseTree.bind(backend);
    backend.loadCaseUiState=async id=>{
      if(id==='demo-case-2'&&!window.finishRestore)await new Promise(r=>window.finishRestore=r);
      return load(id);
    };
    backend.readCaseTree=async path=>{
      const tree=await read(path);
      if(window.changed&&path.includes('景和资本')) {
        const f=tree.flatMap(n=>n.children).find(n=>n.kind==='file');
        const model={...f,id:'新文件.txt',path:path+'/新文件.txt',relPath:'新文件.txt',name:'新文件.txt',kind:'file',children:[],size:41,ext:'txt',readonly:false};
        return [model];
      }
      return tree;
    };
    const text=backend.readFileText.bind(backend);
    backend.readFileText=async path=>path.endsWith('/新文件.txt')?
      {path,ext:'txt',name:'新文件.txt',isText:true,content:'虚构新版本',hasNativePreview:false}:text(path);
  });
  await switchCase(page,2);await page.waitForFunction(()=>!!window.finishRestore);
  await page.evaluate(()=>window.changed=true);
  await r18Focus(page);await page.getByText('新文件.txt',{exact:true}).first().waitFor();
  await page.evaluate(()=>window.finishRestore());
  await page.locator('[data-para-idx]').first().waitFor();
  assert.match(await page.locator('[data-para-idx]').first().innerText(),/虚构新版本/);
});

test('R18. refreshing a Word source preserves the current unsaved correction',async t=>{
  const {page}=await revisionReader(t);
  await r18CaseFiles(page);
  const field=page.locator('textarea').filter({hasText:'模拟正文'});
  await field.fill('保留未提交的订正');
  await page.evaluate(async()=>{
    const lookup=nodes=>nodes.flatMap(n=>n.kind==='file'?[n]:lookup(n.children||[]));
    lookup(window.revTree).find(n=>n.name.endsWith('.docx')).modifiedMs=918;
    const {backend}=await import('/src/lib/backend.ts');
    const original=backend.readFileText.bind(backend);
    backend.readFileText=async path=>{
      const data=await original(path);
      window.updatedText=true;
      return {...data,content:'新原件正文'};
    };
  });
  await r18Focus(page);await page.waitForFunction(()=>window.updatedText);
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.locator('textarea').filter({hasText:'保留未提交的订正'}).count(),1);
});

async function r19Files(page) {
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [owner]=await backend.listCases('');
    const tree=await backend.readCaseTree(owner.path);
    const walk=nodes=>nodes.flatMap(n=>n.kind==='file'?[n]:walk(n.children||[]));
    const file=walk(tree).find(n=>n.name.includes('采购框架协议'));
    const read=backend.readFileText.bind(backend);
    window.r19replace=()=>{file.fileRevision='replacement'};
    backend.readCaseTree=async()=>structuredClone(tree);
    backend.readFileText=async path=>{
      const source=await read(path);
      return path===file.path&&file.fileRevision?{...source,content:'换版后的虚构内容'}:source;
    };
  });
}
async function r19Focus(page) {
  await page.evaluate(()=>{window.r19replace();window.dispatchEvent(new Event('focus'))});
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
}
test('R19. same metadata revision reaches an open document',async t=>{
  const page=await open(t);await readyReader(page);await r19Files(page);
  await r19Focus(page);
  assert.match(await page.locator('body').innerText(),/换版后的虚构内容/);
});
async function r19Evidence(t) {
  const page=await open(t);await readyReader(page);await r19Files(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.mergeAndBatesPdfs=async({files})=>{
      window.merged=true;
      return {outputRelPath:'模拟汇编.pdf',totalPages:files.length,
        pageRanges:files.map((f,i)=>({...f,startPage:i+1,endPage:i+1,pageCount:1}))};
    };
    backend.generateEvidenceListDocx=async req=>{window.listSent=req;return {outputRelPath:'模拟清单.docx'}};
  });
  await page.getByTitle(/^案卷实务工具箱/).click();
  await click(page,'证据汇编与四列 Word 清单');await click(page,'全选');
  return page;
}
test('R19. an observed replacement invalidates the previous page ranges',async t=>{
  const page=await r19Evidence(t);
  await click(page,'生成汇编 PDF');
  const doc=page.getByRole('button',{name:'生成四列 Word 清单'});
  await doc.waitFor();await r19Focus(page);
  assert.equal(await doc.count(),0);
});
test('R19. replacement before folder polling blocks the stale Word list',async t=>{
  const page=await r19Evidence(t);await click(page,'生成汇编 PDF');
  await page.getByRole('button',{name:'生成四列 Word 清单'}).waitFor();
  await page.evaluate(()=>window.r19replace());await click(page,'生成四列 Word 清单');
  await page.waitForFunction(()=>window.listSent||document.body.innerText.includes('请重新汇编'));
  assert.equal(await page.evaluate(()=>!!window.listSent),false);
});
test('R19. a clipped evidence response must not count as completed drafting',async t=>{
  const page=await r19Evidence(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=async()=>({verifiedText:'[{"content":"未完成","purpose":"只收到一部分"}',engine:'api:fixture'});
  });
  await click(page,'生成汇编 PDF');
  const doc=page.getByRole('button',{name:'生成四列 Word 清单'});
  await doc.waitFor();await click(page,'AI 起草证明目的');
  await page.getByText(/份证据的证明内容与证明目的起草/).first().waitFor();
  assert.equal(await doc.isDisabled(),true);
});
test('R19. assistant waits for a previous window write to become visible',async t=>{
  const page=await open(t),other=await page.context().newPage();
  await other.goto(url);
  for(const tab of [page,other]){
    await tab.locator('[data-para-idx]').first().waitFor();
    await tab.evaluate(async()=>{
      const {backend}=await import('/src/lib/backend.ts');
      backend.runPiQuery=async()=>({verifiedText:'答复',trace:'本机模拟',cites:[]});
    });
  }
  const ask=async(tab,query)=>{
    await draftBox(tab).fill(query);
    await draftBox(tab).press('Enter');
    await tab.getByText('答复',{exact:true}).first().waitFor();
  };
  await ask(page,'甲窗问题');
  await other.waitForFunction(k=>localStorage[k]?.includes('甲窗问题'),chatState);
  await other.evaluate(key=>{
    const get=Storage.prototype.getItem;
    let delayed=true;
    Storage.prototype.getItem=function(k){
      if(k===key && delayed){
        if(!window.staleRead){
          window.staleRead=true;
          setTimeout(()=>{
            delayed=false;
            dispatchEvent(new StorageEvent('storage',{key,newValue:get.call(this,key),storageArea:this}));
          },40);
        }
        return null;
      }
      return get.call(this,k);
    };
  },chatState);
  await ask(other,'乙窗问题');
  await page.waitForFunction(k=>localStorage[k]?.includes('乙窗问题'),chatState);
  assert.ok(await other.evaluate(()=>window.staleRead));
  assert.deepEqual((await read(page,chatState)).flatMap(s=>s.entries.map(e=>e.query)).sort(),
    ['甲窗问题','乙窗问题'].sort());
});

async function r20Refine(t) {
  const page=await open(t);await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.pending=[]; window.adopted=[];
    backend.runMineruRefineFile=()=>new Promise(resolve=>window.pending.push((text,token='reviewed')=>resolve({
      ok:true,engine:'mineru-local',existingText:'既有虚构记录',charCount:text.length,mineruText:text,reviewVersion:token,
    })));
    backend.adoptMineruDraft=(...args)=>new Promise(resolve=>{
      window.adopted.push(args);
      window.finish=()=>resolve('已采用');
    });
  });
  return page;
}
async function r20Open(page,n=1) {
  if(n===1){
    await page.getByTitle(/^3.我方证据（点击进入/).click();
    await page.getByTitle(/^0.原始材料（点击进入/).click();
  }
  await page.locator('[data-tree-kind="file"][data-tree-name="采购框架协议及补充条款.pdf"]').click({button:'right'});
  await click(page,'复杂表格精修 (本机 MinerU)');
  await page.waitForFunction(n=>window.pending.length===n,n);
}
const r20Adopt=page=>page.getByRole('button',{name:'确认采用 MinerU 分稿入卷'});
test('R20. confirmation binds to the reviewed version',async t=>{
  const page=await r20Refine(t);await r20Open(page);
  await page.evaluate(()=>window.pending[0]('虚构核对正文'));
  await r20Adopt(page).click();
  assert.equal(await page.evaluate(()=>window.adopted[0]?.[2]),'reviewed');
});
test('R20. double confirmation cannot dispatch twice or keep while saving',async t=>{
  const page=await r20Refine(t);await r20Open(page);
  await page.evaluate(()=>window.pending[0]('虚构正文'));
  await r20Adopt(page).evaluate(el=>{el.click();el.click()});
  assert.equal(await page.evaluate(()=>window.adopted.length),1);
  assert.ok(await page.getByRole('button',{name:'保留原底稿'}).isDisabled());
  await page.evaluate(()=>window.finish());
  await r20Adopt(page).waitFor({state:'detached'});
});
test('R20. a delayed refinement cannot replace the newer comparison',async t=>{
  const page=await r20Refine(t);await r20Open(page);await r20Open(page,2);
  await page.evaluate(()=>window.pending[1]('新分稿内容'));
  await r20Adopt(page).waitFor();
  await page.evaluate(()=>window.pending[0]('旧分稿内容'));
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await page.getByText('新分稿内容',{exact:true}).count(),1);
});
test('R20. returning to the case does not resurrect a prior refinement',async t=>{
  const page=await r20Refine(t);await r20Open(page);
  await switchCase(page,2);await switchCase(page,1);await readyReader(page);
  await page.evaluate(()=>window.pending[0]('上次案件打开期间的分稿'));
  await page.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  assert.equal(await r20Adopt(page).count(),0);
});

test('U-002. legacy locks do not disable rename, move, system editor or Trash',async t=>{
  const page=await open(t,{clearfolio_closed_cases_v1:['demo-case-1']});
  // This late sequential scenario refreshes the whole demo tree after rename.
  // Keep the assertion on the actual renamed node, with room for suite load.
  page.setDefaultTimeout(15_000);
  const folder=page.locator('[data-tree-rel="0.程序文书（收）"]');
  await folder.first().click({button:'right'});
  await page.getByText('移动到指定文件夹…',{exact:true}).waitFor();
  await click(page,'重命名文件夹…');
  await page.getByPlaceholder('0.程序文书（收）').fill('模拟收件');
  await click(page,'保存新名称');
  const renamed=page.locator('[data-tree-rel="模拟收件"]').first();
  await renamed.waitFor();
  await renamed.click();
  const item=page.locator('[data-tree-kind=file][data-tree-rel^="模拟收件/"]').first();
  await item.click({button:'right'});
  await page.getByText('用系统默认应用打开',{exact:true}).waitFor();
  await page.getByText('移入废纸篓…',{exact:true}).waitFor();
  await click(page,'移动到指定文件夹…');
  await click(page,'3.我方证据/0.原始材料');
  await page.getByText(/已移动.*开庭传票/).first().waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/只读原件|结案锁定|原件只读保护/);
});

test('U-003. an external move links the original and quarantines displaced notes after reload',async t=>{
  const key='clearfolio_annos_demo-case-1';
  const page=await open(t);
  await readyReader(page);
  const {oldPath,newPath}=await page.evaluate(async key=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [{path}]=await backend.listCases('');
    const file=backend.addDemoFile(path,'','已移动.txt','虚构材料');
    const data=JSON.parse(localStorage.clearfolio_demo_cases_v1);
    const target=data.trees[path].find(n=>n.path===file.path);
    target.fileIdentity='u003-fixture';
    localStorage.clearfolio_demo_cases_v1=JSON.stringify(data);
    const oldPath=path+'/旧文件.txt';
    const base={paraIndex:0,color:'hl-yellow',quote:'示例',createdAt:'10:00'};
    localStorage[key]=JSON.stringify([
      {...base,id:'A',note:'已移动批注',filePath:oldPath,fileIdentity:'u003-fixture'},
      {...base,id:'B',note:'旧文件批注',filePath:file.path,fileIdentity:'displaced',relPath:file.relPath}
    ]);
    return {oldPath,newPath:file.path};
  },key);
  await page.reload();
  await page.waitForFunction(([k,p])=>JSON.parse(localStorage[k])[0].filePath===p,[key,newPath]);
  const [first,second]=await read(page,key);
  assert.notEqual(first.filePath,oldPath);
  assert.equal(second.linkPending,true);
  await page.locator('[data-tree-rel="已移动.txt"]').first().click();
  await page.getByRole('button',{name:/^标注\s*1$/}).click();
  await click(page,'全案摘录（2）');
  await page.getByText('原记录 P1',{exact:true}).waitFor();
  await page.getByText('关联待核 · 已移动.txt',{exact:true}).click();
  await page.getByText('无法确认原文件，已保留批注',{exact:true}).first().waitFor();
  await page.reload();
  await page.getByTitle('手动编辑案件基本信息').waitFor();
  assert.deepEqual(await read(page,key),[first,second]);
});

test('gate28. manual sync must not claim success after an index error',async t=>{
  const page=await open(t);
  await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.syncCaseMarkdownIndex=async()=>{throw new Error('模拟目录读取失败')};
  });
  await page.getByTitle('设置 (⌘,)').click();
  await click(page,'Markdown 与 OCR');
  await click(page,'立即同步 Markdown');
  await page.waitForFunction(()=>/已完成本案 Markdown 增量同步|模拟目录读取失败/.test(document.body.innerText));
  assert.doesNotMatch(await page.locator('body').innerText(),/已完成本案 Markdown 增量同步/);
  assert.match(await page.locator('body').innerText(),/模拟目录读取失败/);
});

test('U014. preview is visible before completion, isolated and never duplicated',async t=>{
  const page=await open(t);
  await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=req=>new Promise(resolve=>{
      window.emitPiece=req.onDelta;
      req.onDelta?.('流式首段');
      window.finishPreview=()=>resolve({verifiedText:'流式首段，最终正文',trace:'完整',cites:[],engine:'api:mock'});
    });
  });
  const field=draftBox(page);
  await field.fill('虚构流式测试');await field.press('Enter');
  await page.getByText('生成中，尚未核验',{exact:true}).waitFor({timeout:2200});
  await page.getByText('流式首段',{exact:true}).first().waitFor();
  assert.doesNotMatch(JSON.stringify(await read(page,chatState)),/流式首段/);
  assert.equal(await page.getByTitle(/^一键导出为 Word/).count(),0);
  await click(page,'当前文档');
  await page.evaluate(()=>window.emitPiece('，最终正文'));
  assert.doesNotMatch(await page.locator('body').innerText(),/流式首段/);
  await click(page,'全案材料');
  await page.evaluate(()=>window.finishPreview());
  await page.waitForFunction(k=>localStorage[k]?.includes('最终正文'),chatState);
  await page.evaluate(()=>window.emitPiece('迟到片段'));
  await page.getByText('生成中，尚未核验',{exact:true}).waitFor({state:'hidden'});
  const text=await page.locator('body').innerText();
  assert.equal(text.match(/流式首段/g)?.length,1);
  assert.doesNotMatch(text,/迟到片段/);
});

for(const blocked of [false,true])test('U014. failed preview is not a final answer, review='+blocked,async t=>{
  const page=await open(t);await readyReader(page);
  await page.evaluate(async blocked=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=req=>new Promise((_,reject)=>{
      req.onDelta?.('临时内容不入卷');
      window.stopPreview=()=>reject(new Error(blocked?'尚未核验的外部裁判':'连接中断'));
    });
  },blocked);
  const field=draftBox(page);
  await field.fill('恢复原问题');await field.press('Enter');
  await page.waitForFunction(()=>!!window.stopPreview);
  await page.evaluate(()=>window.stopPreview());
  await page.getByText(blocked?'引用待核':'生成未完成',{exact:true}).first().waitFor({timeout:2200});
  assert.equal(await field.inputValue(),'恢复原问题');
  assert.doesNotMatch(JSON.stringify(await read(page,chatState)),/临时内容不入卷/);
  assert.equal(await page.getByTitle(/^一键导出为 Word/).count(),0);
});

test('U014. hearing previews are never written to local history',async t=>{
  const page=await open(t);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=req=>new Promise(resolve=>{
      req.onDelta('庭审预览草稿');
      window.completeHearing=()=>resolve({verifiedText:'庭审模拟完成稿',engine:'api:mock',cites:[]});
    });
  });
  await click(page,'庭审辅助');
  const field=page.getByPlaceholder(/^结合当前庭审笔录/);
  await field.fill('庭审问题');await field.press('Enter');
  await page.getByText('庭审预览草稿',{exact:true}).waitFor();
  await page.getByText('生成中，尚未核验',{exact:true}).waitFor();
  assert.doesNotMatch(JSON.stringify(await read(page,hearingChatKey)),/庭审预览草稿/);
  await page.evaluate(()=>window.completeHearing());
  await page.waitForFunction(k=>localStorage[k]?.includes('庭审模拟完成稿'),hearingChatKey);
  assert.doesNotMatch(JSON.stringify(await read(page,hearingChatKey)),/庭审预览草稿/);
});

test('U014. switching cases isolates pending and completed replies',async t=>{
  const page=await open(t);await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=req=>new Promise(resolve=>{
      window[req.caseId]=()=>{req.onDelta('迟到片段'+req.caseId);resolve({verifiedText:'终稿'+req.caseId,trace:'完成',cites:[]})};
      req.onDelta('预览'+req.caseId);
    });
  });
  const ask=async n=>{
    await draftBox(page).fill('模拟问题'+n);
    await draftBox(page).press('Enter');
    await page.getByText('预览demo-case-'+n,{exact:true}).waitFor();
  };
  await ask(1);await switchCase(page,2);await ask(2);
  await page.evaluate(()=>window['demo-case-1']());
  await page.waitForFunction(k=>localStorage[k]?.includes('终稿demo-case-1'),chatState);
  assert.doesNotMatch(await page.locator('body').innerText(),/迟到片段demo-case-1|终稿demo-case-1/);
  await page.getByText('预览demo-case-2',{exact:true}).waitFor();
  await page.evaluate(()=>window['demo-case-2']());
  await page.getByText('终稿demo-case-2',{exact:true}).waitFor();
  assert.doesNotMatch(JSON.stringify(await read(page,'clearfolio_pi_demo-case-2')),/demo-case-1/);
});

test('Beta. only reading and hearing are offered, including after sync',async t=>{
  const page=await open(t);
  await readyReader(page);
  const check=async()=>assert.doesNotMatch(await page.locator('body').innerText(),/自动成果|表格审查|11 项全案|全案研判成果/);
  await check();
  await page.getByTitle('设置 (⌘,)').click();
  await click(page,'Markdown 与 OCR');
  await check();
  await click(page,'立即同步 Markdown');
  await page.getByText(/已完成本案 Markdown 增量同步/).first().waitFor();
  await click(page,'完成并返回');
  await click(page,'庭审辅助');
  await check();
  await click(page,'案件处理');
  await check();
  assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>/^clearfolio_(deliverables|tabular)_/.test(k))),[]);
});

test('New case links one local folder without a template, supports skip and reopens in place', async t => {
  const page = await open(t);
  await readyReader(page);
  const modal = page.getByRole('dialog', {name:'新建案件'});
  const button = name => modal.getByRole('button', {name,exact:true});
  await page.evaluate(async () => {
    const {backend}=await import('/src/lib/backend.ts');
    const selections=[null, '/虚构/待更换', '/虚构/一号卷', '/虚构/一号卷'];
    backend.pickFolder=async()=>selections.shift();
    window.list=()=>backend.listCases('');
    window.readTree=path=>backend.readCaseTree(path);
  });
  const count = await page.evaluate(async ()=>(await window.list()).length);
  await click(page, '新建案件');
  assert.doesNotMatch(await modal.innerText(),/云端|远程|模板|范式|一审|原告/);
  await button('跳过').click();
  await modal.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(async ()=>(await window.list()).length), count);
  await page.keyboard.press('Meta+n');
  await button('添加文件夹').click();
  assert.equal(await button('打开案件').count(),0);
  await button('添加文件夹').click();
  await button('更换文件夹').click();
  await modal.getByText('/虚构/一号卷',{exact:true}).waitFor();
  await button('打开案件').click();
  await modal.waitFor({state:'hidden'});
  await page.getByTitle(/^切换案件或快速/).getByText('一号卷',{exact:true}).waitFor();
  await click(page, '新建案件');
  await button('添加文件夹').click();
  await button('打开案件').click();
  await modal.waitFor({state:'hidden'});
  const [rows,tree] = await page.evaluate(async()=>[await window.list(),await window.readTree('/虚构/一号卷')]);
  assert.equal(rows.length,count+1);
  assert.equal(rows[0].path,'/虚构/一号卷');
  assert.deepEqual(tree,[]);
});

test('First launch offers a local folder, skip is remembered and a later link survives restart', async t=>{
  const context=await browser.newContext({viewport:{width:1024,height:680}});
  t.after(()=>context.close());
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await page.route('**/*', r=>r.request().url().startsWith(url)?r.continue():r.abort());
  await page.addInitScript(()=>{
    if (sessionStorage.seeded) return;
    sessionStorage.seeded='1';
    localStorage.clearfolio_demo_cfg_v1=JSON.stringify({initialized:false,rootDir:'/ignored',aiEngine:'offline'});
    localStorage.clearfolio_demo_cases_v1=JSON.stringify({cases:[],trees:{},files:{}});
  });
  await page.goto(url);
  const modal=page.getByRole('dialog',{name:'新建案件'});
  await modal.waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/设置案件根目录|本地案件根目录|确认本地目录|远程/);
  await modal.getByRole('button',{name:'跳过'}).click();
  await modal.waitFor({state:'hidden'});
  const config=await read(page,'clearfolio_demo_cfg_v1');
  assert.equal(config.onboardingComplete,true);
  assert.equal(config.rootDir,'');
  assert.equal(config.initialized,true);
  await page.reload();
  await page.getByText('添加案件文件夹',{exact:true}).waitFor();
  assert.equal(await modal.count(),0);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.pickFolder=async initial=>{
      if(initial!==undefined) throw new Error('unexpected default root');
      return '/虚构/甲案';
    };
  });
  await click(page,'添加案件文件夹');
  await modal.getByRole('button',{name:'添加文件夹'}).click();
  await modal.getByRole('button',{name:'打开案件'}).click();
  const selected=page.getByTitle(/^切换案件或快速/).getByText('甲案',{exact:true});
  await selected.waitFor();
  await page.reload();
  await selected.waitFor();
  assert.equal(await modal.count(),0);
  assert.equal((await read(page,'clearfolio_demo_cases_v1')).cases.length,1);
});

for(const scenario of ['interrupted','old-beta','list-error'])test('First launch recovers '+scenario+' until a deliberate choice',async t=>{
  const context=await browser.newContext({viewport:{width:1024,height:680}});
  t.after(()=>context.close());
  const page=await context.newPage();
  page.setDefaultTimeout(8000);
  await page.route('**/*', r=>r.request().url().startsWith(url)?r.continue():r.abort());
  await page.addInitScript(s=>{
    if(sessionStorage.seeded) return;
    sessionStorage.seeded='1';
    localStorage.clearfolio_demo_cfg_v1=JSON.stringify({initialized:s==='old-beta',rootDir:'',aiEngine:'offline'});
    localStorage.clearfolio_demo_cases_v1=JSON.stringify({cases:s==='list-error'?null:[],trees:{},files:{}});
  },scenario);
  await page.goto(url);
  const modal=page.getByRole('dialog',{name:'新建案件'});
  await modal.waitFor();
  const config=()=>read(page,'clearfolio_demo_cfg_v1');
  assert.equal((await config()).initialized,scenario==='old-beta');
  assert.ok(!(await config()).onboardingComplete);
  await page.mouse.click(8,8);
  assert.ok(await modal.isVisible());
  await page.reload();
  await modal.waitFor();
  await page.keyboard.press('Escape');
  await modal.waitFor({state:'hidden'});
  await page.reload();
  await modal.waitFor();
  if(scenario==='list-error'){
    await page.evaluate(()=>localStorage.clearfolio_demo_cases_v1=JSON.stringify({cases:[],trees:{},files:{}}));
    await page.reload();
    await modal.waitFor();
  }
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.pickFolder=async()=>'/虚构/首次关联';
    const link=backend.linkCaseFolder;
    backend.linkCaseFolder=async(...args)=>{
      backend.linkCaseFolder=link;
      throw new Error('模拟关联失败');
    };
  });
  await modal.getByRole('button',{name:'添加文件夹'}).click();
  const openFolder=modal.getByRole('button',{name:'打开案件'});
  await openFolder.click();
  await modal.getByRole('alert').waitFor();
  assert.ok(!(await config()).onboardingComplete);
  await openFolder.click();
  await modal.waitFor({state:'hidden'});
  assert.equal((await config()).onboardingComplete,true);
  await page.reload();
  await page.getByTitle(/^切换案件或快速/).getByText('首次关联',{exact:true}).waitFor();
  assert.equal(await modal.count(),0);
});

for (const scenario of ['denied','pending','switched-case','offline','stop-error','no-model']) test('beta3 live '+scenario,async t=>{
  const page=await open(t,{clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'offline',autoOcr:false,autoAnalyzeCase:false,
    hearingAsrEngine:'tingwu',tingwuAccessKeyId:'mock',tingwuAccessKeySecret:'mock',tingwuAppKey:'mock'}});
  await click(page,'庭审辅助');
  await page.evaluate(async scenario=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.actions=[];
    window.__TAURI_INTERNALS__={invoke:async()=>null};
    backend.getHearingEngineStatus=async()=>({activeModelId:scenario==='no-model'?null:'demo',asrBinaryReady:true,models:[]});
    backend.prepareHearingMic=async()=>{
      if(scenario==='denied')throw Error('模拟授权拒绝');
      if(scenario==='pending'||scenario==='switched-case')await new Promise(resolve=>{window.grant=resolve});
    };
    backend.startHearingMicNative=async(...args)=>{window.actions.push('start');window.task=args[6]};
    backend.switchHearingToLocal=async id=>{if(id!==window.task)throw Error('stale');window.actions.push('local')};
    backend.stopHearingMicNative=async id=>{window.actions.push('stop');if(scenario==='stop-error')throw Error('模拟停止失败')};
  },scenario);
  await click(page,'录音');
  const act=()=>page.evaluate(()=>window.actions);
  if(scenario==='denied'){
    await page.getByText(/无法开启麦克风/).first().waitFor();
    assert.doesNotMatch(await page.locator('body').innerText(),/已自动降级|本机离线转写中|云端实时转写中/);
    assert.deepEqual(await act(),[]);return;
  }
  if(scenario==='pending'||scenario==='switched-case'){
    await page.waitForFunction(()=>!!window.grant);
    if(scenario==='pending'){
      await page.getByTitle('删除该场庭审记录').first().evaluate(b=>b.click());
      await click(page,'删除');
      await page.getByText(/采音任务尚未结束/).first().waitFor();
      assert.equal((await read(page,h))[0].id,'s');
    }else{
      await page.evaluate(()=>{delete window.__TAURI_INTERNALS__});
      await switchCase(page,2);
    }
    await page.evaluate(()=>window.grant());
    if(scenario==='switched-case'){
      await page.getByText(/未启动采音/).first().waitFor();
      assert.deepEqual(await act(),[]);return;
    }
  }
  await page.getByText('停止录音',{exact:true}).first().waitFor();
  if(scenario==='stop-error'){
    await click(page,'停止录音');
    await page.getByText(/未确认采音已停止/).first().waitFor();
    assert.equal(await page.getByText('停止录音',{exact:true}).count(),1);return;
  }
  if(scenario==='no-model'){
    await page.getByTitle('录音选项').click();await click(page,'停止云端采音');
    await page.getByText(/未安装本机语音模型/).first().waitFor();
    assert.deepEqual(await act(),['start','stop']);return;
  }
  if(scenario==='offline'){
    await page.getByTitle('录音选项').click();await click(page,'本场切到本机');
    await page.getByText(/本机离线识别转写中/).first().waitFor();
    await click(page,'知道了');
    assert.deepEqual(await act(),['start','local']);
    assert.equal((await read(page,h))[0].id,'s');
    assert.match(await page.locator('body').innerText(),/本机离线识别转写中/);
  }
  await click(page,'停止录音');
  await page.getByText('录音',{exact:true}).first().waitFor();
  assert.equal((await act()).at(-1),'stop');
});

test('beta3 onboarding uses settings just flushed by the editor',async t=>{
  const page=await open(t,{clearfolio_demo_cfg_v1:{initialized:true,rootDir:'',redlineAuthor:'初始署名',aiEngine:'offline',autoOcr:false}});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    backend.pickFolder=async()=>'/虚构/新案';
    const save=backend.saveConfig.bind(backend);
    backend.saveConfig=async cfg=>{
      if(!cfg.onboardingComplete)await new Promise(resolve=>window.finishSave=resolve);
      return save(cfg);
    };
  });
  await page.getByTitle('设置 (⌘,)').click();await click(page,'文档模板与渲染');
  await page.getByPlaceholder(/例如：张律师/).fill('更新的署名');
  await click(page,'新建案件');await click(page,'添加文件夹');await click(page,'打开案件');
  await page.waitForFunction(()=>!!window.finishSave);
  await page.evaluate(()=>window.finishSave());
  await page.getByRole('dialog',{name:'新建案件'}).waitFor({state:'hidden'});
  const cfg=await read(page,'clearfolio_demo_cfg_v1');
  assert.equal(cfg.onboardingComplete,true);
  assert.equal(cfg.redlineAuthor,'更新的署名');
});

test('review3 manual notes stay with their hearing session', async t => {
  const page = await open(t, {[h]: [session, {...session, id:'other', title:'第二场', lines:[]}]});
  await click(page,'庭审辅助');
  const input = page.getByPlaceholder(/^也可手工补充/);
  await input.fill('第一场未提交笔记');
  await click(page,'第二场');
  assert.equal(await input.inputValue(),'');
  await input.fill('第二场未提交笔记');
  await click(page,'示例');
  assert.equal(await input.inputValue(),'第一场未提交笔记');
  await input.press('Enter');
  await page.waitForFunction(k=>localStorage[k].includes('第一场未提交笔记'),h);
  assert.equal((await read(page,h))[1].lines.length,0);
});

test('legacy duplicate utterance ids keep edits and removal on one row', async t=>{
  const lines=['第一段发言','第二段发言'].map(text=>({...session.lines[0],text}));
  const page=await open(t,{[h]:[{...session,lines}]});
  await click(page,'庭审辅助');
  await page.getByTitle('修改本条识别文字').last().evaluate(b=>b.click());
  const field=page.getByLabel('核对发言文字');
  assert.equal(await field.count(),1);
  await field.fill('第二段已核');
  await field.press('Enter');
  await page.waitForFunction(k=>localStorage[k].includes('第二段已核'),h);
  assert.deepEqual((await read(page,h))[0].lines.map(l=>l.text),['第一段发言','第二段已核']);
  await page.getByTitle('删除这条发言记录').first().evaluate(b=>b.click());
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines.length===1,h);
  assert.equal((await read(page,h))[0].lines[0].text,'第二段已核');
});

test('review3 a new utterance survives saving a correction to the last line', async t=>{
  const page=await open(t,{[h]:[{...session,lines:[]}]});
  await click(page,'庭审辅助');
  const field=page.getByPlaceholder(/^也可手工补充/);
  await field.fill('修改前的发言'); await field.press('Enter');
  await page.getByTitle('修改本条识别文字').first().evaluate(b=>b.click());
  const edit=page.locator('input:focus');
  await edit.fill('已修正的发言');
  await field.fill('继续发言');await field.press('Enter');
  await page.waitForFunction(k=>localStorage[k].includes('继续发言'),h);
  await page.getByRole('button',{name:'保存',exact:true}).first().click();
  await page.waitForFunction(k=>localStorage[k].includes('已修正的发言'),h);
  assert.match(JSON.stringify(await read(page,h)),/继续发言/);
});

test('review3 a late stop cannot create a hearing in the new case', async t=>{
  const page=await open(t);
  await click(page,'庭审辅助');
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.__TAURI_INTERNALS__={invoke:async()=>null};
    backend.getHearingEngineStatus=async()=>({activeModelId:'mock',asrBinaryReady:true});
    backend.prepareHearingMic=backend.startHearingMicNative=async()=>{};
    backend.stopHearingMicNative=()=>new Promise(resolve=>window.finishStop=resolve);
  });
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'新建庭审');
  await page.waitForFunction(()=>!!window.finishStop);
  await page.evaluate(()=>{delete window.__TAURI_INTERNALS__});
  await switchCase(page,2);
  const k=h.replace('case-1','case-2');
  await page.waitForFunction(k=>!!localStorage[k],k);
  const before=await read(page,k);
  await page.evaluate(()=>window.finishStop());
  await page.waitForFunction(()=>!document.body.innerText.includes('正在停止采音'));
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.deepEqual(await read(page,k),before);
});

test('review3 interest copy uses the visible basis and rejects sub-fen amounts',async t=>{
  const page=await open(t);
  await page.getByTitle(/^案卷实务工具箱/).click();await click(page,'利息 / 违约金计算器');
  const principal=page.getByLabel('本金基数（元）');
  await page.getByLabel('计息方式').selectOption('delay_double');
  await page.getByLabel('年计息天数').selectOption('360');
  await principal.fill('0.004');
  assert.equal(await principal.getAttribute('aria-invalid'),'true');
  assert.equal(await page.getByText('复制分段明细',{exact:true}).count(),0);
  await principal.fill('１０，０００．００');
  await page.evaluate(()=>Object.defineProperty(navigator,'clipboard',{configurable:true,
    value:{writeText:async text=>{window.copied=text}}}));
  await click(page,'复制分段明细');
  assert.match(await page.evaluate(()=>window.copied),/折合年化 6\.3%/);
});

test('beta4 answers directed requests independently of transcription and keeps sessions separate',async t=>{
  const page=await open(t,{clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'api',aiBaseUrl:'http://127.0.0.1:11434/v1',
    aiModel:'fixture',hearingAsrEngine:'tingwu',tingwuAccessKeyId:'mock',tingwuAccessKeySecret:'mock',tingwuAppKey:'mock',
    autoOcr:false,autoAnalyzeCase:false}});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.queries=[];
    backend.runPiQuery=async req=>{
      window.queries.push(req.query);
      return {verifiedText:'模拟建议'+window.queries.length,engine:'api:mock',cites:[]};
    };
    backend.getHearingEngineStatus=async()=>({activeModelId:'demo',models:[],asrBinaryReady:true});
    backend.prepareHearingMic=backend.startHearingMicNative=backend.stopHearingMicNative=async()=>{};
    backend.switchHearingToLocal=async()=>{window.switched=true};
  });
  await click(page,'庭审辅助');
  const note=page.getByPlaceholder(/^也可手工补充/);
  const type=async s=>{await note.fill(s);await note.press('Enter')};
  await type('请被告说明付款情况。');
  await click(page,'开启自动拟答');
  await type('请原告举证。');
  await type('请被告说明货款如何计算？');
  await page.getByText('模拟建议1',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.queries.length),1);
  assert.match(await page.evaluate(()=>window.queries[0]),/身份待核/);
  await page.evaluate(()=>{window.__TAURI_INTERNALS__={invoke:async()=>null}});
  await click(page,'录音');
  await page.getByTitle('录音选项').click();await click(page,'本场切到本机');
  await page.waitForFunction(()=>window.switched);
  await page.getByText('自动拟答开',{exact:true}).waitFor();
  await click(page,'停止录音');
  await page.evaluate(()=>{delete window.__TAURI_INTERNALS__});
  await click(page,'自动拟答开');
  await page.getByText('立即拟答',{exact:true}).first().click();
  await page.getByText('模拟建议2',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  await click(page,'新建庭审');
  await page.getByText('开启自动拟答',{exact:true}).waitFor();
  assert.equal(await page.getByText('模拟建议2',{exact:true}).count(),0);
});

test('beta4 one-click speaker confirmation affects only the selected cluster',async t=>{
  const lines = ['v1','v2','v1'].map((clusterId,i)=>({
    id:'row'+i, clusterId, text:'模拟发言'+i, time:'10:10', role:'other', speaker:clusterId==='v1'?'说话人 1：':'说话人 2：'
  }));
  const page=await open(t,{[h]:[{...session,lines}]});
  await click(page,'庭审辅助');
  await page.getByRole('button',{name:/说话人.*2/}).last().click();
  await page.getByTitle('将本场「说话人 1」整组标为审判长').click();
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines[0].role==='judge',h);
  assert.deepEqual((await read(page,h))[0].lines.map(l=>l.role),['judge','other','judge']);
});

for (const action of ['select','new','refused','pending','rapid','other-case']) {
  test('recording control '+action, async t=>{
    const page = await open(t,{[h]:[session,{...session,id:'next',title:'模拟第二场',lines:[]}]});
    await click(page,'庭审辅助');
    const pick = name=>page.getByText(name,{exact:true}).first();
    const record = page.getByRole('button',{name:'录音',exact:true});
    const stop = page.getByRole('button',{name:'停止录音',exact:true});
    await page.evaluate(async action=>{
      const {backend}=await import('/src/lib/backend.ts');
      window.__TAURI_INTERNALS__={invoke:async()=>null};
      window.calls=[];
      backend.getHearingEngineStatus=async()=>({activeModelId:'ready',models:[],asrBinaryReady:true});
      backend.prepareHearingMic=async()=>{
        if(action==='pending'&&!window.grant)await new Promise(resolve=>window.grant=resolve);
      };
      backend.startHearingMicNative=async(...args)=>{
        window.calls.push(['start',args[0],args[8]]);
        window.device=args[6];
      };
      backend.stopHearingMicNative=async id=>{
        if(id!==window.device)throw Error('incorrect task');
        window.calls.push(['stop']);
        if(action==='refused')throw Error('模拟停止失败');
        if(action==='rapid'&&!window.finishStop)await new Promise(resolve=>window.finishStop=resolve);
      };
    },action);
    await record.click();
    if(action==='pending')await page.waitForFunction(()=>!!window.grant);
    else await stop.waitFor();
    assert.equal(await pick('本场切到本机').isVisible(), false);
    if(action==='other-case'){
      await switchCase(page,2);
      await page.waitForFunction(()=>window.calls.length===2);
      assert.deepEqual(await page.evaluate(()=>window.calls),[['start','s','local'],['stop']]);
      return;
    }
    await pick(action==='new'?'新建庭审':'模拟第二场').click();
    if(action==='refused'){
      await page.getByText(/未确认采音已停止/).first().waitFor();
      assert.ok(await stop.isVisible());
      await page.getByText(/庭 审 笔 录.*示例/).first().waitFor();
      return;
    }
    if(action==='rapid'){
      await page.waitForFunction(()=>!!window.finishStop);
      await pick('模拟第二场').click();
      await page.evaluate(()=>window.finishStop());
    }
    if(action==='pending')await page.evaluate(()=>window.grant());
    await record.waitFor();
    const calls=()=>page.evaluate(()=>window.calls);
    assert.deepEqual(await calls(),action==='pending'?[]:[['start','s','local'],['stop']]);
    await record.click();
    await stop.waitFor();
    const events=await calls();
    const id=action==='new'?(await read(page,h)).at(-1).id:'next';
    assert.notEqual(id,'s');
    assert.deepEqual(events.at(-1),['start',id,'local']);
    await stop.click();
  });
}

for (const action of ['switch-stop','start-stop-error','await-auth']) {
  test('audit4 rapid navigation '+action,async t=>{
    const page=await open(t,{[h]:[session,{...session,id:'next',title:'下一场',lines:[]}],
      clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'offline',autoOcr:false,autoAnalyzeCase:false,
        hearingAsrEngine:'tingwu',tingwuAccessKeyId:'mock',tingwuAccessKeySecret:'mock',tingwuAppKey:'mock'}});
    await click(page,'庭审辅助');
    await page.evaluate(async action=>{
      const {backend}=await import('/src/lib/backend.ts');
      window.__TAURI_INTERNALS__={invoke:async()=>null};
      window.calls=[];
      backend.getHearingEngineStatus=async()=>({activeModelId:'ready',models:[],asrBinaryReady:true});
      backend.prepareHearingMic=async()=>{
        if(action==='await-auth'&&!window.grant)await new Promise(resolve=>window.grant=resolve);
      };
      backend.startHearingMicNative=async(...args)=>{
        window.calls.push(args[0]);
        if(action==='start-stop-error' && args[0]==='s')await new Promise(resolve=>window.finishStart=resolve);
      };
      backend.switchHearingToLocal=async()=>new Promise(resolve=>window.finishSwitch=resolve);
      backend.stopHearingMicNative=async()=>{
        window.calls.push('stop');
        if(action==='start-stop-error')throw new Error('模拟停止未确认');
      };
    },action);
    const rec=page.getByRole('button',{name:'录音',exact:true});
    await rec.click();
    if(action==='switch-stop'){
      await page.getByText('停止录音',{exact:true}).waitFor();
      await page.getByTitle('录音选项').click();await click(page,'本场切到本机');
      await page.waitForFunction(()=>!!window.finishSwitch);
    } else if(action==='await-auth'){
      await page.waitForFunction(()=>!!window.grant);
    } else {
      await page.waitForFunction(()=>!!window.finishStart);
    }
    await click(page,'下一场');
    if(action==='start-stop-error'){
      await page.evaluate(()=>window.finishStart());
      await page.getByText(/未确认采音已停止/).first().waitFor();
      assert.deepEqual(await page.evaluate(()=>window.calls),['s','stop']);
      return;
    }
    await rec.waitFor({timeout:1500});
    await rec.click();
    if(action==='await-auth')await page.evaluate(()=>window.grant());
    await page.waitForFunction(()=>window.calls.includes('next'),null,{timeout:1500});
    if(action==='switch-stop')await page.evaluate(()=>window.finishSwitch());
    await click(page,'停止录音');
    assert.deepEqual(await page.evaluate(()=>window.calls),action==='await-auth'?['next','stop']:['s','stop','next','stop']);
  });
}

test('audit4 correcting an ungrouped name cannot relabel a real voice group',async t=>{
  const lines = ['','real-voice'].map((clusterId,i)=>({
    id:'part-'+i,clusterId,text:'模拟发言'+i,time:'10:10',role:'other',speaker:'说话人 1：'
  }));
  const page=await open(t,{[h]:[{...session,lines}]});
  await click(page,'庭审辅助');
  await page.getByRole('button',{name:/说话人.*2/}).last().click();
  await page.getByText('改身份',{exact:true}).first().click();
  await page.getByRole('button',{name:'审判长',exact:true}).first().click();
  await click(page,'确定');
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines[0].role==='judge',h);
  assert.deepEqual((await read(page,h))[0].lines.map(l=>l.role),['judge','other']);
});

// Render the Beta cockpit with the real event subscribers and command adapters.
// The mock never opens a device, connects to a service or decodes audio.
async function betaMicFixture(t, configured=true) {
  const page = await browser.newPage({viewport:{width:1024,height:680},reducedMotion:'reduce'});
  t.after(() => page.close());
  page.setDefaultTimeout(6000);
  await page.route('**/*',r => r.request().url().startsWith(url) ? r.continue() : r.abort());
  await page.route('**/src/App.tsx*',r=>r.fulfill({contentType:'text/javascript',body:`
    import {HearingCockpit} from '/src/components/HearingCockpit.tsx';
    import {backend} from '/src/lib/backend.ts';
    document.getElementById('root').className='flex h-screen';
    window.events={}; window.commands=[]; window.prompts=[]; window.plays=0;
    window.Audio=class {
      play(){ window.plays++; window.audio=this; return Promise.resolve(); }
      pause(){ this.paused=true; }
      removeAttribute(name){ delete this[name]; }
      load(){}
    };
    window.__TAURI_INTERNALS__={
      transformCallback:f=>f,
      invoke:async (cmd,args)=>{
        if(cmd==='plugin:event|listen') { events[args.event.split('//')[1]]=args.handler; return 1; }
        if(cmd==='get_hearing_engine_status') return {activeModelId:'mock',asrBinaryReady:true,
          models:[{id:'live-zh-v1',downloaded:window.livePack!==false}],inputDevices:['模拟内置','模拟外接'],defaultInputDevice:'模拟内置'};
        commands.push(cmd);
        if(cmd==='start_hearing_alerts') return {ready:false,status:'本机规则提示 · 模拟模型未就绪'};
        if(cmd==='hearing_alert_sources') {
          window.lookup=args.text;
          return window.mockSources || [];
        }
        if(cmd==='start_hearing_mic_native') window.owner=args;
        if(cmd==='stop_hearing_mic_native') window.stopped=args.taskId;
        if(cmd==='test_hearing_mic' || cmd==='replay_hearing_clip') return new Promise((resolve,reject)=>{
          window.request={args,resolve,reject,num:(window.request?.num||0)+1};
        });
      }
    };
    window.emit=(event,extra)=>events['hearing-'+event]({payload:{...owner,...extra}});
    window.speak=extra=>emit('utterance',{speakerLabel:'审判长',speakerRole:'judge',clusterId:'voice-1',
      time:'10:15:23',text:'请被告说明是否已支付六元？',reviewReason:'数字不一致',alternativeText:'请被告说明是否已支付九元？',...extra});
    backend.runPiQuery=async req=>{prompts.push(req.query);return {verifiedText:'模拟建议'+prompts.length,cites:[]}};
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{window.copied=text}}});
    export default HearingCockpit.bind(null, {caseId:'demo-case-1',proceedingId:'proc-1',caseName:'虚构模拟',
      ourRole:'被告',caseFiles:['材料一','材料二'].map(folder=>({
        id:folder,kind:'file',name:'模拟回单.txt',relPath:folder+'/模拟回单.txt',path:'/demo/'+folder+'/模拟回单.txt',
        children:[],size:10,ext:'txt',readonly:false
      })),answerReady:${Boolean(configured)},answerModel:'模拟',onToast:text=>{window.notice=text}});
  `}));
  await page.addInitScript(key => {
    localStorage[key]=JSON.stringify(['模拟一','模拟二'].map(title=>({id:title,title,createdAt:'2026',lines:[]})));
  },h);
  await page.goto(url);
  await page.waitForFunction(()=>window.events?.['hearing-engine-fallback']);
  return page;
}

test('beta4 audio options keep one record action and require explicit permission before the test',async t=>{
  const page=await betaMicFixture(t);
  const options=page.getByTitle('录音选项');
  const mic=page.getByLabel('本次录音麦克风');
  const record=page.getByRole('button',{name:'录音',exact:true});
  await record.waitFor();
  assert.ok(!await mic.isVisible());
  await options.click();
  await mic.selectOption('模拟外接');
  const menu = await mic.evaluate(el=>el.closest('details').querySelector('summary + div').getBoundingClientRect().toJSON());
  const reminder = await page.getByText(/本功能仅适用于模拟庭审/).boundingBox();
  assert.ok(menu.y>=0 && menu.y+menu.height<=reminder.y && menu.x>=0 && menu.right<=1024);
  assert.deepEqual(await page.evaluate(()=>commands),[]);
  await click(page,'试音');
  await page.waitForFunction(()=>window.request?.num===1);
  assert.deepEqual(await page.evaluate(()=>commands),['prepare_hearing_mic','test_hearing_mic']);
  assert.equal(await page.evaluate(()=>request.args.inputDevice),'模拟外接');
  assert.ok(await record.isDisabled());
  await page.getByText(/试音中.*5 秒.*安静 1 秒.*说话 4 秒/).waitFor();
  await options.click();
  assert.ok(await mic.isDisabled());
  await page.evaluate(()=>request.resolve('模拟诊断完成'));
  await page.getByText('模拟诊断完成').waitFor();
  await page.getByLabel('关闭试音结果').click();
  await record.click();
  await click(page,'停止录音');
  await record.waitFor();
  assert.deepEqual(await page.evaluate(()=>[owner.expectedEngine,owner.inputDevice,stopped===owner.taskId]),['local','模拟外接',true]);
  await options.click();
  assert.equal(await mic.inputValue(),'');
  await click(page,'试音');
  await page.waitForFunction(()=>request.num===2);
  await click(page,'模拟二');
  await page.evaluate(()=>request.resolve('不应显示的旧诊断'));
  await page.getByText(/结束上一场试音/).waitFor({state:'hidden'});
  assert.equal(await page.getByText(/旧诊断/).count(),0);
  assert.ok((await read(page,h)).every(s=>!s.lines.length));
});

test('beta4 audio review separates speakers and excludes partials and both candidates from AI',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await click(page,'开启自动拟答');
  await page.evaluate(()=>{
    emit('partial',{text:'临时模拟字幕'});
    for(const k of ['caseId','proceedingId','taskId','sessionId']) emit('partial',{[k]:'wrong',text:'其他场次'});
    speak({});
    speak({text:'模拟短句',shortSpeech:true,reviewReason:null,alternativeText:null});
    speak({text:'模拟短句二',shortSpeech:true,reviewReason:null,alternativeText:null});
    speak({text:'普通发言',reviewReason:null,alternativeText:null});
  });
  const partial=page.getByText('临时模拟字幕',{exact:true});
  await partial.waitFor();
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===4,h);
  const [amount,a,b]=(await read(page,h))[0].lines;
  assert.equal(amount.clusterId,'voice-1');
  assert.equal(amount.role,'judge');
  assert.notEqual(a.clusterId,b.clusterId);
  assert.ok(a.clusterId.startsWith('unbound-') && a.role==='other');
  assert.equal(await page.getByTitle('请先核对发言文字').count(),3);
  assert.equal(await page.getByRole('button',{name:'立即拟答',disabled:true}).count(),3);
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  assert.match(await page.evaluate(()=>copied),/【待核 · 数字不一致】.*六元/);
  assert.doesNotMatch(await page.evaluate(()=>copied),/临时模拟字幕|九元/);
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('整理模拟记录');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  assert.doesNotMatch(await page.evaluate(()=>prompts[0]),/临时模拟字幕|模拟短句|六元|九元/);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/htask-|临时模拟字幕/);
  await page.evaluate(()=>emit('partial',{text:''}));
  await partial.waitFor({state:'hidden'});
  await click(page,'待核 · 数字不一致');
  await page.getByRole('button',{name:/候选二/}).click();
  await click(page,'保存');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[0].text.includes('九元'),h);
  const reviewed=(await read(page,h))[0].lines[0];
  assert.ok(!reviewed.reviewReason && !reviewed.alternativeText);
  await page.getByRole('button',{name:'立即拟答'}).first().click();
  await page.waitForFunction(()=>prompts.length===2);
  assert.match(await page.evaluate(()=>prompts[1]),/九元/);
  await click(page,'短句待核');
  const field=page.getByLabel('核对发言文字');
  await field.fill('不认可');
  await field.press('Enter');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[1].text==='不认可',h);
  assert.ok(!(await read(page,h))[0].lines[1].shortSpeechPending);
  await click(page,'模拟二');
  await page.getByText('开启自动拟答',{exact:true}).waitFor();
  assert.ok(await page.evaluate(()=>stopped===owner.taskId));
});

test('beta4 audio replay follows the native lifetime, stops on navigation and waits for finished',async t=>{
  const page=await betaMicFixture(t);
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    emit('progress',{pending:2,finished:false});
    emit('engine-fallback',{activeEngine:'local-gap',reason:'虚构未识别片段'});
    speak({replayId:'expired-handle',replayRemainingMs:100});
  });
  const replay=page.getByRole('button',{name:'回听',exact:true});
  await page.getByText(/还有 2 段待处理/).waitFor();
  await page.getByText('虚构未识别片段').waitFor();
  await replay.waitFor({state:'hidden'});
  await page.evaluate(()=>speak({replayId:'clip-handle',replayRemainingMs:20000}));
  await replay.waitFor();
  assert.equal(await page.evaluate(()=>!!window.request || !!plays),false);
  assert.match(await replay.getAttribute('title'),/耳机/);
  await replay.click();
  await page.waitForFunction(()=>window.request?.num===1);
  assert.ok(await page.evaluate(()=>['taskId','caseId','proceedingId','sessionId'].every(k=>request.args[k]===owner[k]) &&
    request.args.replayId==='clip-handle'));
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await page.waitForFunction(()=>plays===1);
  await click(page,'停止回听');
  assert.ok(await page.evaluate(()=>audio.paused && !audio.src));
  await replay.click();
  await page.waitForFunction(()=>request.num===2);
  await click(page,'模拟二');
  await page.getByRole('button',{name:'上一场整理中',disabled:true}).waitFor();
  await page.evaluate(()=>{
    request.resolve('UklGRg==');
    speak({text:'晚到的末句',replayId:'late-handle',replayRemainingMs:5000});
    emit('progress',{pending:0,finished:false});
    for(const k of ['caseId','proceedingId','taskId','sessionId']) emit('progress',{[k]:'wrong',pending:0,finished:true});
  });
  await page.waitForFunction(key=>localStorage[key].includes('晚到的末句'),h);
  assert.equal((await read(page,h))[1].lines.length,0);
  assert.equal(await page.getByText(/虚构未识别片段|晚到的末句/).count(),0);
  await click(page,'模拟一');
  await page.getByRole('button',{name:'笔录整理中',disabled:true}).waitFor();
  assert.equal(await replay.count(),0);
  assert.equal(await page.evaluate(()=>plays),1);
  await page.evaluate(()=>emit('progress',{pending:0,finished:true}));
  await page.getByRole('button',{name:'录音',exact:true,disabled:false}).waitFor();
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/htask-|clip-handle|late-handle|replayId|UklGRg|audio\/wav/);
});

test('beta4 far field is opt-in for a single recording and review navigation follows the active session',async t=>{
  const page=await betaMicFixture(t);
  const menu=page.getByTitle('录音选项');
  const farField=page.getByRole('checkbox',{name:'远场收音'});
  await menu.click();
  assert.equal(await farField.isChecked(),false);
  await farField.check();
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>owner.farField),true);
  await menu.click();
  assert.ok(await farField.isDisabled() && await farField.isChecked());
  await menu.click();
  await page.evaluate(()=>{
    speak({text:'模拟待核第一句',reviewReason:'数字不一致'});
    speak({text:'模拟正常发言',reviewReason:null});
    speak({text:'模拟待核第二句',reviewReason:'否定表述不一致'});
  });
  const jump=page.getByTitle('跳至下一条待核发言');
  await jump.waitFor();
  assert.match(await jump.innerText(),/2 条待核/);
  for(const reason of ['数字不一致','否定表述不一致','数字不一致']){
    await jump.click();
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'待核 · '+reason);
  }
  await page.keyboard.press('Enter');
  const editor=page.getByLabel('核对发言文字');
  await editor.fill('模拟人工校对');
  await jump.click();
  assert.equal(await editor.inputValue(),'模拟人工校对');
  await editor.press('Enter');
  await page.waitForFunction(()=>document.querySelector('[title="跳至下一条待核发言"]')?.textContent.includes('1 条待核'));
  await jump.click();
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'待核 · 否定表述不一致');
  await click(page,'模拟二');
  await jump.waitFor({state:'hidden'});
  await page.getByRole('button',{name:'录音',exact:true}).waitFor();
  await menu.click();
  assert.equal(await farField.isChecked(),false);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>owner.farField),false);
  await click(page,'停止录音');
});

test('beta4 far field checks the local pack both in the menu and before recording',async t=>{
  const page=await betaMicFixture(t);
  const menu=page.getByTitle('录音选项');
  const farField=page.getByRole('checkbox',{name:'远场收音'});
  await page.evaluate(()=>{ window.livePack=false; });
  await menu.click();
  await page.getByText('请先下载「实时字幕与多人分段」',{exact:true}).waitFor();
  assert.ok(await farField.isDisabled());
  await menu.click();
  await page.evaluate(()=>{ window.livePack=true; });
  await menu.click();
  await farField.check();
  await page.evaluate(()=>{ window.livePack=false; });
  await click(page,'录音');
  await page.getByText(/远场收音依赖的语音包已不可用/).waitFor();
  assert.equal(await page.evaluate(()=>!!window.owner),false);
  await menu.click();
  assert.ok(await farField.isDisabled() && !await farField.isChecked());
});

test('beta4 local alerts are optional, temporary, evidence-linked and independent of auto answers',async t=>{
  const page=await betaMicFixture(t);
  await page.evaluate(async()=>{
    document.documentElement.dataset.theme='dark';
    const {backend}=await import('/src/lib/backend.ts');
    backend.readFileText=async path=>{window.opened=path;return {content:'虚构回单内容',isText:true}};
    window.mockSources=[
      {relPath:'材料二/模拟回单.txt',fileName:'模拟回单.txt',paraIndex:2,snippet:'虚构回单摘录'},
      {relPath:'已移除/模拟回单.txt',fileName:'模拟回单.txt',paraIndex:1,page:4,snippet:'虚构材料摘录'},
    ];
  });
  const menu=page.getByTitle('录音选项');
  const option=page.getByRole('checkbox',{name:'主动提醒',exact:true});
  await menu.click();
  assert.equal(await option.isChecked(),false);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>speak({text:'请被告说明付款情况。',reviewReason:null,alternativeText:null}));
  await page.getByText('请被告说明付款情况。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>commands.some(cmd=>cmd.includes('hearing_alert'))),false);
  await menu.click();
  await option.check();
  await page.getByText('本机规则提示 · 模拟模型未就绪',{exact:true}).waitFor();
  assert.equal(await page.getByText('未核验 · 主动提醒',{exact:true}).count(),0);
  await page.evaluate(()=>speak({}));
  await page.getByText('待核 · 数字不一致',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>!!window.lookup),false);
  await page.evaluate(()=>speak({text:'收到了30万元，但属于另一份合同。',speakerLabel:'对方代理人',
    speakerRole:'opposing',clusterId:'voice-2',reviewReason:null,alternativeText:null}));
  const panel=page.getByRole('region',{name:'本场主动提醒'});
  await panel.getByText('未核验 · 主动提醒',{exact:true}).waitFor();
  await panel.getByText('虚构回单摘录',{exact:true}).waitFor();
  assert.match(await panel.innerText(),/可追问/);
  assert.match(await panel.innerText(),/建议发言/);
  assert.match(await panel.innerText(),/原发言.*30万元/);
  assert.equal(await page.evaluate(()=>lookup),'收到了30万元，但属于另一份合同。');
  assert.equal(await page.evaluate(()=>commands.includes('infer_hearing_alert') || !!prompts.length),false);
  await panel.getByRole('button',{name:/模拟回单.txt.*第 4 页/}).click();
  await page.waitForFunction(()=>notice.includes('无法定位'));
  assert.equal(await page.evaluate(()=>!!window.opened),false);
  await panel.getByRole('button',{name:/模拟回单.txt.*第 3 段/}).click();
  await page.waitForFunction(()=>!!window.opened);
  assert.equal(await page.evaluate(()=>window.opened),'/demo/材料二/模拟回单.txt');
  await page.keyboard.press('Escape');
  await panel.getByRole('button',{name:/忽略提醒/}).click();
  await panel.waitFor({state:'hidden'});
  await click(page,'开启自动拟答');
  await page.getByRole('button',{name:'关闭主动提醒'}).click();
  await page.getByText('自动拟答开',{exact:true}).waitFor();
  await menu.click();
  await option.check();
  await click(page,'模拟二');
  await menu.click();
  assert.equal(await option.isChecked(),false);
  await page.waitForFunction(()=>commands.filter(cmd=>cmd==='stop_hearing_alerts').length===2);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/虚构回单摘录|本机规则提示|可追问/);
});

test('beta4 alert model settings in browser mode never invent a local installation',async t=>{
  const page=await open(t);
  await page.getByTitle('设置 (⌘,)').click();
  await click(page,'庭审与语音');
  const section=page.getByRole('region',{name:'主动提醒模型'});
  await section.getByText(/桌面端查看本机状态/).waitFor();
  assert.equal(await section.getByRole('button').count(),0);
  assert.doesNotMatch(await section.innerText(),/模型已安装|已检测到 llama-server/);
});

test('beta4 alert model settings only download on demand and resume visible background progress',async t=>{
  const page=await open(t);
  await page.setViewportSize({width:1024,height:680});
  await page.getByTitle('设置 (⌘,)').click();
  await page.getByText('庭审与语音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.checks=0;
    window.downloads=0;
    window.unexpected=[];
    window.model={runtimeReady:false,installed:false,downloading:false,downloadedBytes:0,totalBytes:6716356800};
    window.__TAURI_INTERNALS__={invoke:async cmd=>{
      if (cmd==='hearing_alert_model_status') {
        checks++;
        if(window.failCheck)throw Error('模拟读取失败');
        return {...model};
      }
      if (cmd==='download_hearing_alert_model') {
        downloads++;
        model.downloading=true;
        return new Promise((resolve,reject)=>{window.transfer={resolve,reject}});
      }
      unexpected.push(cmd);
      throw Error(cmd);
    }};
  });
  const section=page.getByRole('region',{name:'主动提醒模型'});
  const hearing=()=>click(page,'庭审与语音');
  await hearing();
  await section.getByText(/未检测到 llama-server/).waitFor();
  assert.match(await section.innerText(),/6\.72 GB/);
  const download=section.getByRole('button',{name:'下载模型',exact:true});
  await download.evaluate(button=>{button.click();button.click()});
  await page.waitForFunction(()=>!!window.transfer);
  assert.equal(await page.evaluate(()=>downloads),1);
  await page.evaluate(()=>{
    Object.assign(model,{downloading:false,downloadedBytes:3358178400});
    transfer.reject('模拟网络中断');
  });
  await section.getByText(/模拟网络中断/).waitFor();
  const resume=section.getByRole('button',{name:'继续下载'});
  await resume.waitFor();
  assert.match(await section.innerText(),/50%/);
  await resume.click();
  await page.waitForFunction(()=>downloads===2);
  await section.getByRole('button',{name:'下载中…',disabled:true}).waitFor();
  await click(page,'AI 模型');
  await section.waitFor({state:'hidden'});
  const backgroundChecks=await page.evaluate(()=>checks);
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(()=>checks),backgroundChecks);
  await page.evaluate(()=>{ model.downloadedBytes=model.totalBytes*0.75; });
  await hearing();
  await section.getByText(/75%/).waitFor();
  assert.equal(await page.evaluate(()=>downloads),2);
  await page.evaluate(()=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:true});
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const hiddenChecks=await page.evaluate(()=>checks);
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(()=>checks),hiddenChecks);
  await page.evaluate(()=>{
    document.documentElement.dataset.theme='dark';
    model.downloadedBytes=model.totalBytes+100000000; // Simulate an overshoot reported by another process.
    delete document.hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await section.getByText('下载完成，正在校验',{exact:true}).waitFor();
  assert.equal(await section.getByRole('progressbar').getAttribute('aria-valuenow'),'100');
  assert.ok((await section.innerText()).includes('6.72 / 6.72 GB · 100%'));
  assert.equal(await section.getByText('模型已安装',{exact:true}).count(),0);
  await page.evaluate(()=>{
    Object.assign(model,{installed:true,downloading:false,runtimeReady:true});
    transfer.resolve();
  });
  await section.getByText('模型已安装',{exact:true}).waitFor();
  assert.equal(await section.getByRole('button').count(),0);
  const finalChecks=await page.evaluate(()=>checks);
  await page.waitForTimeout(1700);
  assert.equal(await page.evaluate(()=>checks),finalChecks);
  assert.deepEqual(await page.evaluate(()=>unexpected.filter(cmd=>/hearing_alert|save_workspace|ai_model/.test(cmd))),[]);
  await click(page,'AI 模型');
  await page.evaluate(()=>{window.failCheck=true});
  await hearing();
  await section.getByText('无法确认本机模型状态。').waitFor();
  await page.evaluate(()=>{window.failCheck=false;model.runtimeReady=false});
  await section.getByRole('button',{name:'重新检查'}).click();
  await section.getByText(/未检测到 llama-server/).waitFor();
  assert.equal(await page.evaluate(()=>downloads),2);
});

test('beta4 delayed local alerts discard stale model replies and retain rules on failure',async t=>{
  const page=await betaMicFixture(t);
  await page.evaluate(()=>{
    const bridge=window.__TAURI_INTERNALS__;
    const invoke=bridge.invoke;
    window.jobs={start_hearing_alerts:[],hearing_alert_sources:[],infer_hearing_alert:[]};
    bridge.invoke=(name,args)=>Object.hasOwn(jobs,name)
      ? new Promise((resolve,reject)=>jobs[name].push({args,resolve,reject}))
      : invoke(name,args);
    window.line=n=>speak({clusterId:'mock-'+n,text:'请被告说明第'+n+'笔付款情况。',reviewReason:null,alternativeText:null});
  });
  const release=async(name,index,value,fail=false)=>{
    await page.waitForFunction(([key,i])=>!!jobs[key][i],[name,index]);
    await page.evaluate(async([key,i,result,failed])=>{
      jobs[key][i][failed?'reject':'resolve'](result);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    },[name,index,value,fail]);
  };
  const enable=async index=>{
    await page.getByTitle('录音选项').click();
    await page.getByRole('checkbox',{name:'主动提醒',exact:true}).check();
    await release('start_hearing_alerts',index,{ready:true,status:'模拟本机模型就绪'});
    await page.getByText('模拟本机模型就绪',{exact:true}).waitFor();
  };
  const queue=async index=>{
    await page.evaluate(n=>line(n),index+1);
    await release('hearing_alert_sources',index,[{fileName:'模拟回单.txt',relPath:'材料一/模拟回单.txt',paraIndex:0,snippet:'模拟凭据'+index}]);
    await page.waitForFunction(i=>!!jobs.infer_hearing_alert[i],index);
    const request=await page.evaluate(i=>jobs.infer_hearing_alert[i].args.request,index);
    assert.equal(request.text,'请被告说明第'+(index+1)+'笔付款情况。');
    assert.equal(request.cites[0].snippet,'模拟凭据'+index);
  };
  const answer=advice=>({advice,question:'模拟追问',statement:'模拟拟议发言'});
  const panel=page.getByRole('region',{name:'本场主动提醒'});
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>line(0));
  await page.getByText('请被告说明第0笔付款情况。',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>jobs.start_hearing_alerts.length),0);
  await enable(0);
  assert.equal(await page.evaluate(()=>jobs.hearing_alert_sources.length),0);
  await queue(0);
  await release('infer_hearing_alert',0,answer('本场模拟模型建议'));
  await panel.getByText('本场模拟模型建议',{exact:true}).waitFor();
  await queue(1);
  await release('infer_hearing_alert',1,'模拟推理失败',true);
  await page.getByText(/已保留核对提示/).waitFor();
  const fallback=panel.locator('article').filter({hasText:'第2笔付款情况'});
  await fallback.getByText('本机规则提示',{exact:true}).waitFor();
  assert.match(await fallback.innerText(),/先核对提问指向/);
  await queue(2);
  await page.getByTitle('修改本条识别文字').last().click();
  const edit=page.getByLabel('核对发言文字');
  await edit.fill('已更正，休庭。');
  await edit.press('Enter');
  await panel.waitFor({state:'hidden'});
  await release('infer_hearing_alert',2,answer('旧原文迟到建议'));
  assert.equal(await panel.count(),0);
  await queue(3);
  await page.getByRole('button',{name:'关闭主动提醒'}).click();
  await enable(1);
  await release('infer_hearing_alert',3,answer('关闭前迟到建议'));
  assert.equal(await panel.count(),0);
  await queue(4);
  await click(page,'模拟二');
  await page.getByRole('button',{name:'录音',exact:true}).waitFor();
  await enable(2);
  await release('infer_hearing_alert',4,answer('跨场迟到建议'));
  assert.equal(await panel.count(),0);
  assert.doesNotMatch(await page.locator('body').innerText(),/迟到建议|本场模拟模型建议/);
  assert.deepEqual(await page.evaluate(()=>[jobs.hearing_alert_sources.length,jobs.infer_hearing_alert.length,prompts.length]),[5,5,0]);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/迟到建议|本场模拟模型建议|模拟拟议发言/);
});

test('beta4 short reply menu fills drafts only, keeps candidates and requires manual saving',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    speak({shortSpeech:true,text:'无论可',alternativeText:'不认可',reviewReason:null,
      replayId:'manual-test',replayRemainingMs:30000});
    speak({text:'模拟长句待核内容'});
  });
  const menu=page.locator('details').filter({has:page.getByText('常用短答',{exact:true})});
  const input=page.getByLabel('核对发言文字');
  const pending=page.getByText('短句待核',{exact:true});
  await pending.waitFor();
  assert.equal(await menu.count(),0);
  await click(page,'待核 · 数字不一致');
  await input.waitFor();
  assert.equal(await menu.count(),0);
  await click(page,'取消');
  await pending.click();
  assert.equal(await menu.evaluate(el=>el.open),false);
  assert.equal(await input.inputValue(),'无论可');
  await page.getByRole('button',{name:/候选一/}).waitFor();
  await page.getByRole('button',{name:/候选二/}).waitFor();
  await page.getByRole('button',{name:'回听',exact:true}).waitFor();
  await input.fill('模拟手改草稿');
  await click(page,'常用短答');
  const options=menu.getByRole('button');
  assert.deepEqual(await options.allTextContents(),['认可','不认可','有异议','无异议','同意','不同意','有','没有']);
  assert.equal(await menu.locator('[aria-pressed], [aria-selected], [checked]').count(),0);
  assert.ok(await menu.evaluate(el=>el.scrollWidth<=el.clientWidth));
  assert.equal(await input.inputValue(),'模拟手改草稿');
  await click(page,'待核 · 数字不一致');
  assert.equal(await input.inputValue(),'模拟手改草稿');
  const fill=async text=>menu.getByRole('button',{name:text,exact:true}).click();
  await fill('有异议');
  await fill('无异议');
  assert.equal(await input.inputValue(),'无异议');
  await fill('恢复填入前的文字');
  assert.equal(await input.inputValue(),'模拟手改草稿');
  await fill('不同意');
  await click(page,'取消');
  await pending.waitFor();
  const original=(await read(page,h))[0].lines[0];
  assert.ok(original.shortSpeechPending && original.text==='无论可' && original.alternativeText==='不认可');
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await pending.click();
  assert.equal(await menu.evaluate(el=>el.open),false);
  await click(page,'常用短答');
  await fill('不认可');
  assert.equal(await input.inputValue(),'不认可');
  assert.ok((await read(page,h))[0].lines[0].shortSpeechPending);
  assert.equal(await page.evaluate(()=>prompts.length+plays),0);
  await click(page,'保存');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[0].text==='不认可',h);
  const saved=(await read(page,h))[0].lines[0];
  assert.ok(!saved.shortSpeechPending && !saved.alternativeText);
  await page.getByTitle('修改本条识别文字').first().click();
  await input.waitFor();
  assert.equal(await menu.count(),0);
  assert.equal(await page.evaluate(()=>prompts.length+plays),0);
});

test('beta4 a speech gap allows replay and explicit manual transcription without submitting a placeholder',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>speak({text:'〔未识别出文字〕',reviewReason:'请补录原话',speakerRole:'other',
    speakerLabel:'身份待核',clusterId:'unbound-fake',replayId:'tmp-gap',replayRemainingMs:29000,alternativeText:null}));
  await page.getByRole('button',{name:'待核 · 请补录原话'}).click();
  const input=page.getByLabel('核对发言文字');
  assert.equal(await input.inputValue(),'');
  await page.getByRole('button',{name:'回听',exact:true}).click();
  await page.waitForFunction(()=>window.request?.args?.replayId==='tmp-gap');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await input.fill('〔未识别出文字〕');
  await input.press('Enter');
  await input.waitFor();
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await input.fill('我方尚未收到货款。');
  await input.press('Enter');
  await page.getByText('我方尚未收到货款。',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'待核 · 请补录原话'}).count(),0);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/tmp-gap|UklGRg/);
});

test('beta4 continuous speech keeps one heading and joins numbers without inventing punctuation',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.say=(text,time,extra={})=>speak({text,time,clusterId:'reliable',speakerLabel:'证人甲',speakerRole:'other',
      alternativeText:null,reviewReason:null,...extra});
    say('我向广','10:10:01');
    say('州示例公司支付了35','10:10:03',{continuation:true});
    say('万元。','10:10:07',{continuation:true});
    say('另付七元。','10:10:09',{reviewReason:'数字不一致',alternativeText:'另付十元。',replayId:'clip-A',replayRemainingMs:30000});
    say('尾款未付。','10:10:11',{reviewReason:'否定表述不一致',alternativeText:'尾款已付。',replayId:'clip-B',replayRemainingMs:30000});
  });
  await page.getByText('待核 · 否定表述不一致',{exact:true}).waitFor();
  const copy=page.getByRole('button',{name:'复制',exact:true});
  await copy.click();
  const copied=await page.evaluate(()=>window.copied);
  assert.match(copied,/我向广州示例公司支付了35万元。/);
  assert.equal((copied.match(/证人甲：/g)||[]).length,1);
  assert.match(copied,/10:10:01.*【待核 · 数字不一致】另付七元。.*【待核 · 否定表述不一致】尾款未付。/);
  assert.doesNotMatch(copied,/另付十元|尾款已付/);
  assert.equal(await page.getByText('证人甲：',{exact:true}).count(),1);
  assert.equal(await page.getByText('10:10:01',{exact:true}).count(),1);
  assert.equal(await page.getByText('10:10:09',{exact:true}).count(),0);
  assert.equal(await page.getByRole('button',{name:'立即拟答',disabled:true}).count(),2);
  const replay=page.getByRole('button',{name:'回听',exact:true});
  assert.equal(await replay.count(),2);
  await replay.nth(1).click();
  await page.waitForFunction(()=>window.request?.args.replayId==='clip-B');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await click(page,'停止回听');
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('整理模拟发言');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  const prompt=await page.evaluate(()=>prompts[0]);
  assert.match(prompt,/我向广州示例公司支付了35万元。/);
  assert.doesNotMatch(prompt,/另付七元|尾款未付|另付十元|尾款已付/);
  await click(page,'待核 · 数字不一致');
  await page.getByLabel('核对发言文字').fill('人工修订七元。');
  await page.evaluate(()=>say('后来又收到一份回单。','10:10:14'));
  await click(page,'保存');
  await page.waitForFunction(key=>localStorage[key].includes('人工修订七元。'),h);
  assert.equal(await replay.count(),1);
  assert.equal(await page.getByText('待核 · 否定表述不一致',{exact:true}).count(),1);
  assert.equal(await page.getByText('证人甲：',{exact:true}).count(),1);
  const stored=(await read(page,h))[0].lines;
  assert.ok(stored.some(line=>line.text==='人工修订七元。') && stored.some(line=>line.text==='后来又收到一份回单。'));
  // Correct just the second part without reassigning the first or third.
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  await page.getByRole('button',{name:'更正第 2 条发言人',exact:true}).click();
  await page.getByPlaceholder('输入身份或保留 说话人 1').fill('证人乙');
  await click(page,'仅改此条');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[1].speaker==='证人乙：',h);
  const edited=(await read(page,h))[0].lines;
  assert.equal(edited[1].text,'人工修订七元。');
  assert.deepEqual(edited.map(line=>line.speaker),['证人甲：','证人乙：','证人甲：','证人甲：']);
  assert.equal(await page.getByText('证人甲：',{exact:true}).count(),2);
  assert.equal(await replay.count(),1);
  assert.ok(await page.getByText('证人乙：',{exact:true}).evaluate(el=>{
    const canvas=el.closest('section');
    return canvas.scrollWidth<=canvas.clientWidth;
  }));
});

test('beta4 continuous speech keeps changes of speaker, manual identity and separate recordings apart',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.turn=(text,extra={})=>speak({text,clusterId:'first',speakerLabel:'代理人',speakerRole:'other',time:'10:10:01',
      reviewReason:null,alternativeText:null,continuation:true,...extra});
    turn('首位发言');
    turn('同名不同人',{clusterId:'second'});
    turn('角色不同',{clusterId:'second',speakerRole:'ours'});
    turn('人工更正',{clusterId:'second',speakerRole:'ours',matchReason:'人工更正'});
    turn('身份待核',{clusterId:'unbound-test',speakerLabel:'身份待核'});
    turn('交叠发言',{clusterId:'unbound-2',speakerLabel:'多人待核'});
    turn('没有',{shortSpeech:true});
    turn('重新发言');
  });
  await page.getByText('重新发言',{exact:true}).waitFor();
  await click(page,'停止录音');
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>turn('新录音'));
  await page.waitForFunction(key=>localStorage[key].includes('新录音'),h);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  assert.equal((await page.evaluate(()=>copied)).split('\n').length,9);
  assert.equal((await read(page,h))[0].lines.length,9);
  assert.equal(await page.getByText('代理人：',{exact:true}).count(),6);
});

test('beta4 continuous speech rolls the last capture time through a 90 second monologue',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    const say=(time,text)=>speak({time,text,reviewReason:null,alternativeText:null});
    for(let i=0;i<=9;i++){
      const time=new Date((10*3600+i*10)*1000).toISOString().slice(11,19);
      say(time,'模拟第'+i+'段。');
    }
    say('10:02:01','停顿后继续。');
  });
  await page.waitForFunction(key=>localStorage[key].includes('停顿后继续。'),h);
  const lines=(await read(page,h))[0].lines;
  assert.equal(lines.length,2);
  assert.equal(lines[0].time,'10:00:00');
  assert.equal(lines[0].lastSpeechTime,'10:01:30');
  assert.equal(lines[1].time,'10:02:01');
  assert.equal(await page.getByText('审判长：',{exact:true}).count(),2);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  const printed=await page.evaluate(()=>copied.split('\n'));
  assert.equal(printed.length,2);
  assert.equal(printed[0],'- [10:00:00] **审判长：**'+Array.from({length:10},(_,i)=>'模拟第'+i+'段。').join(''));
});

test('beta4 third candidate stays in review until saved and can restore manual edits',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  await page.evaluate(()=>speak({additionalText:' 请被告说明是否已支付三元？ '}));
  const review=page.getByText('待核 · 数字不一致',{exact:true});
  await review.waitFor();
  assert.equal(await page.getByText(/候选三/).count(),0);
  await review.click();
  const field=page.getByLabel('核对发言文字');
  await field.fill('人工修订草稿');
  const pick=label=>page.getByRole('button',{name:new RegExp('^候选'+label)}).click();
  for (const [label,amount] of [['三','三元'],['二','九元'],['一','六元']]) {
    await pick(label);
    assert.equal(await field.inputValue(),'请被告说明是否已支付'+amount+'？');
  }
  await click(page,'恢复手改文字');
  assert.equal(await field.inputValue(),'人工修订草稿');
  await pick('三');
  const pending=(await read(page,h))[0].lines[0];
  assert.ok(pending.text.includes('六元') && pending.additionalText.includes('三元') && pending.reviewReason);
  assert.ok(await page.getByRole('button',{name:'立即拟答'}).isDisabled());
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  assert.doesNotMatch(await page.evaluate(()=>copied),/九元|三元|人工修订草稿/);
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('核对模拟记录');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  assert.doesNotMatch(await page.evaluate(()=>prompts[0]),/六元|九元|三元|人工修订草稿/);
  await click(page,'取消');
  await review.click();
  assert.equal(await field.inputValue(),'请被告说明是否已支付六元？');
  await pick('三');
  await click(page,'保存');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[0].text.includes('三元'),h);
  const saved=(await read(page,h))[0].lines[0];
  assert.ok(!saved.additionalText && !saved.alternativeText && !saved.reviewReason);
  await page.getByRole('button',{name:'立即拟答'}).click();
  await page.waitForFunction(()=>prompts.length===2);
  assert.match(await page.evaluate(()=>prompts[1]),/三元/);
  assert.doesNotMatch(await page.evaluate(()=>prompts[1]),/六元|九元/);
});

test('beta4 verified voice continuation keeps reviewed phrases in one paragraph without treating them as confirmed',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  await page.evaluate(()=>{
    window.phrase=(text,extra={})=>speak({text,clusterId:'verified-1',speakerLabel:'证人甲',speakerRole:'other',
      reviewReason:null,alternativeText:null,time:'11:02:03',...extra});
    phrase('我当时在场，收到了第一份合同。');
    phrase('之后还收到第二份。',{reviewReason:'发言人待核',voiceContinuation:true});
    phrase('我把它交给了财务。');
    phrase('我并未签收。',{reviewReason:'否定表述不一致'});
    phrase('当时我也在核对金额。');
    phrase('三十万',{shortSpeech:true,voiceContinuation:true,reviewReason:'发言人待核',replayId:'check-1',replayRemainingMs:25000});
    phrase('没付。',{shortSpeech:true,voiceContinuation:true,replayId:'check-2',replayRemainingMs:25000});
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===7,h);
  const rows=(await read(page,h))[0].lines;
  assert.ok(rows.every(row=>row.speaker==='证人甲：' && row.clusterId==='verified-1'));
  assert.ok(rows.slice(-2).every(row=>row.voiceContinuation && row.shortSpeechPending));
  const header=page.getByText('证人甲：',{exact:true});
  assert.equal(await header.count(),1);
  const pick=page.getByLabel('选择本段发言');
  await pick.waitFor();
  assert.equal(await pick.locator('option').count(),7);
  const answer=page.getByRole('button',{name:'立即拟答',exact:true});
  assert.equal(await answer.count(),1);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  const copied=await page.evaluate(()=>window.copied);
  assert.equal(copied.split('\n').length,1);
  assert.match(copied,/【短句待核】三十万.*【短句待核】没付/);
  assert.doesNotMatch(copied,/身份待核|发言人待核/);
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('核对这段模拟发言');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  assert.doesNotMatch(await page.evaluate(()=>prompts[0]),/第二份|并未签收|三十万|没付/);
  await page.getByText('三十万',{exact:true}).click();
  assert.ok(await answer.isDisabled());
  await click(page,'回听');
  await page.waitForFunction(()=>window.request?.args.replayId==='check-1');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await click(page,'取消');
  await page.evaluate(()=>{document.documentElement.dataset.theme='dark';phrase('当时就在财务室里。');});
  await page.getByText('当时就在财务室里。',{exact:true}).waitFor();
  assert.equal(await header.count(),1);
  await page.getByText('没付。',{exact:true}).click();
  assert.ok(await answer.isDisabled());
  await click(page,'回听');
  await page.waitForFunction(()=>window.request?.args.replayId==='check-2');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await page.getByLabel('核对发言文字').fill('尚未付款。');
  await click(page,'保存');
  await page.waitForFunction(key=>localStorage[key].includes('尚未付款。'),h);
  assert.equal(await header.count(),1);
  assert.ok(await pick.evaluate(el=>el.closest('section').scrollWidth<=el.closest('section').clientWidth));
  await page.evaluate(()=>phrase('不明发言',{shortSpeech:true}));
  await page.getByText('身份待核：',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>prompts.length),1);
});

test('beta4 a compact unassigned filler has its own speaker, time, replay and correction',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    speak({text:'请被告说明付款情况。',time:'10:15:01',reviewReason:null,alternativeText:null});
    speak({text:'嗯。',time:'10:15:05',shortSpeech:true,reviewReason:null,alternativeText:null,
      clusterId:'unbound-1',speakerLabel:'身份待核',speakerRole:'other',replayId:'interjection',replayRemainingMs:25000});
  });
  const brief=page.getByRole('group',{name:'独立短句，身份待核'});
  await brief.waitFor();
  assert.ok((await brief.boundingBox()).height<34);
  await page.getByRole('button',{name:'复制',exact:true}).click();
  assert.equal((await page.evaluate(()=>copied.split('\n')))[1],'- [10:15:05] **身份待核：**【短句待核】嗯。');
  await brief.getByRole('button',{name:'回听'}).click();
  await page.waitForFunction(()=>request.args.replayId==='interjection');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await brief.getByText('嗯。',{exact:true}).click();
  const edit=page.getByLabel('核对发言文字');
  await edit.fill('嗯。已人工核对。');
  await edit.press('Enter');
  await page.waitForFunction(key=>localStorage[key].includes('已人工核对'),h);
  const rows=(await read(page,h))[0].lines;
  assert.equal(rows.length,2);
  assert.equal(rows[1].speaker,'身份待核：');
  assert.notEqual(rows[0].clusterId,rows[1].clusterId);
  assert.equal(rows[1].role,'other');
});

test('beta4 voice backfill uses only native unbound ids and never replays earlier AI prompts',async t=>{
  const page=await betaMicFixture(t);
  await page.getByTitle('录音选项').click();
  await page.getByRole('checkbox',{name:'主动提醒',exact:true}).check();
  await click(page,'开启自动拟答');
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.unbound=(id,text,extra={})=>speak({text,clusterId:'unbound-'+id,speakerLabel:'身份待核',speakerRole:'other',
      time:'10:10:01',reviewReason:'发言人待核',alternativeText:null,replayId:'clip-'+id,replayRemainingMs:29000,...extra});
    unbound('a','请被告说明付款情况。');
    unbound('b','在',{shortSpeech:true,reviewReason:'同音字待核',alternativeText:'再'});
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===2,h);
  const original=(await read(page,h))[0].lines;
  assert.deepEqual(original.map(line=>line.clusterId),['unbound-a','unbound-b']);
  await page.evaluate(()=>speak({text:'我已提交了合同。',time:'10:10:04',speakerLabel:'我方',speakerRole:'ours',
    clusterId:'ours-vp',reviewReason:'数字不一致',backfillClusters:['unbound-a','unbound-b']}));
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===3,h);
  const recovered=(await read(page,h))[0].lines;
  assert.deepEqual(recovered.map(line=>line.id).slice(0,2),original.map(line=>line.id));
  assert.ok(recovered.every(line=>line.speaker==='我方：' && line.role==='ours' && line.clusterId==='ours-vp'));
  assert.ok(!recovered[0].reviewReason && recovered[1].shortSpeechPending && recovered[1].reviewReason==='同音字待核');
  assert.equal(await page.getByText('我方：',{exact:true}).count(),1);
  await page.getByText('在',{exact:true}).click();
  await page.getByRole('button',{name:/候选二/}).waitFor();
  await page.getByRole('button',{name:'回听',exact:true}).last().click();
  await page.waitForFunction(()=>window.request?.args.replayId==='clip-b');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await click(page,'取消');
  assert.equal(await page.evaluate(()=>prompts.length || commands.includes('hearing_alert_sources')),false);
  await page.evaluate(()=>unbound('manual','证人此前陈述。'));
  await page.getByText('身份待核：',{exact:true}).click();
  await page.getByPlaceholder('输入身份或保留 说话人 1').fill('手动证人');
  await click(page,'仅改此条');
  await page.evaluate(()=>{
    unbound('not-listed','另一人发言。');
    speak({text:'确认片段。',speakerLabel:'我方',speakerRole:'ours',clusterId:'ours-vp',
      reviewReason:null,alternativeText:null,backfillClusters:['unbound-manual']});
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===6,h);
  const rows=(await read(page,h))[0].lines;
  assert.equal(rows[3].speaker,'手动证人：');
  assert.equal(rows[4].speaker,'身份待核：');
  await click(page,'停止录音');
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>speak({text:'下一次录音。',clusterId:'ours-vp',speakerRole:'ours',speakerLabel:'我方',
    reviewReason:null,alternativeText:null,backfillClusters:['unbound-not-listed']}));
  await page.waitForFunction(key=>localStorage[key].includes('下一次录音。'),h);
  assert.equal((await read(page,h))[0].lines[4].speaker,'身份待核：');
});

test('beta4 single speaker locally binds only one recording and leaves overlaps separate',async t=>{
  const page=await betaMicFixture(t);
  const menu=page.getByTitle('录音选项');
  const option=page.getByRole('checkbox',{name:'单人连续发言',exact:true});
  await menu.click();
  assert.equal(await option.isChecked(),false);
  await option.check();
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await menu.click();
  assert.ok(await option.isChecked() && await option.isDisabled());
  await menu.click();
  await page.evaluate(()=>{
    window.sayOne=(text,extra={})=>speak({text,clusterId:'ours-vp',speakerLabel:'我方',speakerRole:'ours',
      reviewReason:null,alternativeText:null,...extra});
    sayOne('单人模拟开头。');
    sayOne('在',{speakerLabel:'身份待核',clusterId:'unbound-1',shortSpeech:true,replayId:'solo-clip',replayRemainingMs:27000});
    sayOne('不',{clusterId:'another',shortSpeech:true});
    sayOne('连续发言后半段。',{clusterId:'unexpected',speakerRole:'judge',speakerLabel:'审判长'});
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===4,h);
  const first=(await read(page,h))[0].lines;
  assert.ok(first.every(line=>line.speaker==='发言人：' && line.role==='other' && line.clusterId===first[0].clusterId));
  assert.equal(await page.getByText('发言人：',{exact:true}).count(),1);
  await page.getByText('在',{exact:true}).click();
  await click(page,'回听');
  await page.waitForFunction(()=>window.request?.args.replayId==='solo-clip');
  await page.evaluate(()=>request.resolve('UklGRg=='));
  await click(page,'取消');
  await page.getByText('发言人：',{exact:true}).click();
  await page.getByPlaceholder('输入身份或保留 说话人 1').fill('独自陈述人');
  await click(page,'全篇同步');
  await page.evaluate(()=>{
    sayOne('改名后继续发言。');
    sayOne('混合发言。',{reviewReason:'多人同时发言'});
    sayOne('〔未识别出文字〕',{reviewReason:'请补录原话'});
    sayOne('再次单人陈述。');
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===8,h);
  const rows=(await read(page,h))[0].lines;
  assert.equal(rows[4].speaker,'独自陈述人：');
  assert.equal(rows[7].speaker,'独自陈述人：');
  assert.ok(rows.slice(5,7).every(line=>!line.singleSpeaker && line.speaker==='身份待核：'));
  assert.equal(await page.evaluate(()=>commands.includes('relabel_hearing_cluster')),false);
  await click(page,'停止录音');
  await menu.click();
  assert.equal(await option.isChecked(),false);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>sayOne('恢复自动分人。'));
  await page.waitForFunction(key=>localStorage[key].includes('恢复自动分人。'),h);
  assert.equal((await read(page,h))[0].lines.at(-1).speaker,'我方：');
});

test('beta4 speaker presets distinguish identity-only review from disputed words',async t=>{
  const unknown={speaker:'身份待核：',role:'other',recordingId:'fixture-recording',time:'09:01:00'};
  const lines=[
    {...unknown,id:'opening',clusterId:'unbound-opening',text:'现补充说明。',reviewReason:'发言人待核'},
    {...unknown,id:'amount',clusterId:'unbound-amount',text:'金额三元。',reviewReason:'数字不一致',
      alternativeText:'金额四元。',additionalText:'金额五元。'},
    {...unknown,id:'short',clusterId:'unbound-short',text:'未付。',reviewReason:'发言人待核',shortSpeechPending:true},
  ];
  const page=await open(t,{[h]:[{...session,lines}]});
  await page.setViewportSize({width:1024,height:680});
  await click(page,'庭审辅助');
  const correct=async(index,label,role)=>{
    await page.getByText('身份待核：',{exact:true}).first().click();
    await page.getByRole('button',{name:label,exact:true}).click();
    await click(page,'仅改此条');
    await page.waitForFunction(([key,i,expected])=>JSON.parse(localStorage[key])[0].lines[i].speaker===expected,
      [h,index,label+'：']);
    const row=(await read(page,h))[0].lines[index];
    assert.equal(row.role,role);
    assert.equal(row.matchReason,'人工更正');
    assert.equal(row.text,lines[index].text);
    return row;
  };
  const opening=await correct(0,'我方代理人','ours');
  assert.ok(!opening.reviewReason && !opening.shortSpeechPending);
  assert.equal(await page.getByText('身份待核：',{exact:true}).count(),2);
  const amount=await correct(1,'对方代理人','opposing');
  assert.equal(amount.reviewReason,lines[1].reviewReason);
  assert.equal(amount.alternativeText,lines[1].alternativeText);
  assert.equal(amount.additionalText,lines[1].additionalText);
  const short=await correct(2,'我方代理人','ours');
  assert.ok(short.shortSpeechPending);
  assert.equal(await page.getByRole('button',{name:'立即拟答',disabled:true}).count(),2);
  assert.equal(await page.getByRole('button',{name:'立即拟答',disabled:false}).count(),1);
  await page.reload();
  await page.getByTitle('手动编辑案件基本信息').waitFor();
  await click(page,'庭审辅助');
  await page.getByText('对方代理人：',{exact:true}).waitFor();
  const saved=(await read(page,h))[0].lines;
  assert.deepEqual(saved.map(row=>row.role),['ours','opposing','ours']);
  assert.ok(!saved[0].reviewReason && saved[1].reviewReason==='数字不一致' && saved[2].shortSpeechPending);
});

for(const {name,stage,role,caseNumber,court,labels,inline,sidebar} of [
  {name:'civil trial',stage:'一审',role:'我方为被告',caseNumber:'（2026）测试民初11号',
    labels:['原告','被告'],inline:['原告','opposing'],sidebar:['被告','ours']},
  {name:'civil appeal',stage:'二审',role:'我方为被上诉人（原审原告）',caseNumber:'（2026）测试民终12号',
    labels:['上诉人','被上诉人'],inline:['被上诉人','ours'],sidebar:['上诉人','opposing']},
  {name:'criminal trial',stage:'刑事一审',role:'我方为被告人',
    labels:['公诉人','辩护人','被告人'],inline:['辩护人','ours'],sidebar:['被告人','ours']},
  {name:'commercial arbitration',stage:'商事仲裁',role:'我方为被申请人',
    labels:['首席仲裁员','仲裁秘书'],inline:['首席仲裁员','judge'],sidebar:['仲裁秘书','other']},
  {name:'labor arbitration',stage:'劳动仲裁',role:'我方为劳动者',
    labels:['劳动者','用人单位','书记员'],inline:['劳动者','ours'],sidebar:['用人单位','opposing']},
  {name:'criminal number with generic stage',stage:'一审',role:'我方代理人',caseNumber:'（2026）测试刑初123号',
    labels:['公诉人','辩护人','被告人'],inline:['我方代理人','ours'],sidebar:['对方代理人','opposing']},
  {name:'labor commission with generic stage',stage:'仲裁',role:'我方为申请人',court:'示例劳动人事争议仲裁委员会',
    labels:['劳动者','用人单位','书记员'],inline:['书记员','other'],sidebar:['我方代理人','ours']},
]){
  test('beta4 speaker presets in transcript and sidebar: '+name,async t=>{
    const proc={...first,stage,role,caseNumber:caseNumber||'',court:court||''};
    const row={id:'voice',speaker:'说话人 1：',role:'other',clusterId:'fixture-voice',
      text:'本条用于模拟身份更正。',time:'10:06:08',recordingId:'fixture-recording'};
    const page=await open(t,{[p]:[proc],[a]:proc.id,[h]:[{...session,lines:[row]}]});
    await page.setViewportSize({width:1024,height:680});
    await click(page,'庭审辅助');
    const checkMenu=async(input,[selected,expectedRole],save)=>{
      for(const label of [...new Set(['我方代理人','对方代理人',...labels,selected])]){
        await page.getByRole('button',{name:label,exact:true}).click();
        assert.equal(await input.inputValue(),label,name+' '+label);
      }
      await page.getByRole('button',{name:selected,exact:true}).click();
      await page.getByRole('button',{name:save,exact:true}).click();
      await page.waitForFunction(([key,label])=>JSON.parse(localStorage[key])[0].lines[0].speaker===label,[h,selected+'：']);
      const saved=(await read(page,h))[0].lines[0];
      assert.equal(saved.role,expectedRole,name+' '+selected);
      assert.equal(saved.clusterId,row.clusterId);
      assert.equal(saved.text,row.text);
    };
    await page.getByText('说话人 1：',{exact:true}).click();
    await checkMenu(page.getByPlaceholder('输入身份或保留 说话人 1'),inline,'全篇同步');
    await page.getByRole('button',{name:/说话人.*1/}).last().click();
    await click(page,'改身份');
    const input=page.getByRole('button',{name:'确定',exact:true}).locator('..').getByRole('textbox');
    await checkMenu(input,sidebar,'确定');
  });
}

test('beta4 speaker presets share manual profile overrides only within the current hearing',async t=>{
  const key=h.replace(first.id,second.id);
  const sessions=['模拟甲场','模拟乙场'].map((title,index)=>({
    ...session,id:'preset-'+index,title,
    lines:[{id:'part-'+index,clusterId:'fixture-'+index,role:'other',speaker:'说话人 '+(index+1)+'：',
      time:'10:05:01',text:'模拟材料未改动。'}]
  }));
  const page=await open(t,{[a]:second.id,[key]:sessions});
  await page.setViewportSize({width:1024,height:680});
  await click(page,'庭审辅助');
  const type=page.getByLabel('身份建议类型',{exact:true});
  const choice=label=>page.getByRole('button',{name:label,exact:true});
  const confirmAuto=async()=>{
    await type.waitFor();
    assert.equal(await type.inputValue(),'');
    assert.equal(await type.locator('option:checked').textContent(),'自动 · 民事二审');
    await choice('被上诉人').waitFor();
    assert.equal(await choice('劳动者').count(),0);
    assert.equal(await choice('仲裁秘书').count(),0);
  };
  await click(page,'说话人 1：');
  await confirmAuto();
  await type.selectOption('commercial');
  await choice('仲裁秘书').waitFor();
  assert.equal(await choice('被上诉人').count(),0);
  await page.keyboard.press('Escape');
  await type.waitFor({state:'hidden'});
  await page.getByRole('button',{name:/说话人.*1/}).last().click();
  await click(page,'改身份');
  assert.equal(await type.inputValue(),'commercial');
  await choice('首席仲裁员').waitFor();
  await type.selectOption('labor');
  await choice('劳动者').waitFor();
  assert.equal(await choice('仲裁秘书').count(),0);
  await click(page,'模拟乙场');
  await click(page,'说话人 2：');
  await confirmAuto();
  await type.selectOption('criminalAppeal');
  await choice('检察员').waitFor();
  await choice('上诉人（原审被告人）').waitFor();
  await click(page,'模拟甲场');
  await click(page,'说话人 1：');
  assert.equal(await type.inputValue(),'labor');
  await choice('用人单位').waitFor();
  await type.selectOption('');
  await confirmAuto();
  assert.deepEqual(await read(page,key),sessions);
  assert.deepEqual(await read(page,p),[first,second]);
});

test('beta4 candidate sources follow their original slots, never enter prompts and clear after confirmation',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  await page.evaluate(()=>speak({additionalText:'请被告说明是否已支付三元？',
    candidateSources:['实时字幕、Whisper','','SenseVoice']}));
  const review=page.getByText('待核 · 数字不一致',{exact:true});
  await review.waitFor();
  assert.equal(await page.getByText('SenseVoice',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await review.click();
  const candidate=name=>page.getByRole('button',{name:new RegExp('^候选'+name)});
  await candidate('一').getByText('实时字幕、Whisper',{exact:true}).waitFor();
  await candidate('三').getByText('SenseVoice',{exact:true}).waitFor();
  assert.doesNotMatch(await candidate('二').innerText(),/SenseVoice|Whisper/);
  await candidate('三').click();
  await page.getByRole('button',{name:'复制',exact:true}).click();
  assert.doesNotMatch(await page.evaluate(()=>copied),/SenseVoice|Whisper|三元|九元/);
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('请核对这段发言');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  assert.doesNotMatch(await page.evaluate(()=>prompts[0]),/SenseVoice|Whisper|三元|六元|九元/);
  await click(page,'保存');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[0].text.includes('三元'),h);
  const confirmed=(await read(page,h))[0].lines[0];
  assert.ok(!confirmed.candidateSources && !confirmed.alternativeText && !confirmed.additionalText && !confirmed.reviewReason);
  assert.equal(await page.evaluate(()=>prompts.length),1);
  await page.evaluate(()=>speak({text:'普通发言。',clusterId:'plain',reviewReason:null,alternativeText:null,
    candidateSources:['不可显示的来源','','']}));
  await page.waitForFunction(key=>localStorage[key].includes('普通发言。'),h);
  assert.doesNotMatch(await page.evaluate(key=>localStorage[key],h),/不可显示的来源|SenseVoice|Whisper/);
});

test('beta4 hearing profile follows live user overrides and preserves manually named speakers',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.bench=(clusterId,text,extra={})=>speak({clusterId,text,speakerLabel:'审判长 / 法官',
      reviewReason:null,alternativeText:null,...extra});
    bench('first','请被告说明此前情况。');
  });
  await page.getByText('审判长：',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await click(page,'开启自动拟答');
  await page.evaluate(()=>{
    bench('criminal','请被告人说明情况？');
    bench('civil','请被告说明货款。');
  });
  await page.waitForFunction(()=>prompts.length===1);
  assert.match(await page.evaluate(()=>prompts[0]),/请被告说明货款/);
  await page.getByText('审判长：',{exact:true}).first().click();
  await page.getByLabel('身份建议类型',{exact:true}).selectOption('commercial');
  await page.getByPlaceholder('输入身份或保留 说话人 1').fill('人工确认的主持人');
  await click(page,'全篇同步');
  await page.getByText('人工确认的主持人：',{exact:true}).waitFor();
  await page.evaluate(()=>{
    bench('arbitration','请被告说明本案事实。',{relabelCluster:['first','审判长 / 法官','judge']});
    bench('other','请仲裁秘书确认记录。');
    bench('manual','手动标注。',{speakerLabel:'审判长',matchReason:'人工更正'});
  });
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===6,h);
  const rows=(await read(page,h))[0].lines;
  assert.deepEqual(rows.map(row=>row.speaker),['人工确认的主持人：','审判长：','审判长：','仲裁员：','仲裁员：','审判长：']);
  assert.equal(await page.evaluate(()=>prompts.length),1);
});

test('beta4 hearing profile covers imported labels without automatic requests',async t=>{
  const page=await open(t,{[p]:[{...first,stage:'劳动仲裁',role:'劳动者'}],
    clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'api',aiBaseUrl:'http://127.0.0.1:11434/v1',
      aiModel:'mock',autoAnalyzeCase:false,autoOcr:false}});
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    window.requests=[];
    backend.runPiQuery=async req=>{requests.push(req.query);return {verifiedText:'虚构回复',cites:[]}};
    backend.getHearingEngineStatus=async()=>({activeModelId:'fixture'});
    backend.pickAudioFile=async()=>'/mock/simulated.wav';
    backend.transcribeImportedAudio=async()=>[
      {speakerRole:'other',speakerLabel:'说话人 7',clusterId:'c1',text:'模拟指令。',time:'09:00:00'},
      {speakerRole:'judge',speakerLabel:'审判长 / 法官',clusterId:'c1',text:'请劳动者陈述。',time:'09:00:02',
        relabelCluster:['c1','审判长 / 法官','judge']},
      {speakerRole:'judge',speakerLabel:'模拟主持人',clusterId:'c2',text:'请劳动者回答。',time:'09:00:04',matchReason:'人工更正'}
    ];
  });
  await click(page,'庭审辅助');
  await click(page,'开启自动拟答');
  await click(page,'导入录音转写');
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===4,h);
  assert.deepEqual((await read(page,h))[0].lines.map(row=>row.speaker),['审判长：','仲裁员：','仲裁员：','模拟主持人：']);
  assert.equal(await page.evaluate(()=>requests.length),0);
  const note=page.getByPlaceholder(/^也可手工补充/);
  await note.fill('请用人单位说明付款情况。');
  await note.press('Enter');
  await note.fill('请劳动者说明工资情况。');
  await note.press('Enter');
  await page.waitForFunction(()=>requests.length===1);
  assert.match(await page.evaluate(()=>requests[0]),/劳动者说明工资/);
});

async function betaRetryFixture(t) {
  const page=await betaMicFixture(t);
  await page.evaluate(()=>{
    const bridge=window.__TAURI_INTERNALS__;
    const invoke=bridge.invoke;
    window.retries=[];
    bridge.invoke=(cmd,args)=>cmd==='retry_hearing_clip'
      ? new Promise((resolve,reject)=>retries.push({args,resolve,reject}))
      : invoke(cmd,args);
    window.retryTurn=(id,ms=1800)=>speak({text:'模拟原句'+id,reviewReason:'模拟分歧'+id,
      clusterId:'voice-'+id,alternativeText:null,replayId:'clip-'+id,replayRemainingMs:30000,recognitionDelayMs:ms});
  });
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  const button=name=>page.getByRole('button',{name,exact:true});
  const retry=button('重新识别');
  const field=page.getByLabel('核对发言文字');
  const start=async(id,index)=>{
    await click(page,'待核 · 模拟分歧'+id);
    await field.waitFor();
    assert.equal(await page.evaluate(()=>retries.length),index);
    await retry.click();
    await page.waitForFunction(i=>!!retries[i],index);
    assert.ok(await button('正在重新识别…').isDisabled());
    const bound=await page.evaluate(i=>{
      const args=retries[i].args;
      return ['taskId','caseId','proceedingId','sessionId'].every(k=>args[k]===owner[k]) && args.replayId;
    },index);
    assert.equal(bound,'clip-'+id);
  };
  const finish=(index,text)=>page.evaluate(async([i,result])=>{
    retries[i].resolve(result);
    await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
  },[index,text]);
  return {page,button,retry,field,start,finish};
}

test('beta4 clip retry is explicit, displays latency and requires a separate draft and save action',async t=>{
  const {page,button,retry,field,start,finish}=await betaRetryFixture(t);
  assert.equal(await page.getByText(/^上段转写/).count(),0);
  await page.evaluate(()=>retryTurn('甲',2468));
  await page.getByText('上段转写 2.5 秒',{exact:true}).waitFor();
  assert.equal(await retry.count(),0);
  await start('甲',0);
  await field.fill('等待期间的手改草稿');
  await finish(0,'  请被告说明重识别内容。  ');
  await page.getByText('本机重识别 · 待核',{exact:true}).waitFor();
  assert.equal(await field.inputValue(),'等待期间的手改草稿');
  await button('填入草稿').click();
  assert.equal(await field.inputValue(),'请被告说明重识别内容。');
  await button('恢复原草稿').click();
  assert.equal(await field.inputValue(),'等待期间的手改草稿');
  await button('填入草稿').click();
  await button('复制').click();
  assert.match(await page.evaluate(()=>copied),/【待核 · 模拟分歧甲】模拟原句甲/);
  assert.doesNotMatch(await page.evaluate(()=>copied+JSON.stringify(localStorage)),/重识别内容|手改草稿|clip-甲/);
  assert.ok(await button('立即拟答').isDisabled());
  assert.equal(await page.evaluate(()=>prompts.length+plays),0);
  const chat=page.getByPlaceholder(/^结合当前庭审笔录/);
  await chat.fill('核对测试笔录');
  await chat.press('Enter');
  await page.waitForFunction(()=>prompts.length===1);
  assert.doesNotMatch(await page.evaluate(()=>prompts[0]),/模拟原句甲|重识别内容|手改草稿/);
  await button('保存').click();
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines[0].text==='请被告说明重识别内容。',h);
  assert.ok(!(await read(page,h))[0].lines[0].reviewReason);
  assert.equal(await page.evaluate(()=>prompts.length),1);
  await page.getByTitle('修改本条识别文字').click();
  assert.equal(await retry.count(),0);
  await button('取消').click();
  await button('停止录音').click();
  await page.getByText(/^上段转写/).waitFor({state:'hidden'});
});

test('beta4 clip retry discards late replies on editor change, clip expiry and recording stop',async t=>{
  const {page,button,retry,field,start,finish}=await betaRetryFixture(t);
  await page.clock.install();
  await page.evaluate(()=>{retryTurn('甲',1400);retryTurn('乙',3600)});
  await page.getByText('上段转写 3.6 秒',{exact:true}).waitFor();
  await start('甲',0);
  await start('乙',1);
  const assertNoLeak=async draft=>{
    assert.equal(await field.inputValue(),draft);
    assert.equal(await button('填入草稿').count(),0);
    assert.doesNotMatch(await page.evaluate(()=>document.body.innerText+JSON.stringify(localStorage)),/迟到结果|clip-[甲乙丙丁]/);
    assert.equal(await page.evaluate(()=>prompts.length+plays),0);
  };
  await finish(0,'甲段迟到结果');
  await assertNoLeak('模拟原句乙');
  assert.ok(await button('正在重新识别…').isDisabled());
  await page.clock.fastForward(31000);
  await button('正在重新识别…').waitFor({state:'hidden'});
  await finish(1,'过期迟到结果');
  await assertNoLeak('模拟原句乙');
  assert.equal(await retry.count(),0);
  await button('取消').click();
  await page.evaluate(()=>retryTurn('丙'));
  await start('丙',2);
  await button('停止录音').click();
  await page.getByRole('button',{name:'录音',exact:true}).waitFor();
  assert.equal(await retry.count(),0);
  await button('录音').click();
  await button('停止录音').waitFor();
  assert.equal(await page.getByText(/^上段转写/).count(),0);
  await page.evaluate(()=>retryTurn('丁'));
  await start('丁',3);
  await finish(2,'停录后迟到结果');
  await assertNoLeak('模拟原句丁');
  await finish(3,'当前片段的新结果');
  await button('填入草稿').click();
  assert.equal(await field.inputValue(),'当前片段的新结果');
  await button('取消').click();
  assert.deepEqual((await read(page,h))[0].lines.map(row=>row.text),['模拟原句甲','模拟原句乙','模拟原句丙','模拟原句丁']);
  assert.equal(await page.evaluate(()=>prompts.length),0);
});

test('beta4 continued speaker can be traced to the earlier statement without splitting the paragraph',async t=>{
  const page=await betaMicFixture(t);
  await page.getByTitle('录音选项').click();
  await page.getByRole('checkbox',{name:'主动提醒',exact:true}).check();
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{
    window.tell=(text,time)=>speak({text,time,reviewReason:null,alternativeText:null,
      clusterId:'speaker-A',speakerRole:'opposing',speakerLabel:'对方代理人'});
    tell('我方没有收到30万元。','10:01:00');
  });
  await page.waitForFunction(()=>window.lookup==='我方没有收到30万元。');
  await page.evaluate(()=>tell('说明一下，我们已经收到三十万元货款。','10:01:08'));
  const panel=page.getByRole('region',{name:'本场主动提醒'});
  await panel.getByText('同一发言人的表述可能有变化',{exact:true}).waitFor();
  const jump=panel.getByRole('button',{name:/定位前文 · 10:01:00/});
  assert.match(await jump.innerText(),/没有收到30万元/);
  await jump.click();
  assert.equal(await page.getByText('对方代理人：',{exact:true}).count(),1);
  assert.match(await page.evaluate(()=>document.activeElement.innerText),/没有收到30万元/);
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await click(page,'停止录音');
});

test('beta4 local alert scheduling preempts obsolete inference and rejects late or expired results',async t=>{
  const page=await betaMicFixture(t);
  await page.clock.install();
  await page.evaluate(()=>{
    window.decode=[]; window.lookupJobs=[]; window.cancelled=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
      if(cmd==='start_hearing_alerts') return Promise.resolve({ready:true,status:'模拟本机已就绪'});
      if(cmd==='hearing_alert_sources') return new Promise(resolve=>lookupJobs.push({args,resolve}));
      if(cmd==='infer_hearing_alert') return new Promise(resolve=>decode.push({args,resolve}));
      if(cmd==='stop_hearing_alerts' && args.requestId){ cancelled.push(args.requestId); return Promise.resolve(); }
      return invoke(cmd,args);
    };
    window.emitAdvice=(id,judge=false)=>speak({clusterId:'cluster-'+id,
      speakerRole:judge?'judge':'opposing',speakerLabel:judge?'审判长':'对方代理人',
      text:judge?'请被告说明第'+id+'笔付款情况。':'我收到了第'+id+'笔款项。',reviewReason:null,alternativeText:null});
    window.suggestion=advice=>({advice,question:'模拟追问',statement:'请核实。'});
  });
  await page.getByTitle('录音选项').click();
  await page.getByRole('checkbox',{name:'主动提醒',exact:true}).check();
  await page.getByText('模拟本机已就绪').waitFor();
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>emitAdvice(1));
  await page.waitForFunction(()=>lookupJobs.length===1);
  await page.evaluate(()=>lookupJobs[0].resolve([]));
  await page.waitForFunction(()=>decode.length===1);
  await page.evaluate(()=>{emitAdvice(2);emitAdvice(3,true)});
  await page.waitForFunction(()=>lookupJobs.length===3);
  await page.evaluate(()=>lookupJobs.find(x=>x.args.text.includes('第2笔')).resolve([]));
  assert.equal(await page.evaluate(()=>decode.length),1);
  await page.evaluate(()=>lookupJobs.find(x=>x.args.text.includes('第3笔')).resolve([]));
  await page.waitForFunction(()=>decode.length===2);
  assert.equal(await page.evaluate(()=>cancelled[0]===decode[0].args.requestId),true);
  assert.equal(await page.evaluate(()=>decode[1].args.request.role),'judge');
  await page.evaluate(()=>{
    decode[0].resolve(suggestion('被抢占的旧建议'));
    decode[1].resolve(suggestion('优先处理的提问'));
  });
  await page.getByText('优先处理的提问').waitFor();
  await page.waitForFunction(()=>decode.length===3);
  await page.clock.fastForward(25000);
  await page.waitForFunction(()=>cancelled.includes(decode[2].args.requestId));
  await page.evaluate(()=>decode[2].resolve(suggestion('超时的旧建议')));
  await page.getByText(/本机建议已超时/).waitFor();
  assert.doesNotMatch(await page.locator('body').innerText(),/被抢占的旧建议|超时的旧建议/);
  assert.equal(await page.evaluate(()=>prompts.length),0);
});

test('beta4 local alert scheduling recovers after two stalled lookups and ignores their late citations',async t=>{
  const page=await betaMicFixture(t);
  await page.clock.install();
  await page.evaluate(()=>{
    window.lookups=[]; window.requests=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
      if(cmd==='start_hearing_alerts') return Promise.resolve({ready:true,status:'模拟本机就绪'});
      if(cmd==='hearing_alert_sources') return new Promise(resolve=>lookups.push(resolve));
      if(cmd==='infer_hearing_alert'){
        requests.push(args.request.text);
        return Promise.resolve({advice:'有效的新提醒',question:'模拟新追问',statement:'请说明。'});
      }
      return invoke(cmd,args);
    };
    window.testTurn=i=>speak({text:'请被告说明第'+i+'项费用。',clusterId:'voice-'+i,reviewReason:null,alternativeText:null});
  });
  await page.getByTitle('录音选项').click();
  await page.getByRole('checkbox',{name:'主动提醒'}).check();
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>{testTurn(1);testTurn(2)});
  await page.waitForFunction(()=>lookups.length===2);
  await page.clock.fastForward(5000);
  await page.getByText(/本次检索超时/).waitFor();
  await page.evaluate(()=>testTurn(3));
  await page.waitForFunction(()=>lookups.length===3);
  await page.evaluate(()=>{
    lookups[2]([]);
    for(const old of lookups.slice(0,2)) old([{fileName:'旧线索',snippet:'旧摘录',relPath:'旧线索',paraIndex:0}]);
  });
  await page.getByText('有效的新提醒').waitFor();
  assert.deepEqual(await page.evaluate(()=>requests),['请被告说明第3项费用。']);
  assert.doesNotMatch(await page.locator('body').textContent(),/旧摘录/);
  assert.equal(await page.evaluate(()=>prompts.length),0);
});

async function betaOverlapReviewFixture(t) {
  const {page,button,field}=await betaRetryFixture(t);
  // Two tiny, distinct PCM WAVs. Audio is intercepted by betaMicFixture.
  const tracks=[1200,-1200].map(value=>{
    const b=Buffer.alloc(48);
    b.write('RIFF'); b.writeUInt32LE(40,4); b.write('WAVEfmt ',8);
    b.writeUInt32LE(16,16); b.writeUInt16LE(1,20); b.writeUInt16LE(1,22);
    b.writeUInt32LE(16000,24); b.writeUInt32LE(32000,28);
    b.writeUInt16LE(2,32); b.writeUInt16LE(16,34); b.write('data',36);
    b.writeUInt32LE(4,40); b.writeInt16LE(value,44); b.writeInt16LE(-value,46);
    return b.toString('base64');
  });
  await page.evaluate(()=>{
    const bridge=window.__TAURI_INTERNALS__, invoke=bridge.invoke;
    window.separations=[];
    bridge.invoke=(cmd,args)=>cmd==='separate_hearing_clip'
      ? new Promise(resolve=>separations.push({args,resolve}))
      : invoke(cmd,args);
    window.mixedTurn=(id,time)=>speak({
      text:'模拟混合原话'+id, time, reviewReason:'多人同时发言',
      speakerLabel:'多人待核', speakerRole:'other', clusterId:'unbound-mix-'+id,
      replayId:'mix-clip-'+id, replayRemainingMs:30000, alternativeText:null
    });
    const Stub=window.Audio;
    window.playedChannels=[];
    window.Audio=class extends Stub {
      constructor(src) { super(); this.src=src; }
      play() { playedChannels.push(this.src); return super.play(); }
    };
  });
  const split=button('分离两人');
  const firstTrack=page.getByLabel('第一路文字',{exact:true});
  const secondTrack=page.getByLabel('第二路文字',{exact:true});
  const save=button('分别记入笔录');
  const begin=async(id,time,index)=>{
    await page.evaluate(([i,at])=>mixedTurn(i,at),[id,time]);
    await page.waitForFunction(([key,text])=>JSON.parse(localStorage[key])[0].lines.some(line=>line.text===text),
      [h,'模拟混合原话'+id]);
    assert.equal(await split.count(),0);
    await page.getByRole('button',{name:'待核 · 多人同时发言',exact:true}).last().click();
    await field.waitFor();
    assert.equal(await field.inputValue(),'模拟混合原话'+id);
    assert.equal(await page.evaluate(()=>separations.length),index);
    await split.click();
    await page.waitForFunction(n=>separations.length===n,index+1);
    assert.equal(await page.evaluate(i=>{
      const args=separations[i].args;
      return ['taskId','caseId','proceedingId','sessionId'].every(k=>args[k]===owner[k]) && args.replayId;
    },index),'mix-clip-'+id);
  };
  const finish=async(index,texts)=>{
    await page.evaluate(async({index,values})=>{
      separations[index].resolve(values);
      await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve())));
    },{index,values:tracks.map((audio,i)=>({audio,text:texts[i]}))});
  };
  return {page,button,field,tracks,begin,finish,split,firstTrack,secondTrack,save};
}

test('beta4 overlapping speech needs an explicit preview and two reviewed texts before saving separate identities',async t=>{
  const {page,button,field,tracks,begin,finish,split,firstTrack,secondTrack,save}=await betaOverlapReviewFixture(t);
  await page.evaluate(()=>retryTurn('普通'));
  await click(page,'待核 · 模拟分歧普通');
  await field.waitFor();
  assert.equal(await split.count(),0);
  await button('取消').click();
  await begin('甲','10:16:01',0);
  const original=(await read(page,h))[0].lines;
  await finish(0,['请被告说明模拟候选问题。','']);
  await firstTrack.waitFor();
  assert.equal(await firstTrack.inputValue(),'请被告说明模拟候选问题。');
  assert.equal(await secondTrack.inputValue(),'');
  assert.equal(page.viewportSize().width,1024);
  for (const control of [firstTrack,secondTrack,button('回听第一路'),button('回听第二路'),save]) {
    await control.scrollIntoViewIfNeeded();
    assert.ok(await control.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return r.width>0 && r.height>0 && r.left>=0 && r.right<=innerWidth &&
        el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
    }),'each channel control must fit the narrow viewport and remain reachable');
  }
  assert.ok(await save.isDisabled());
  assert.equal(await page.evaluate(()=>plays),0);
  await button('回听第一路').click();
  await page.waitForFunction(()=>playedChannels.length===1);
  await button('回听第二路').click();
  await page.waitForFunction(()=>playedChannels.length===2);
  assert.deepEqual(await page.evaluate(()=>playedChannels.map(src=>src.split(',').pop())),tracks);
  await secondTrack.fill('已核对的第二路答复。');
  await firstTrack.fill('   ');
  assert.ok(await save.isDisabled());
  await firstTrack.fill('请被告说明核对后的问题。');
  assert.ok(await save.isEnabled());
  assert.deepEqual((await read(page,h))[0].lines,original);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/模拟候选问题|已核对的第二路|核对后的问题|mix-clip-|UklGR/);
  await save.click();
  await page.waitForFunction(key=>JSON.parse(localStorage[key])[0].lines.length===3,h);
  const [unchanged,...separated]=(await read(page,h))[0].lines;
  assert.deepEqual(unchanged,original[0]);
  assert.deepEqual(separated.map(x=>x.text),['请被告说明核对后的问题。','已核对的第二路答复。']);
  assert.equal(separated[0].id,original[1].id);
  assert.deepEqual(separated.map(x=>x.separatedTrack),[1,2]);
  assert.ok(separated.every(x=>x.reviewReason==='发言人待核' && x.recordingId===original[1].recordingId));
  assert.ok(separated.every(x=>x.time==='10:16:01' && x.speaker==='身份待核：' && x.role==='other'
    && x.clusterId?.startsWith('unbound-') && x.originalMixedText==='模拟混合原话甲'));
  assert.notEqual(separated[0].id,separated[1].id);
  assert.notEqual(separated[0].clusterId,separated[1].clusterId);
  assert.equal(await firstTrack.count(),0);
  assert.equal(await page.evaluate(()=>prompts.length),0);
  assert.doesNotMatch(await page.evaluate(()=>JSON.stringify(localStorage)),/模拟候选问题|mix-clip-|UklGR|audio\/wav/);
  await click(page,'停止录音');
});

test('beta4 overlapping speech ignores expired separation and a delayed result after switching sessions',async t=>{
  const {page,button,field,begin,finish,split,firstTrack,secondTrack,save}=await betaOverlapReviewFixture(t);
  await page.clock.install();
  const noLeak=async()=>{
    assert.equal(await firstTrack.count()+await secondTrack.count()+await save.count(),0);
    assert.equal(await page.evaluate(()=>prompts.length+plays),0);
    assert.doesNotMatch(await page.evaluate(()=>document.body.innerText+
      [...document.querySelectorAll('input,textarea')].map(x=>x.value).join(' ')+JSON.stringify(localStorage)),
      /迟到的分离|mix-clip-|UklGR|audio\/wav/);
  };
  await begin('过期','10:17:01',0);
  await page.clock.fastForward(31000);
  await finish(0,['迟到的分离甲','迟到的分离乙']);
  await noLeak();
  assert.equal(await split.count(),0);
  assert.equal(await field.inputValue(),'模拟混合原话过期');
  await button('取消').click();
  await begin('切场','10:17:34',1);
  await click(page,'模拟二');
  await page.waitForFunction(()=>stopped===owner.taskId);
  await field.waitFor({state:'hidden'});
  await finish(1,['迟到的分离丙','迟到的分离丁']);
  await noLeak();
  const sessions=await read(page,h);
  assert.deepEqual(sessions[0].lines.map(x=>x.text),['模拟混合原话过期','模拟混合原话切场']);
  assert.ok(sessions[0].lines.every(x=>x.reviewReason==='多人同时发言' && !x.originalMixedText));
  assert.deepEqual(sessions[1].lines,[]);
  await click(page,'模拟一');
  await page.getByRole('button',{name:'待核 · 多人同时发言',exact:true}).nth(1).waitFor();
  assert.match(await page.locator('body').innerText(),/模拟混合原话切场/);
  await noLeak();
});

test('beta4 review list filters by issue and opens the precise editor without prompting AI',async t=>{
  const page=await betaMicFixture(t);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await click(page,'开启自动拟答');
  await page.evaluate(()=>{
    for(let i=0;i<16;i++) speak({clusterId:'normal-'+i,speakerLabel:'证人',speakerRole:'other',
      text:'模拟普通记录'+i,alternativeText:null,reviewReason:null});
    window.entry=(id,text,reviewReason,extra={})=>speak({clusterId:'unbound-'+id,speakerLabel:'身份待核',
      speakerRole:'other',text,reviewReason,time:'11:01:00',alternativeText:null,...extra});
    entry('speaker','第一位模拟证人的开场说明。','发言人待核');
    entry('brief','没付。','数字不一致',{shortSpeech:true,alternativeText:'已付。'});
    entry('duo','模拟多人发言。','多人同时发言');
    entry('gap','〔未识别出文字〕','请补录原话');
    entry('word','我未收到该笔款项。','否定表述不一致',{clusterId:'reliable',speakerLabel:'证人甲'});
  });
  const toggle=page.getByRole('button',{name:'待核清单',exact:true});
  const list=page.getByRole('region',{name:'本场待核清单'});
  const filter=list.getByLabel('待核类型');
  const search=list.getByLabel('搜索待核清单');
  const text=page.getByLabel('核对发言文字');
  const speaker=page.getByPlaceholder('输入身份或保留 说话人 1');
  await toggle.waitFor();
  assert.equal(await list.count(),0);
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines.length===21,h);
  const before=await read(page,h);
  await toggle.click();
  assert.deepEqual(await filter.locator('option').allTextContents(),
    ['全部待核（5）','身份（4）','短句（1）','多人重叠（1）','文字分歧（2）','补录（1）','其他文字（0）']);
  await filter.selectOption('identity');
  await list.getByRole('button',{name:/核对身份.*第一位/}).click();
  await speaker.waitFor();
  assert.ok(await speaker.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().top>=0));
  await speaker.fill('未保存的模拟身份');
  await filter.selectOption('wording');
  await list.getByRole('button',{name:/核对文字.*未收到/}).click();
  assert.equal(await speaker.inputValue(),'未保存的模拟身份');
  await speaker.press('Escape');
  await search.fill('未收到');
  assert.equal(await list.getByRole('button',{name:/核对文字/}).count(),1);
  await list.getByRole('button',{name:/核对文字.*未收到/}).click();
  assert.equal(await text.inputValue(),'我未收到该笔款项。');
  await text.fill('模拟文字修改中');
  await search.fill('');
  await filter.selectOption('short');
  await list.getByRole('button',{name:/核对文字.*没付/}).click();
  assert.equal(await text.inputValue(),'模拟文字修改中');
  await text.press('Escape');
  await page.evaluate(()=>document.documentElement.dataset.theme='dark');
  for(const [kind,expected] of [['short','没付。'],['overlap','模拟多人发言。'],['gap','']]){
    await filter.selectOption(kind);
    await list.getByRole('button',{name:/核对文字/}).click();
    assert.equal(await text.inputValue(),expected);
    assert.ok(await text.evaluate(el=>el===document.activeElement && el.getBoundingClientRect().bottom<=innerHeight));
    await text.press('Escape');
  }
  assert.ok(await list.evaluate(el=>el.scrollWidth<=el.clientWidth && el.getBoundingClientRect().bottom<=innerHeight));
  assert.deepEqual(await read(page,h),before);
  assert.equal(await page.evaluate(()=>prompts.length+plays),0);
  await filter.selectOption('identity');
  await list.getByRole('button',{name:/核对身份.*第一位/}).click();
  await speaker.fill('模拟证人甲');
  await click(page,'仅改此条');
  await page.waitForFunction(k=>JSON.parse(localStorage[k])[0].lines[16].speaker==='模拟证人甲：',h);
  assert.equal(await filter.locator('option:checked').textContent(),'身份（3）');
  assert.equal(await list.getByRole('button',{name:/第一位/}).count(),0);
  await click(page,'模拟二');
  await list.waitFor({state:'hidden'});
  assert.equal(await toggle.count(),0);
  await click(page,'模拟一');
  await toggle.click();
  assert.equal(await filter.inputValue(),'all');
  assert.equal(await search.inputValue(),'');
  await search.press('Escape');
  await list.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(()=>prompts.length+plays),0);
});

async function localAdviceFixture(t,configured=false) {
  const page=await betaMicFixture(t,configured);
  await page.evaluate(()=>{
    window.jobs=[]; window.sources=[]; window.stops=[];
    const invoke=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=(cmd,args)=>{
      if(cmd==='start_hearing_alerts') return Promise.resolve({ready:true,status:'本机模拟已就绪'});
      if(cmd==='hearing_alert_sources') {sources.push(args);return Promise.resolve([])}
      if(cmd==='infer_hearing_alert')return new Promise(resolve=>jobs.push({args,resolve}));
      if(cmd==='stop_hearing_alerts'){stops.push(args);return Promise.resolve()}
      return invoke(cmd,args);
    };
  });
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  return page;
}

test('beta4 offline manual advice requires no configured service and stays manual',async t=>{
  const page=await localAdviceFixture(t);
  await page.evaluate(()=>{
    speak({text:'待核金额七百万。'});
    speak({speakerRole:'ours',speakerLabel:'我方代理人',clusterId:'voice-other',reviewReason:null,alternativeText:null,
      text:'合同复印件已经提交。'});
  });
  const answer=page.getByRole('button',{name:'立即拟答',disabled:false});
  await answer.click();
  await page.waitForFunction(()=>jobs.length===1);
  const job=await page.evaluate(()=>jobs[0].args.request);
  assert.equal(job.role,'ours');
  assert.equal(job.topic,'手动拟答');
  assert.ok(!JSON.stringify(job).includes('七百万'));
  await page.evaluate(()=>jobs[0].resolve({advice:'核对原件保管人',statement:'请核对合同原件。',question:''}));
  await page.getByText('核对原件保管人',{exact:true}).waitFor();
  await page.evaluate(()=>speak({reviewReason:null,alternativeText:null,text:'请被告说明情况。'}));
  await page.getByText('请被告说明情况。',{exact:true}).waitFor();
  assert.deepEqual(await page.evaluate(()=>[jobs.length,sources.length,prompts.length]),[1,1,0]);
  await page.getByRole('button',{name:'开启主动提醒',exact:true}).waitFor();
  const field=page.getByPlaceholder('在本机结合笔录与案卷提问，按回车发送…');
  await field.fill('应核对哪些凭证？');
  await field.press('Enter');
  await page.waitForFunction(()=>jobs.length===2);
  assert.equal(await page.evaluate(()=>jobs[1].args.request.topic),'律师现场提问');
  assert.equal(await page.evaluate(()=>prompts.length),0);
  await click(page,'模拟二');
  await page.evaluate(()=>jobs[1].resolve({advice:'已过期的本地结果',question:'',statement:''}));
  await page.waitForFunction(()=>stops.length>0);
  assert.equal(await page.getByText('已过期的本地结果').count(),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('应核对哪些凭证')),false);
});

test('beta4 changing to built-in advice revokes automatic external replies and never falls through',async t=>{
  const page=await localAdviceFixture(t,true);
  await click(page,'开启自动拟答');
  const route=page.getByRole('combobox',{name:'本场拟答方式'});
  await route.selectOption('device');
  await page.evaluate(()=>speak({reviewReason:null,alternativeText:null,text:'请被告说明交付时间。'}));
  await page.getByRole('button',{name:'立即拟答',exact:true}).click();
  await page.waitForFunction(()=>jobs.length===1);
  await page.getByRole('button',{name:'关闭本机拟答'}).click();
  await page.evaluate(()=>jobs[0].resolve({advice:'已关闭结果',question:'',statement:''}));
  await route.selectOption('configured');
  await page.getByRole('button',{name:'开启自动拟答',exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>prompts.length),0);
  assert.equal(await page.getByText('已关闭结果').count(),0);
});

test('beta4 microphone readback is local only, scoped to a single explicit test, and never a transcript',async t=>{
  const page=await betaMicFixture(t);
  await page.evaluate(()=>{
    const original=window.__TAURI_INTERNALS__.invoke;
    window.__TAURI_INTERNALS__.invoke=(name,args)=>name==='test_hearing_readback'
      ? new Promise(resolve=>{window.practice={args,resolve}}):original(name,args);
  });
  const menu=page.getByTitle('录音选项');
  await menu.click();
  await page.getByLabel('本次录音麦克风').selectOption('模拟外接');
  assert.equal(await page.evaluate(()=>!!window.practice),false);
  await click(page,'试读转写');
  await page.waitForFunction(()=>!!window.practice);
  assert.deepEqual(await page.evaluate(()=>practice.args),{inputDevice:'模拟外接',farField:false});
  await page.getByText(/试读中.*十三万元/).waitFor();
  assert.ok(await page.getByRole('button',{name:'录音',exact:true}).isDisabled());
  await page.evaluate(()=>practice.resolve('模拟展示 · 主稿与试读句相符 · 整段离线处理 0.6 秒'));
  await page.getByText(/模拟展示.*0.6 秒/).waitFor();
  await page.getByRole('button',{name:'关闭试音结果'}).click();
  await menu.click();
  await page.evaluate(()=>{window.practice=null});
  await click(page,'试读转写');
  await page.waitForFunction(()=>!!window.practice);
  await click(page,'模拟二');
  await page.waitForFunction(()=>commands.includes('cancel_hearing_mic_test'));
  await page.evaluate(()=>practice.resolve('上一场试读不得显示'));
  await page.getByText(/结束上一场试音/).waitFor({state:'hidden'});
  assert.equal(await page.getByText(/上一场试读不得显示/).count(),0);
  assert.equal(await page.evaluate(()=>prompts.length),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(localStorage).includes('主稿与试读句相符')),false);
  assert.ok((await read(page,h)).every(s=>!s.lines.length));
});

test('beta4 corrupted speech text is available only for deliberate review',async t=>{
  const page=await betaMicFixture(t,false);
  await click(page,'录音');
  await page.getByText('停止录音',{exact:true}).waitFor();
  await page.evaluate(()=>speak({text:'甲乙甲乙甲乙',reviewReason:'转写疑似重复或串词，请回听核对否定表述',
    alternativeText:'没有签字',additionalText:'有签字'}));
  await page.getByText('〔原话待核〕',{exact:true}).waitFor();
  await click(page,'复制');
  assert.ok(!/甲乙|没有签字|有签字/.test(await page.evaluate(()=>copied)));
  await page.getByRole('button',{name:/待核 · 转写疑似重复/}).click();
  const field=page.getByLabel('核对发言文字');
  assert.equal(await field.inputValue(),'');
  assert.equal(await page.getByRole('button',{name:'保存',exact:true}).isDisabled(),true);
  await page.getByRole('button',{name:/候选一.*甲乙/}).waitFor();
  await page.getByRole('button',{name:/候选三.*有签字/}).click();
  await click(page,'保存');
  await page.getByText('有签字',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>prompts.length),0);
});

test('beta5 hearing Q&A and suggestions pass selfCaseNumbers and surface needsConfig as incomplete',async t=>{
  const own='（2026）示01民初88号';
  const page=await open(t,{
    clearfolio_demo_cfg_v1:{initialized:true,aiEngine:'api',aiBaseUrl:'http://127.0.0.1:11434/v1',aiModel:'demo',autoAnalyzeCase:false,autoOcr:false},
    [p]:[{...first,caseNumber:own}],
    [h]:[{...session,lines:[{id:'q1',role:'judge',speaker:'审判长：',text:'请被告说明本案款项是否到账？',time:'13:41:00'}]}],
  });
  await click(page,'庭审辅助');
  await page.evaluate(async()=>{
    window.hearingReqs=[];
    const {backend}=await import('/src/lib/backend.ts');
    backend.runPiQuery=async req=>{
      window.hearingReqs.push({scope:req.scope,selfCaseNumbers:req.selfCaseNumbers});
      if(window.hearingReqs.length===1) return {verifiedText:'就（2026）示01民初88号本案，我方未收到该笔款项。',cites:[]};
      return {needsConfig:true,verifiedText:'请先在设置中完成 AI 接口配置。',cites:[]};
    };
  });
  await page.getByRole('button',{name:'立即拟答',exact:true}).click();
  await page.getByText(/就（2026）示01民初88号本案/).waitFor();
  const field=page.getByPlaceholder(/结合当前庭审笔录向 AI 随时提问/);
  await field.fill('本案案号是多少？');
  await field.press('Enter');
  const seen=await page.evaluate(async()=>{
    await new Promise(r=>setTimeout(r,200));
    return window.hearingReqs;
  });
  assert.equal(seen.length,2);
  assert.ok(seen[0].selfCaseNumbers?.includes('(2026)示01民初88号'),'suggestion must pass selfCaseNumbers');
  assert.ok(seen[1].selfCaseNumbers?.includes('(2026)示01民初88号'),'hearing chat must pass selfCaseNumbers');
  await page.getByText(/生成未完成 · 请先在设置中完成 AI 接口配置/).waitFor();
});

test('beta5 right compare split viewer exposes annotated PDF export with previewDigest',async t=>{
  const pdf=require('node:child_process').execFileSync('python3',['-c',`
import fitz,sys
doc=fitz.open()
doc.new_page(width=400,height=520).insert_text((50,100),'Sample receipt',fontsize=14)
sys.stdout.buffer.write(doc.tobytes())`]).toString('base64');
  const page=await open(t);
  await readyReader(page);
  await page.evaluate(async()=>{
    const {backend}=await import('/src/lib/backend.ts');
    const [{path}]=await backend.listCases('');
    const pdfPath=path+'/3.我方证据/0.原始材料/2026-08-15 货物签收确认单.pdf';
    localStorage.setItem('clearfolio_annos_demo-case-1',JSON.stringify([{
      id:'anno-right-1',filePath:pdfPath,fileName:'2026-08-15 货物签收确认单.pdf',
      relPath:'3.我方证据/0.原始材料/2026-08-15 货物签收确认单.pdf',page:1,paraIndex:0,
      color:'hl-yellow',quote:'签收条款',note:'核对批注',createdAt:'10:00'
    }]));
  });
  await page.reload();
  await readyReader(page);
  await page.evaluate(async data=>{
    const {backend}=await import('/src/lib/backend.ts');
    const origText=backend.readFileText.bind(backend);
    backend.readFileText=async p=>{const r=await origText(p);return p.endsWith('.pdf')?{...r,hasNativePreview:true}:r};
    backend.readFileBinaryDataUrl=async p=>({path:p,mime:'application/pdf',previewDigest:'digest-right-1',dataUrl:'data:application/pdf;base64,'+data});
    backend.exportAnnotatedPdf=async req=>{window.rightExported=req;return {outputPath:req.sourcePath,outputRelPath:'Folion成果输出/批注副本/模拟_批注版.pdf',writtenCount:1}};
  },pdf);
  await page.getByTitle(/^3.我方证据（点击进入/).click();
  await page.getByTitle(/^0.原始材料（点击进入/).click();
  await page.locator('[data-tree-kind="file"][data-tree-name="2026-08-15 货物签收确认单.pdf"]').click();
  await page.getByRole('button',{name:/导出批注版 \(1\)/}).waitFor();
  await page.getByTitle('将当前文档送到右侧证据对照区').click();
  await page.getByTitle('关闭右侧对照区').waitFor();
  await page.getByText(/共 1 页（原件视图）/).nth(1).waitFor();
  assert.equal(await page.getByRole('button',{name:/导出批注版 \(1\)/}).count(),2,'both left and right compare panes must expose annotated PDF export');
  await page.getByRole('button',{name:/导出批注版 \(1\)/}).nth(1).click();
  await page.waitForFunction(()=>!!window.rightExported);
  const exported=await page.evaluate(()=>window.rightExported);
  assert.equal(exported?.previewDigest,'digest-right-1');
});

test('beta5 popout reader exposes annotated PDF export with previewDigest',async t=>{
  const pdf=require('node:child_process').execFileSync('python3',['-c',`
import fitz,sys
doc=fitz.open()
doc.new_page(width=400,height=520).insert_text((50,100),'Popout receipt',fontsize=14)
sys.stdout.buffer.write(doc.tobytes())`]).toString('base64');
  const context=await browser.newContext({viewport:{width:920,height:860}});
  const page=await context.newPage();
  t.after(()=>context.close());
  page.setDefaultTimeout(8000);
  await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
  const casePath='/mock/261201 示例案件';
  const relPath='3.我方证据/0.原始材料/2026-08-15 货物签收确认单.pdf';
  const filePath=casePath+'/'+relPath;
  await page.addInitScript(({data,filePath,relPath})=>{
    window.__TAURI_INTERNALS__={
      transformCallback:f=>f,
      invoke:async(cmd,args)=>{
        if(cmd==='load_workspace_config') return {initialized:true,theme:'light',accent:'blue'};
        if(cmd==='read_case_tree') return [{id:relPath,name:'2026-08-15 货物签收确认单.pdf',path:filePath,relPath,kind:'file',ext:'pdf',fileIdentity:'fid-pop-1',children:[]}];
        if(cmd==='read_file_text') return {path:filePath,name:'2026-08-15 货物签收确认单.pdf',ext:'pdf',isText:false,hasNativePreview:true,content:''};
        if(cmd==='read_file_binary_data_url') return {path:filePath,mime:'application/pdf',previewDigest:'digest-popout-1',dataUrl:'data:application/pdf;base64,'+data};
        if(cmd==='load_case_annotations') return JSON.stringify([{id:'a-pop-1',fileIdentity:'fid-pop-1',filePath,fileName:'2026-08-15 货物签收确认单.pdf',relPath,page:1,paraIndex:0,color:'hl-yellow',quote:'签收',note:'独立窗批注',createdAt:'10:00'}]);
        if(cmd==='export_annotated_pdf'){window.popoutExported=args.req;return {outputPath:filePath,outputRelPath:'Folion成果输出/批注副本/签收单_批注版.pdf',writtenCount:1};}
        return {};
      }
    };
  },{data:pdf,filePath,relPath});
  const qs=new URLSearchParams({popout:'1',caseId:'demo-case-1',filePath,fileName:'2026-08-15 货物签收确认单.pdf',relPath,fileIdentity:'fid-pop-1',readonly:'0'});
  await page.goto(url+'?'+qs.toString());
  const btn=page.getByRole('button',{name:/导出批注版 \(1\)/});
  await btn.waitFor();
  await btn.click();
  await page.waitForFunction(()=>!!window.popoutExported);
  const exported=await page.evaluate(()=>window.popoutExported);
  assert.equal(exported?.casePath,casePath);
  assert.equal(exported?.previewDigest,'digest-popout-1');
});
