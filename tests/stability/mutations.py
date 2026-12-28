from pathlib import Path
import shutil, os, subprocess
repo=Path.cwd().resolve()
r=repo.parent
if not (repo/'manifest.json').is_file() or r/'home'!=Path.home() or (repo/'.git').exists():
    raise RuntimeError('Mutation tests must run inside a disposable QA copy')
out=r/'mutants';out.mkdir()
specs=[
('sign','amounts','negative && cents ? -cents : cents','cents','S01 fixed matrix'),
('version','hearingSessions','if (base.raw === raw) return sessions','if (true) return sessions','rebase a late transcript'),
('review','backend','requireExportReview(runOpinionReview([','void (runOpinionReview([','S06 final Word'),
('owner','hearingSessions','if (base && base.key !== key) return null;','','S02/S03 two cases'),
]
for key,lib,orig,mutated,marker in specs:
 d=out/key;d.mkdir()
 for part in ['src','tests']:
  shutil.copytree(repo/part,d/part)
 for f in ['package.json','vite.config.ts','tsconfig.json']:
  shutil.copy2(repo/f,d/f)
 (d/'node_modules').symlink_to(repo/'node_modules',target_is_directory=True)
 f=d/'src'/'lib'/(lib+'.ts');s=f.read_text();assert s.count(orig)==1
 f.write_text(s.replace(orig,mutated))
 env=dict(os.environ,HOME=str(r/'home'),TMPDIR=str(r/'tmp'))
 res=subprocess.run(['node_modules/.bin/vitest','run','tests/frontend/governance.test.ts','tests/frontend/elevenRegression.test.ts','-t',marker],cwd=d,capture_output=True,text=True,env=env)
 text=res.stdout+res.stderr
 (out/(key+'.log')).write_text(text)
 print(key,res.returncode,[x.strip() for x in text.splitlines() if 'Tests  ' in x])
 assert res.returncode==1 and 'AssertionError' in text and marker in text, text[-400:]
