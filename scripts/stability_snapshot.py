"""Identify every source input, including untracked files. Never package the user's tree."""
import hashlib, json, pathlib, shutil, subprocess, sys
P=pathlib.Path
def manifest(root):
    def git(*args):
        return subprocess.check_output(['git',*args],cwd=root)
    names=git('ls-files','--cached','--others','--exclude-standard','-z').decode().strip('\0').split('\0')
    files={}
    for name in sorted(set(names)):
        f=root/name
        if name not in {'THIRD_PARTY_NOTICES.md','LICENSE','LICENSE-MIT','LICENSE-APACHE','package.json','package-lock.json','vite.config.ts','tsconfig.json','index.html'} and P(name).parts[0] not in {'src','src-tauri','scripts','public','tests'}:
            continue
        if f.is_symlink() or f.resolve()!=f or f.name.startswith('.env') or f.suffix in ('.key','.p12','.pem','.db','.sqlite','.log'):
            raise ValueError('Unexpected input '+name)
        if name not in {'THIRD_PARTY_NOTICES.md','src-tauri/resources/asr/whisper-cli'} and not f.name.startswith('LICENSE') and f.suffix not in {'.bcmap','.c','.h','.cjs','.css','.dylib','.html','.icns','.js','.json','.lock',
                           '.m','.mjs','.pfb','.plist','.png','.py','.rs','.sh','.so','.toml','.ts','.tsx','.ttf','.wasm'}:
            raise ValueError('Unclassified input '+name)
        files[name]=hashlib.sha256(f.read_bytes()).hexdigest()
    return {'revision':git('rev-parse','HEAD').decode().strip(),'digest':hashlib.sha256(json.dumps(files,sort_keys=True).encode()).hexdigest(),'files':files}
def export(root,dest):
    data=manifest(root)
    dest.mkdir()
    for name,sha in data['files'].items():
        out=dest/name
        out.parent.mkdir(parents=True,exist_ok=True)
        shutil.copy2(root/name,out)
        if hashlib.sha256(out.read_bytes()).hexdigest()!=sha:
            raise RuntimeError('source changed '+name)
    (dest/'manifest.json').write_text(json.dumps(data,indent=2)+'\n')
    print(data['digest'],len(data['files']))
if __name__=='__main__':
    export(P.cwd().resolve(),P(sys.argv[1]))
