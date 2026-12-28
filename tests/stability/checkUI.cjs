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
   assert.equal(locks,0);
   await page.screenshot({path:'reader-'+theme+'.png'});
   await page.getByTitle(/^案卷实务工具箱/).click();
   await page.getByText('法定期限与 LawLink',{exact:true}).first().click();
   const claim=page.getByRole('button',{name:'归入当前程序'});
   await claim.waitFor();
   const status=await claim.evaluate(b=>{
     const box=b.closest('.fixed').firstElementChild;
     return {theme:document.documentElement.dataset.theme, width:box.clientWidth, scroll:box.scrollWidth,bg:getComputedStyle(box).backgroundColor,numerals:getComputedStyle(b.previousElementSibling).fontVariantNumeric,hasOverflow:b.scrollWidth>b.clientWidth};
   });
   console.log(status);
   assert.equal(status.theme||'light',theme);assert.equal(status.width,status.scroll);
   assert.match(status.bg,/^rgb\(/);
   assert.equal(status.hasOverflow,false);assert.match(status.numerals,/tabular-nums/);
   await page.screenshot({path:'deadline-'+theme+'.png'});
   await claim.click();await page.getByText('虚构期限',{exact:true}).waitFor();
   assert.equal(errors.length,0);await page.close();
  }
 }finally{await browser.close();await server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
