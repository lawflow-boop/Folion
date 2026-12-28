"""Rebuild a clean, offline QA copy and leave its evidence outside the project."""
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import uuid
import wave
from stability_snapshot import export, manifest


def main():
    if sys.flags.optimize:
        raise RuntimeError('Assertions must be enabled')
    source = Path.cwd().resolve()
    root = Path(tempfile.mkdtemp(prefix='folion-stability-')).resolve()
    repo, home, tmp = root/'source', root/'home', root/'tmp'
    print('Evidence', root, flush=True)
    export(source, repo)
    before = json.loads((repo/'manifest.json').read_text())
    home.mkdir()
    tmp.mkdir()
    if root.is_relative_to(source):
        raise RuntimeError('Use a separate temporary directory')
    env = {k:os.environ[k] for k in ('PATH','RUSTUP_HOME','CARGO_HOME','CARGO_BUILD_JOBS','LANG') if k in os.environ}
    env.setdefault('CARGO_HOME', str(Path.home()/'.cargo'))
    env.setdefault('RUSTUP_HOME', str(Path.home()/'.rustup'))
    target = Path(os.environ.get('FOLION_QA_TARGET',root/'target')).resolve()
    if target.is_relative_to(source) or not target.is_relative_to(Path(tempfile.gettempdir()).resolve()):
        raise RuntimeError('QA target must be a separate temporary build cache')
    env.update(HOME=str(home),CFFIXED_USER_HOME=str(home),TMPDIR=str(tmp),TMP=str(tmp),TEMP=str(tmp),
               CARGO_TARGET_DIR=str(target),CARGO_NET_OFFLINE='true',PYTHONDONTWRITEBYTECODE='1',
               npm_config_cache=os.environ.get('npm_config_cache',str(Path.home()/'.npm')),
               npm_config_offline='true', repo=str(repo))
    completed = []
    def run(label, *args, cwd=repo, data=None):
        print(label, flush=True)
        log = root/(label+'.log')
        with log.open('xb') as f:
            rc = subprocess.run(args,cwd=cwd,env=env,stdout=f,stderr=subprocess.STDOUT,input=data).returncode
        if rc:
            raise RuntimeError(f'{label} failed ({rc}), see {log}')
        completed.append(label)
        (root/'progress.json').write_text(json.dumps(completed))
        return log.read_text(errors='replace')

    run('diff','git','diff','--check','HEAD',cwd=source)
    run('install','npm','ci','--ignore-scripts','--offline','--no-audit','--no-fund')
    for tool in ['node','npm','rustc','cargo','python3','soffice']:
        run(tool,tool,'--version')
    run('chrome','/Applications/Google Chrome.app/Contents/MacOS/Google Chrome','--version')
    run('voice','say','-v','Tingting','-r','230','-o',str(tmp/'voice.aiff'),'不同意')
    run('pcm','afconvert','-f','WAVE','-d','LEI16@16000','-c','1',str(tmp/'voice.aiff'),str(tmp/'voice.wav'))
    with wave.open(str(tmp/'voice.wav')) as f:
        assert (f.getframerate(),f.getnchannels(),f.getsampwidth()) == (16000,1,2)
        (tmp/'voice.pcm').write_bytes(f.readframes(f.getnframes()))
    env['FOLION_TEST_OCR_PYTHON']=os.environ.get('FOLION_TEST_OCR_PYTHON',str(Path.home()/'.local/paddleocr-venv/bin/python'))
    env['FOLION_SYNTHETIC_PCM']=str(tmp/'voice.pcm')
    suite = run('suite','npm','run','test:all')
    for marker in ['Test Files','synthetic_speech_reaches_recognizer','Ran ','\nOK']:
        if marker not in suite:
            raise RuntimeError('Missing suite marker '+marker)
    run('mutations','python3','tests/stability/mutations.py')
    run('build','npm','run','build')
    env['FOLION_QA_ORDER']='alternate' if '--alternate' in sys.argv else 'primary'
    browser = run('browser','npm','run','test:workflow')
    if 'S01. signs' not in browser or 'S02. stale' not in browser or 'S07. late' not in browser or 'skipped 0' not in browser:
        raise RuntimeError('Incomplete browser suite')
    for label in ['verify','checkUI','fees','retry','conflict']:
        run(label,'node',f'tests/stability/{label}.cjs')
    word = repo/'word'
    word.mkdir()
    run('capture','node','--test',str(repo/'tests/stability/render.cjs'),cwd=word)
    run('list','python3','scripts/evidence_list_docx.py',data=(word/'list.json').read_bytes())
    run('revisions','python3','tests/stability/revisions.py')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    env['TAURI_CONFIG']=json.dumps({'identifier':'dev.folion.qa'+uuid.uuid4().hex,
        'build':{'devUrl':f'http://127.0.0.1:{port}'}})
    (root/'identity.json').write_text(env['TAURI_CONFIG'])
    run('native','cargo','build','--locked','--offline','--manifest-path','src-tauri/Cargo.toml')
    desktop=repo/'desktop'
    app=desktop/'QA.app'/'Contents'/'MacOS'
    app.mkdir(parents=True)
    (desktop/'tmp').mkdir()
    shutil.copy2(target/'debug'/'clearfolio',app/'FolionQA')
    phases=['first','restart','tools','export','confirm','filing']
    if '--alternate' in sys.argv:
        phases=['first','tools','restart','export','confirm','filing']
    originals={}
    cases=desktop/'home'/'cases'
    for phase in phases:
        run(phase,'python3','tests/stability/desktop.py',phase)
        current={str(p.relative_to(cases)):hashlib.sha256(p.read_bytes()).hexdigest()
                 for p in cases.glob('*/虚构证据*.pdf')}
        assert len(current)==4 and (not originals or originals==current)
        originals=current
    out=cases/'模拟甲案'/'Folion成果输出'
    assert not (cases/'模拟乙案'/'Folion成果输出').exists()
    doc,=out.glob('*证据清单.docx')
    shutil.copy2(doc,word/'desktop.docx')
    shutil.copy2(out/'证据汇编_连续编页.pdf',word/'book.pdf')
    run('render','soffice','--headless','-env:UserInstallation='+(root/'lo').as_uri(),
        '--convert-to','pdf','--outdir',str(word),*sorted(word.glob('*.docx')))
    run('validate','python3','tests/stability/validate.py')
    for path,sha in before['files'].items():
        if hashlib.sha256((repo/path).read_bytes()).hexdigest()!=sha:
            raise RuntimeError('QA input changed '+path)
    if manifest(source)!=before:
        raise RuntimeError('Source changed during verification')
    print('Automated gates passed', before['digest'], 'Review screenshots and rendered pages separately.')


if __name__=='__main__':
    main()
