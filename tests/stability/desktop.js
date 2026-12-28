const delay=ms=>new Promise(r=>setTimeout(r,ms))
const note=async s=>fetch('/qa-log',{method:'POST',body:s})
const visible=e=>e.getClientRects().length>0;
const get=(s)=>[...document.querySelectorAll('button,span,div')].find(x=>visible(x)&&x.innerText.trim()===s);
const wait=async (name,f=()=>get(name),n=36)=>{for(let i=0;i<n;i++){const r=f();if(r)return r;await delay(100)}throw Error('timeout '+name)}
const click=async name=>{const el=await wait(name);el.click();await delay(220);await note('clicked '+name)}
const input=async (placeholder,value)=>{
 const el=await wait(placeholder,()=>[...document.querySelectorAll('input,textarea')].find(x=>visible(x)&&x.placeholder.startsWith(placeholder)))
 Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),'value').set.call(el,value)
 el.dispatchEvent(new Event('input',{bubbles:true}));await delay(80);return el
}
try{
 await note('WebKit '+navigator.userAgent+' native='+Boolean(window.__TAURI_INTERNALS__))
 if(!window.__TAURI_INTERNALS__)throw Error('no native bridge')
 const cfg=await window.__TAURI_INTERNALS__.invoke('get_workspace_config')
 if(cfg.rootDir!==expectedRoot||cfg.aiEngine!=='offline')throw Error('unexpected test profile')
 await click('案件处理');await wait('模拟说明.txt')
 const invoke=(cmd,arg)=>window.__TAURI_INTERNALS__.invoke(cmd,arg)
 const {cases}=await invoke('list_cases',{rootDir:cfg.rootDir})
 if(cases.length!==2 || cases.some(c=>!c.path.startsWith(cfg.rootDir+'/'))) throw Error('wrong fixture')
 if(phase==='first'||phase==='restart'){
 for(const c of cases){
   const arg={caseId:c.id,casePath:c.path};
   await invoke('sync_case_markdown_index',arg);
   const count=await invoke('sync_case_markdown_index',arg);
   const hits=await invoke('search_case_knowledge',{caseId:c.id,query:'离线回归验证'});
   if(!hits.some(h=>h.snippet.includes('验证'+c.name[2]))||hits.some(h=>h.snippet.includes('验证'+(c.name[2]==='甲'?'乙':'甲'))))throw Error('index scope '+JSON.stringify(hits))
   const ask=query=>invoke('run_pi_query',{req:{...arg,scope:'case',activeRelPath:null,query,
     contextPrefix:'【核查摘要】仅用于离线回归验证'+c.name[2]+' 采购合同.docx 修改过一次\n'}});
   const absent=await ask('虚构未命中标记Q15');
   if(absent.cites.length||absent.generatedFile||absent.verifiedText.includes('采购合同'))throw Error('context affected offline lookup');
   const found=await ask('离线回归验证');
   if(!found.cites.some(hit=>hit.relPath==='模拟说明.txt')||found.generatedFile)throw Error('actual question was lost');
   await note('offline query and table context separated');
   await note('indexed twice '+c.name+' '+count.indexedCount+' hits='+hits.length)
 }
 const refs=cases.map(({id,name})=>({id,name}));
 const report=await invoke('search_all_cases_report',{cases:refs,query:'离线 回归验证'});
 if(report.missing||report.unreadable||!cases.every(c=>report.hits.some(h=>h.caseId===c.id&&h.caseName===c.name&&h.snippet.includes('验证'+c.name[2]))))throw Error('cross-case result ownership');
 await note('native cross-case multi-term search passed');
 const chooser=()=>document.querySelector('[title^="切换案件或快速"]')
 for(const name of ['模拟乙案','模拟甲案']){
   if(chooser().innerText.includes(name))continue
   chooser().click();await wait('切换案件')
   const option=await wait('choice',()=>[...document.querySelectorAll('span')].find(x=>visible(x)&&x.innerText===name&&x.parentElement.querySelector('[title="将此案件移入废纸篓"]')))
   option.click();await wait('selection',()=>chooser().innerText.includes(name));await delay(400)
   await click('庭审辅助');await wait('hearing',()=>document.body.innerText.includes('本功能仅适用于模拟庭审'))
   if(document.body.innerText.includes('桌面虚构发言') !== (phase!=='first'&&name==='模拟甲案'))throw Error('hearing mismatch '+name)
   await click('案件处理')
   await note('switch '+name+' hearing isolated')
 }
 await wait('模拟说明.txt')
 await note('files loaded')
 const owner=cases.find(c=>c.name==='模拟甲案')
 const caseId=owner.id
 const rel=phase==='first'?'批注来源.txt':'新目录/外部改名.txt'
 if(phase==='first'){
   const annotationsJson=JSON.stringify([{id:'u003',filePath:owner.path+'/'+rel,relPath:rel,paraIndex:0,
     note:'虚构批注',quote:'路径验证编号Q830',color:'hl-yellow',createdAt:'10:00'}])
   if(!await invoke('save_case_annotations',{caseId,annotationsJson,previousJson:null}))throw Error('seed legacy note')
   window.dispatchEvent(new Event('focus'))
 }
 for(let n=0;n<30;n++){
   const [row]=JSON.parse(await invoke('load_case_annotations',{caseId})||'[]')
   if(row?.fileIdentity&&!row.linkPending&&row.relPath===rel&&row.filePath===owner.path+'/'+rel&&row.note==='虚构批注')break
   if(n===29)throw Error('annotation location after '+phase)
   await delay(100)
 }
 const tagged=await invoke('search_case_knowledge',{caseId,query:'路径验证编号Q830'})
 if(tagged.length!==1||tagged[0].relPath!==rel)throw Error('stale path in full text index')
 await note('U-003 native annotation and search verified '+phase+' '+rel)
 await click('模拟说明.txt')
 await wait('file text',()=>document.body.innerText.includes('仅用于离线回归验证'))
 await note('text read')
 if(get('自动成果')||get('表格审查')) throw Error('unexpected workspace in beta')
 await click('庭审辅助')
 await wait('reminder',()=>document.body.innerText.includes('本功能仅适用于模拟庭审'))
 if(phase==='first'&&!document.body.innerText.includes('桌面虚构发言')){
 const edit=await input('也可手工补充','桌面虚构发言');edit.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}))
 }
 await wait('hearing line',()=>document.body.innerText.includes('桌面虚构发言'));await note('hearing '+phase)
 }
 if(phase==='export'){
 const toolbox=await wait('toolbox',()=>document.querySelector('[title^="案卷实务工具箱"]'));toolbox.click()
 await delay(250);await click('证据汇编与四列 Word 清单');await click('全选')
 for(const el of document.querySelectorAll('label'))if(visible(el)&&el.innerText.includes('证据汇编_连续编页')&&el.querySelector('input')?.checked)el.click()
 await delay(200)
 const files=async()=>JSON.stringify(await invoke('read_case_tree',{casePath:cases.find(c=>c.name==='模拟甲案').path}))
 const n=async()=>((await files()).match(/证据清单[^.]*[.]docx/g)||[]).length
 const before=await n()
 await note('previous refs '+before)
 await click('生成汇编 PDF')
 const button=await wait('生成四列 Word 清单');await note('merge done')
 button.click()
 for(let i=0;i<50;i++){
  const after=await n()
  if(after>before){await note('new files registered '+after);break}
  if(i===49)throw Error('no new file')
  await delay(100)
 }
 await note('export waiting for UI')
 await wait('return to reading',()=>!get('生成四列 Word 清单'),20)
 await note('PDF & Word native export')
 }
 if(phase==='tools'){
   const toolbox=await wait('toolbox',()=>document.querySelector('[title^="案卷实务工具箱"]'));toolbox.click()
   await click('诉讼费 / 保全费 / 执行费');await input('输入标的金额','1,00,000')
   if(get('复制明细')||!document.getElementById('court-fee-error'))throw Error('invalid court fee')
   await input('输入标的金额','１０万元');await wait('fee',()=>document.body.innerText.includes('2,300.00'))
   await click('全部工具');await click('金额大写与标的汇总');await input('例如：','原告毛利-100元\n应收款300元')
   await wait('sum',()=>document.body.innerText.includes('贰佰元整'))
   await click('全部工具');await click('证据汇编与四列 Word 清单');await click('全选')
   await wait('生成汇编 PDF')
 }
 if(phase==='confirm'){
 const owner=cases.find(c=>c.name==='模拟甲案')
 const out=(await invoke('read_case_tree',{casePath:owner.path})).find(x=>x.name==='Folion成果输出')
 if(!out || out.children.length!==2)throw Error('expected one PDF and DOCX pair')
 for (const node of out.children){
   const result=await invoke('read_file_binary_data_url',{filePath:node.path})
   if(!result.dataUrl.startsWith('data:application/pdf;base64,JVBER') || result.path!==node.path)throw Error('unexpected preview '+result.mime)
   await note('verified native preview '+node.name+' '+result.mime)
 }
 }
 if(phase==='filing'){
   const rootDir=cfg.rootDir;
   const owner=cases.find(c=>c.name==='模拟甲案');
   const target=cases.find(c=>c.name==='模拟乙案');
   const duplicates=await invoke('scan_case_duplicates',{casePath:owner.path});
   const group=duplicates.find(g=>g.files.some(f=>f.name==='02 模拟副本.txt'));
   if(!group||group.files.length!==2||group.hash.length!==64||
      !group.files.some(f=>!f.readonly&&f.relPath==='2.对方诉辩材料/01 模拟原件.txt')||
      !group.files.some(f=>!f.readonly&&f.relPath==='工作稿/02 模拟副本.txt'))throw Error('duplicate group');
   const readFailed=await invoke('scan_case_duplicates',{casePath:owner.path+'/模拟说明.txt'})
     .then(()=>false,e=>String(e).includes('案件目录'));
   if(!readFailed)throw Error('invalid scan reported success');
   await note('native duplicate group, editable original and invalid scan verified');
   const sourcePaths=[owner.path+'/模拟说明.txt'];
   const batch={rootDir,sourcePaths};
   const missing=[...sourcePaths,owner.path+'/未同步.txt'];
   const reject=async(cmd,args)=>{
     try{await invoke(cmd,args)}catch(e){
       if(String(e).includes('未同步.txt'))return;
       throw e
     }
     throw Error('partial batch accepted: '+cmd)
   };
   await reject('inspect_dropped_paths',{paths:missing});
   await reject('import_as_new_case',{rootDir,sourcePaths:missing,caseName:'不得创建'});
   await reject('import_into_temp_area',{rootDir,sourcePaths:missing});
   await reject('import_into_existing_case',{targetCasePath:target.path,sourcePaths:missing,targetSubRel:'不得创建'});
   const fresh=await invoke('import_as_new_case',{...batch,caseName:'模拟收件'});
   if(!(await invoke('read_case_tree',{casePath:fresh.path})).some(n=>n.name==='模拟说明.txt'))throw Error('new case source');
   const temps=await invoke('import_into_temp_area',batch);
   if(!temps.some(t=>t.filename==='模拟说明.txt'))throw Error('temp');
   const qty=await invoke('import_into_existing_case',{sourcePaths,targetCasePath:target.path,targetSubRel:null});
   const tree=await invoke('read_case_tree',{casePath:target.path});
   if(qty!==1||!tree.some(n=>n.name==='模拟说明-1.txt')||tree.some(n=>n.name==='不得创建'))throw Error('existing case');
   await note('three destinations and incomplete batch protection passed');
   const caseId=fresh.id;
   const annotationsJson=JSON.stringify([{id:'qa',filePath:fresh.path+'/模拟说明.txt',paraIndex:0,quote:'模拟说明',color:'hl-yellow'}]);
   if(!await invoke('save_case_annotations',{caseId,annotationsJson,previousJson:null}))throw Error('save note');
   if(await invoke('save_case_annotations',{caseId,annotationsJson:'[]',previousJson:null}))throw Error('stale note');
   if(await invoke('load_case_annotations',{caseId})!==annotationsJson)throw Error('read note');
   await note('annotation version guard passed');
   const source={casePath:owner.path,sourcePath:owner.path+'/补充样本.pdf'};
   const pdfCall=(cmd,options)=>invoke(cmd,{req:{...source,...options}});
   const continuation=await pdfCall('merge_and_bates_pdfs',{
     files:[{path:source.sourcePath,fileName:'补充样本.pdf',relPath:'补充样本.pdf'}],
     prefix:'续',startNumber:11,stampEnabled:true,position:'bottom-center',outputName:'续册.pdf'
   });
   if(continuation.totalPages!==2||continuation.pageRanges[0]?.startPage!==11||
      continuation.pageRanges[0]?.endPage!==12)throw Error('incorrect continuation range');
   const evidenceTree=await invoke('read_case_tree',{casePath:owner.path});
   const revisions=new Map(evidenceTree.flatMap(n=>[n,...(n.children||[])]).map(n=>[n.relPath,n.fileRevision]));
   const receipt=continuation.sourceVersions;
   if(receipt?.length!==2||receipt[0].relPath!=='补充样本.pdf'||receipt[1].relPath!==continuation.outputRelPath||
      receipt.some(v=>!v.fileRevision||revisions.get(v.relPath)!==v.fileRevision))throw Error('invalid PDF receipt');
   const blocked=await pdfCall('generate_evidence_list_docx',{title:'测试',subtitle:'',groups:[],outputName:'失效清单',
     sourceVersions:[receipt[0],{...receipt[1],fileRevision:'expired'}]}).then(()=>false,e=>String(e).includes('请重新汇编'));
   if(!blocked)throw Error('stale PDF receipt accepted');
   await note('native PDF receipt and stale Word guard verified');
   const hidden=await pdfCall('redact_pdf_file',{
     redactIdCard:false,redactBankCard:false,redactPhone:false,customTerms:['模拟蓝枫']
   });
   if(hidden.blocked||hidden.redactedCount!==1||hidden.affectedPages.join()!=='1')throw Error('wrapped term');
   const mirror={paraIndex:0,quote:'Mirror reference',note:'第二页批注'};
   const marked=await pdfCall('export_annotated_pdf',{annotations:[mirror]});
   if(marked.writtenCount!==1)throw Error('missing mirror annotation');
   const rejected=await pdfCall('export_annotated_pdf',{annotations:[mirror,{...mirror,page:3}]})
      .then(()=>false,e=>String(e).includes('页码无效'));
   if(!rejected)throw Error('invalid page should prevent partial output');
   await note('native PDF continuation, redaction and annotations passed');
   const filePath=owner.path+'/虚构审改.docx';
   const readDraft=()=>invoke('read_docx_for_redline',{filePath});
   const paragraphs=await readDraft();
   const heading=paragraphs.find(p=>p.text==='虚构修订样本');
   if(!heading?.sourceVersion)throw Error('no Word source version');
   const revise=newText=>invoke('apply_docx_redline_edits',{filePath,
     sourceVersion:heading.sourceVersion,edits:[{index:heading.index,newText}]});
   const saved=await revise('虚构审改标题');
   if(saved.changedCount!==1||saved.author!=='律师')throw Error('wrong revision receipt');
   const stale=await revise('旧窗口内容').then(()=>false,e=>String(e).includes('文件已变更'));
   const latest=await readDraft();
   if(!stale||latest[heading.index].text!=='虚构审改标题'||
      latest[heading.index].sourceVersion===heading.sourceVersion||
      !latest.some(p=>p.text==='测试金额为201元。'))throw Error('Word revision conflict');
   await note('native Word version and prior revisions verified');
   const refineRequest={casePath:owner.path,relPath:'虚构证据1.pdf'};
   const refine=()=>invoke('run_mineru_refine_file',refineRequest);
   const adopt=reviewVersion=>invoke('adopt_mineru_draft',{...refineRequest,reviewVersion});
   const earlier=await refine(), later=await refine();
   if(!earlier.ok||!later.ok||!earlier.reviewVersion||!earlier.mineruText.endsWith('FIRSTVERSION')||
      !later.mineruText.endsWith('SECONDVERSION'))throw Error('missing comparison tail');
   const refused=await adopt(earlier.reviewVersion).then(()=>false,e=>String(e).includes('已变化'));
   if(!refused)throw Error('stale review accepted');
   await adopt(later.reviewVersion);
   const searchReview=query=>invoke('search_case_knowledge',{caseId:owner.id,query});
   const checked=await searchReview('SECONDVERSION');
   if(checked.length!==1||checked[0].relPath!==refineRequest.relPath||checked[0].page!==2||
      (await searchReview('FIRSTVERSION')).length)throw Error('wrong reviewed text or page');
   await note('native synthetic refinement, stale refusal and page 2 verified');

   const externalDir=rootDir.slice(0,rootDir.lastIndexOf('/'))+'/任意结构';
   const linked=await invoke('import_as_new_case',{rootDir,sourcePaths:[externalDir],caseName:'模拟关联'});
   const casePath=linked.path;
   const [box]=await invoke('read_case_tree',{casePath});
   const file=box.children[0].children[0];
   if(box.readonly||file.readonly||file.name!=='样本.txt')throw Error('import still locked');
   const evidence=await invoke('create_case_folder',{casePath,parentRelPath:null,folderName:'2.对方诉辩材料'});
   const fileNamed=await invoke('rename_case_file',{casePath,filePath:file.path,newName:'新名称.txt'});
   const fileMoved=await invoke('move_case_file',{casePath,filePath:fileNamed,targetDir:evidence});
   const folderNamed=await invoke('rename_case_file',{casePath,filePath:evidence,newName:'案卷材料'});
   const nested=await invoke('move_case_file',{casePath,filePath:folderNamed,targetDir:box.path});
   if(!fileMoved.endsWith('/新名称.txt'))throw Error('wrong destination');
   const draft=await invoke('save_draft_to_case',{casePath,title:'模拟',content:'工作稿'});
   const renamed=await invoke('rename_case_file',{casePath,filePath:draft,newName:'二稿.md'});
   await invoke('move_case_file',{casePath,filePath:renamed,targetDir:casePath});
   const original=await invoke('read_file_text',{filePath:nested+'/新名称.txt'});
   if(original.content!=='模拟原件')throw Error('original changed');
   await note('U-002 imported and standard paths: rename, move, read-back and draft passed');
 }
 await note('DONE '+phase)
}catch(e){await note('FAILED '+String(e)+' '+document.body.innerText.slice(-650))}
