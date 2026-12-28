from pathlib import Path
import zipfile,sys,fitz,os
from xml.etree import ElementTree as ET
d=Path.cwd()/'word'
for doc in ['list','desktop','revision','book']:
 if doc!='book':
  with zipfile.ZipFile(d/(doc+'.docx')) as z:
   assert not z.testzip()
   for name in z.namelist():
    if name.endswith(('.xml','.rels')): ET.fromstring(z.read(name))
   s=z.read('word/document.xml').decode()
   assert '987654' not in s and '02-30' not in s
   if doc in ['list','desktop']:
    assert 'tblHeader' in s and 'gridSpan' in s
   if doc=='list':assert '证明本案' in s
   if doc=='desktop':assert all(f'虚构证据{i}' in s for i in (1,2))
 pdf=fitz.open(d/(doc+'.pdf'))
 assert len(pdf)>0
 print(doc,len(pdf))
 if doc=='book':assert len(pdf)==2
 for i,page in enumerate(pdf,1):
  txt=page.get_text()
  assert '987654' not in txt and '02-30' not in txt
  if doc=='book':
   assert f'QA Sample {i}' in txt and f'第 {i} 页 / 共 2 页' in txt
   if i==1:print('bookmarks',pdf.get_toc())
  page.get_pixmap(matrix=fitz.Matrix(.62,.62)).save(d/f'{doc}-{i}.png')

owner=Path.cwd()/'desktop/home/cases/模拟甲案'
out=owner/'Folion成果输出'
with fitz.open(owner/'补充样本.pdf') as original:
 assert '模拟蓝枫' in original[0].get_text().replace('\n','')
 assert all(not list(p.annots()) for p in original)
with fitz.open(out/'续册.pdf') as continuation:
 assert len(continuation)==2
 for n,page in enumerate(continuation,11):
  assert f'续-{n:03d}' in page.get_text() and f'第 {n} 页 / 本册共 2 页' in page.get_text()
with fitz.open(out/'脱敏副本/补充样本_脱敏版.pdf') as hidden:
 text=hidden[0].get_text()
 assert '模拟蓝' not in text and '枫' not in text and '应予核对' in text
 assert 'Mirror reference' in hidden[1].get_text()
marked,=(out/'批注副本').glob('*.pdf')
with fitz.open(marked) as pdf:
 assert not list(pdf[0].annots())
 page=pdf[1]
 annotation,=page.annots()
 assert annotation.info['content']=='第二页批注'
 assert annotation.rect.intersects(page.search_for('Mirror reference')[0])
print('native PDF outputs verified')
with zipfile.ZipFile(owner/'虚构审改.docx') as z:
 assert not z.testzip()
 doc=ET.fromstring(z.read('word/document.xml'))
 def revision_view(node,omit):
  tag=node.tag.split('}')[-1]
  if tag==omit:return ''
  if tag in ('t','delText'):return node.text or ''
  return ''.join(revision_view(c,omit) for c in node)
 accepted=revision_view(doc,'del')
 rejected=revision_view(doc,'ins')
 assert '虚构审改标题' in accepted and '测试金额为201元。' in accepted
 assert '虚构修订样本' in rejected and '测试金额为200元。' in rejected
 assert '旧窗口内容' not in accepted+rejected
print('native Word accepted and rejected text verified')
