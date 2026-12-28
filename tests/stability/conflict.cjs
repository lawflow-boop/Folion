const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require("node:path");
(async()=>{
 const server=await (await import('vite')).preview({build:{outDir:path.resolve("dist")},preview:{port:0,strictPort:false,host:'127.0.0.1'}});
 const browser=await chromium.launch({channel:'chrome'});
 try{
  const url=server.resolvedUrls.local[0];
  for(const theme of ['light','dark']){
   const page=await browser.newPage({viewport:{width:1024,height:680}});
   page.setDefaultTimeout(4000);
   const errors=[]; page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>r.request().url().startsWith(url)?r.continue():r.abort());
   await page.addInitScript(theme=>{
     localStorage.setItem('clearfolio_demo_cfg_v1',JSON.stringify({initialized:true,aiEngine:'offline',autoAnalyzeCase:false,autoOcr:false,theme}));
     localStorage.setItem('clearfolio_deadlines_v1_demo-case-1', JSON.stringify([{id:'demo',title:'虚构期限',date:'2026-12-31'}]));
   },theme);
   await page.goto(url);await page.getByTitle('手动编辑案件基本信息').waitFor();
   const locks=await page.locator('svg.lucide-lock').count();
   console.log(theme,'read-only icons',locks);

   await page.getByText('庭审辅助',{exact:true}).first().click();
   await page.getByText('庭后笔录核对',{exact:true}).first().click();
   await page.evaluate(()=>{
     const orig=Storage.prototype.setItem;
     Storage.prototype.setItem=function(k,v){
       if(k.startsWith('folion_post_hearing_')){Storage.prototype.setItem=orig;window.record={k,v};throw new DOMException('full','QuotaExceededError')}
       orig.call(this,k,v);
     }
   });
   await page.getByPlaceholder(/^在此粘贴法院正式笔录/).fill('示例内容');
   const retry=page.getByRole('button',{name:'重试保存核对'});
   await retry.waitFor();
   await page.evaluate(()=>{
     const {k,v}=window.record;
     localStorage.setItem(k,JSON.stringify({...JSON.parse(v),officialRawText:'外部新记录'}));
     Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=JSON.parse(text)}});
   });
   await retry.click();
   const recover=page.getByRole('button',{name:'复制草稿并载入最新记录'});
   const details=await recover.evaluate(el=>{
     const box=el.closest('[role=dialog]'),rect=el.getBoundingClientRect();
     return [getComputedStyle(box).backgroundColor,box.scrollWidth===box.clientWidth,el.clientWidth>=el.scrollWidth,rect.right<=innerWidth&&rect.bottom<=innerHeight];
   });
   console.log(theme,details);assert.match(details[0],/^rgb\(/);assert.ok(details.slice(1).every(Boolean));
   await recover.focus();await page.keyboard.press('Enter');await recover.waitFor({state:'detached'});
   assert.equal(await page.evaluate(()=>window.copied.officialRawText),'示例内容');
   assert.equal(await page.evaluate(()=>JSON.parse(localStorage.getItem(window.record.k)).officialRawText),'外部新记录');
   await page.getByLabel('关闭庭后笔录核对').click();
   await page.getByTitle(/^案卷实务工具箱/).click();
   await page.getByText('金额大写与标的汇总',{exact:true}).first().click();
   const lines=page.getByPlaceholder(/^例如：\n货款本金/);
   await lines.fill('2025年1月1日-2025年5月1日 1000元\n货款第1期支付100元\n计2个月利息1000元');
   await page.getByText('¥ 2,100.00',{exact:true}).first().waitFor();
   console.log(theme,'conflict recovery and total OK');
   assert.equal(errors.length,0);await page.close();
  }
 }finally{await browser.close();await server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
