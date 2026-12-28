import { expect, it } from 'vitest';
import { annotationLinks, manualMove, movedPaths } from '../../src/lib/annotationLinks';
import { readAnnotations } from '../../src/lib/sessionIntegrity';
import type { AnnotationItem, TreeNode } from '../../src/types';

const doc = (relPath: string, fileIdentity: string): TreeNode => ({
  fileIdentity, relPath, path: '/案/' + relPath, id: relPath, name: relPath.split('/').at(-1)!,
  kind: 'file', ext: 'pdf', size: 10, readonly: false, children: [],
});
const a = doc('甲.pdf', 'A');
const b = doc('乙.pdf', 'B');
const moved = doc('模拟/改名.pdf', 'A');
const item: AnnotationItem = {id:'1', filePath:a.path, paraIndex:3, page:2, quote:'原文', note:'核对', color:'hl-blue', createdAt:'10:00'};

it('U003 binds legacy rows, survives restart and path reuse, and keeps quote and page', () => {
  const bound = annotationLinks([a, b])([item]);
  expect(bound[0].fileIdentity).toBe('A');
  const current = [moved,doc(a.relPath, 'C')];
  const next = annotationLinks(current)(readAnnotations(JSON.stringify(bound)));
  expect(next[0]).toMatchObject({...item,filePath:moved.path, fileName:moved.name,relPath:moved.relPath,fileIdentity:'A'});
  expect(annotationLinks(current)(next)).toBe(next);
  expect(movedPaths([a,b],current).get(a.path)).toEqual(moved);
});
it('U003 swaps and replacement do not attach displaced annotations to the occupying document', () => {
  const notes = annotationLinks([a,b])([item,{...item,id:'2',filePath:b.path}]);
  const swap = annotationLinks([doc(a.relPath,'B'),doc(b.relPath,'A')])(notes);
  expect(swap.map(n=>n.filePath)).toEqual([b.path,a.path]);
  const replaced = annotationLinks([doc(b.relPath,'A')])(notes);
  expect(replaced[0].filePath).toBe(b.path);
  expect(replaced[1]).toMatchObject({linkPending:true, fileIdentity:'B',note:'核对'});
  expect(annotationLinks([a,b])(replaced)[1].linkPending).toBeFalsy();
});
it('U003 does not guess among hard links or attach an orphan to a newly occupied path', () => {
  const bound = annotationLinks([a])([item]);
  expect(annotationLinks([moved,doc('丙.pdf','A')])(bound)[0].linkPending).toBe(true);
  const missing = annotationLinks([])([item]);
  expect(annotationLinks([a])(missing)[0].linkPending).toBe(true);
  expect(movedPaths([a,doc('另.pdf','A')],[moved]).size).toBe(0);
  expect(()=>readAnnotations('[{"id":"a","fileIdentity":{}}]')).toThrow();
});

it('U003 applies an explicit folder move on a volume without persistent identities', () => {
  const before = {...doc('别名/甲.pdf',''),fileIdentity:undefined};
  const after = {...doc('新目录/甲.pdf',''),fileIdentity:undefined};
  const [row] = manualMove([{...item,filePath:before.path}],[before],[after],'/案/别名','/案/新目录');
  expect(row).toMatchObject({filePath:after.path,relPath:after.relPath,note:item.note});
  expect(row.linkPending).toBeFalsy();
});
