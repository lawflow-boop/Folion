const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require("node:path");
(async()=>{
 const server=await (await import('vite')).preview({build:{outDir:path.resolve("dist")},preview:{port:5304,host:'127.0.0.1'}});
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
   await page.getByTitle(/^案卷实务工具箱/).click();
   await page.getByText('诉讼费 / 保全费 / 执行费',{exact:true}).first().click();
   const input=page.getByPlaceholder(/输入标的金额/);
   await input.fill('1,00,000');
   const info=await page.locator('#court-fee-error').evaluate(e=>{
     const box=e.closest('.fixed').firstElementChild,style=getComputedStyle(box);
     return [box.scrollWidth===box.clientWidth,style.backgroundColor,e.scrollWidth<=e.clientWidth,e.getBoundingClientRect().bottom<innerHeight]
   });
   assert.ok(info[0]&&info[2]&&info[3]);assert.match(info[1],/^rgb\(/);
   await page.screenshot({path:'fee-'+theme+'.png'});
   await input.fill('１０万元');
   const loc=page.getByText('¥ 2,300.00',{exact:true});
   await loc.waitFor();assert.match(await loc.evaluate(e=>getComputedStyle(e).fontVariantNumeric),/tabular-nums/);
   await page.keyboard.press('Escape');
   for(let i=0;i<5;i++){
     await page.getByTitle(/^案卷实务工具箱/).click();
     await page.getByRole('button',{name:/金额大写与标的汇总/}).click();
     await page.getByPlaceholder(/^例如：\n货款本金/).waitFor();
     await page.keyboard.press('Escape');
   }
   assert.equal(errors.length,0);console.log(theme,info,'five reopens OK');await page.close();
  }
 }finally{await browser.close();await server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
