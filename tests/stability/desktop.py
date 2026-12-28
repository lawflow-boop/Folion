import os,sys,http.server,json,plistlib,pathlib,subprocess,threading,time,fitz
P=pathlib.Path
d=P.cwd()/'desktop'
settings=json.loads(os.environ['TAURI_CONFIG'])
identity=settings['identifier']
port=int(settings['build']['devUrl'].rsplit(':',1)[1])
if not (identity.startswith('dev.folion.qa') and d.parent.parent == P(os.environ['HOME']).parent
        and (d.parent/'manifest.json').exists() and (d.parent/'node_modules').is_dir()):
 raise RuntimeError('Expected the isolated build, home and application identity')
home=d/'home';tmp=d/'tmp'; root=home/'cases';store=home/'Library'/'Application Support'/'Folion Beta'
store.mkdir(parents=True,exist_ok=True)
for num in ['甲','乙']:
 folder=root/('模拟'+num+'案')
 folder.mkdir(exist_ok=True,parents=True)
 if not (folder/'AGENTS.md').exists():
  (folder/'AGENTS.md').write_text(f'# 模拟{num}案\n\n## 案件基础信息\n- case_id: qa-2026-{num}\n- 程序阶段: 一审\n- 我方地位: 我方为原告\n- 案号: 虚构{num}号\n')
  (folder/'模拟说明.txt').write_text('仅用于离线回归验证'+num)
  for i in [1,2]:
   pdf=fitz.open(); pg=pdf.new_page();pg.insert_text((46,85),'Folion QA Sample '+str(i),fontsize=20);pdf.save(folder/f'虚构证据{i}.pdf')
config={'rootDir':str(root),'initialized':True,'theme':'light','accent':'ink','aiEngine':'offline','autoSyncMd':False,'autoAnalyzeCase':False,'autoOcr':False,'enableFullAgent':False}
(store/'config.json').write_text(json.dumps(config))
app=d/'QA.app'/'Contents'
(app/'Info.plist').write_bytes(plistlib.dumps(dict(CFBundleIdentifier=identity,CFBundleName='FolionQA',CFBundleExecutable='FolionQA',CFBundlePackageType='APPL',NSHighResolutionCapable=True)))
dist=d.parent/'dist'
done=threading.Event()
ok=False
phase=sys.argv[1]
anchor=root/'模拟甲案'/'批注来源.txt'
if phase=='first':
 anchor.write_text('路径验证编号Q830')
if phase=='restart':
 moved=anchor.parent/'新目录'
 moved.mkdir()
 anchor.rename(moved/'外部改名.txt')
 anchor.write_text('旧位置上的其他文件')
if phase=='filing':
 external=home/'任意结构'/'蓝盒'/'2024'
 external.mkdir(parents=True)
 (external/'样本.txt').write_text('模拟原件')
 # Synthetic recognizer in the QA app's private HOME only. Exercise the
 # real command bridge, comparison and adoption without running a model.
 mock=home/'.local/bin/mineru-local'
 mock.parent.mkdir(parents=True,exist_ok=True)
 assert mock.resolve().is_relative_to(d.resolve())
 with mock.open('x') as f:
  f.write('''#!/usr/bin/env python3
from pathlib import Path
import sys
out=Path(sys.argv[sys.argv.index('-o')+1])
flag=Path.home()/'fixture-ran'
label='SECONDVERSION' if flag.exists() else 'FIRSTVERSION'
flag.write_text('ran')
(out/'review.md').write_text('[第1页]\\n'+'甲'*12500+'\\n[第2页]\\n'+label)
''')
 mock.chmod(0o700)
 for folder,name in [('2.对方诉辩材料','01 模拟原件.txt'),('工作稿','02 模拟副本.txt')]:
  parent=root/'模拟甲案'/folder
  parent.mkdir(exist_ok=True)
  (parent/name).write_bytes(b'Fictional duplicate QA only')
 (root/'模拟甲案'/'虚构审改.docx').write_bytes((d.parent/'word/revision.docx').read_bytes())
 with fitz.open() as pdf:
  page=pdf.new_page()
  page.insert_text((45,120),'虚构受托人模拟蓝',fontname='china-s',fontsize=12)
  page.insert_text((45,138),'枫应予核对，保留这段说明。',fontname='china-s',fontsize=12)
  pdf.new_page().insert_text((45,120),'Mirror reference only')
  pdf.save(root/'模拟甲案'/'补充样本.pdf')
class Local(http.server.SimpleHTTPRequestHandler):
 def __init__(self,*a,**k):super().__init__(*a,directory=str(dist),**k)
 def log_message(self,*a):pass
 def do_GET(self):
  if self.path in ['/','/index.html','/qa.js']:
   isjs=self.path.endswith('.js')
   data=('const phase='+json.dumps(phase)+', expectedRoot='+json.dumps(str(root))+';\n'+P(__file__).with_suffix('.js').read_text()) if isjs else (dist/'index.html').read_text().replace('</body>','<script type="module" src="/qa.js"></script></body>')
   self.send_response(200);self.send_header('Content-Type',('application/javascript' if isjs else 'text/html')+'; charset=utf-8');self.send_header('Cache-Control','no-store');self.end_headers();self.wfile.write(data.encode())
  else:super().do_GET()
 def do_POST(self):
  global ok
  if self.path!='/qa-log' or self.headers.get('Origin')!=settings['build']['devUrl']:
   self.send_error(403)
   return
  msg=self.rfile.read(min(4096,int(self.headers['Content-Length']))).decode()
  print(msg,flush=True);self.send_response(200);self.end_headers()
  if msg.startswith(('DONE','FAILED')):
   ok=msg=='DONE '+phase
   done.set()
server=http.server.ThreadingHTTPServer(('127.0.0.1',port),Local)
threading.Thread(target=server.serve_forever,daemon=True).start()
env=dict(HOME=str(home),CFFIXED_USER_HOME=str(home),TMPDIR=str(tmp)+'/',TMP=str(tmp),TEMP=str(tmp),LANG='en_US.UTF-8',PATH='/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin',PYTHONDONTWRITEBYTECODE='1')
p=subprocess.Popen([str(app/'MacOS'/'FolionQA')],cwd=d,env=env)
try:
 for _ in range(240):
  if done.wait(.25) or p.poll()!=None:break
 time.sleep(1.5)
finally:
 if p.poll()==None:p.terminate()
 p.wait(timeout=10)
 server.shutdown()
print('ok',ok,flush=True)
sys.exit(0 if ok else 1)
