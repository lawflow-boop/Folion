"""Check effective text in both revision views, independently of the writer."""
from pathlib import Path
from xml.etree import ElementTree as ET
import json
import subprocess
import sys
import zipfile

d = Path.cwd()/'word'
p = d/'revision.docx'
original, revised = '测试金额为200元。', '测试金额为201元。'
data = d/'revision.json'
data.write_text(json.dumps({'title':'虚构修订样本','content':original}))
subprocess.run([sys.executable,'scripts/docx_export.py',data,p],check=True)
def redline(*args):
    return json.loads(subprocess.check_output([sys.executable,'scripts/docx_redline.py',*args]))
idx, = (x['index'] for x in redline('read',p)['paragraphs'] if x['text']==original)
res = redline('apply',p,json.dumps([{'index':idx,'newText':revised}]),'律师')
assert res['changedCount']==1
w='{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'
with zipfile.ZipFile(p) as z:
    para = list(ET.fromstring(z.read('word/document.xml')).iter(w+'p'))[idx]
for tag in ['ins','del']:
    nodes = list(para.iter(w+tag))
    assert nodes and all(n.get(w+'author')=='律师' for n in nodes)
def read(node, skip):
    if node.tag==w+skip:
        return ''
    if node.tag in [w+'t',w+'delText']:
        return node.text or ''
    return ''.join(read(child, skip) for child in node)
assert read(para,'ins')==original
assert read(para,'del')==revised
print('Revision author and both readings verified')
