import {expect,it} from 'vitest';
import {computeFileSignature} from '../../src/lib/fileSignature';
import {buildFileFingerprintMap,findStaleCitationsForDeliverable} from '../../src/lib/pendingReview';
import type {DeliverableItem,TreeNode} from '../../src/types';

const file: TreeNode = {
  id:'a',kind:'file',name:'甲.txt',relPath:'甲.txt',path:'/demo/甲.txt',
  size:9,modifiedMs:10,fileRevision:'1.21.3',readonly:false,ext:'txt',children:[],
};
const replacement = {...file,fileRevision:'1.22.3'};
it('R19 same mtime and size cannot hide a replaced source from analysis',()=>{
  expect(computeFileSignature([file])).not.toBe(computeFileSignature([replacement]));
});
it('R19 citations retain the file revision across a replacement',()=>{
  expect(buildFileFingerprintMap([file])).not.toEqual(buildFileFingerprintMap([replacement]));
});
it('R19 unchanged source versions have stable fingerprints',()=>{
  expect(buildFileFingerprintMap([file])).toEqual(buildFileFingerprintMap([{...file}]));
  expect(computeFileSignature([file])).toBe(computeFileSignature([{...file}]));
});
it('R19 stale citations pinpoint replaced sources while accepting legacy snapshots',()=>{
  const item = {
    status:'done',cites:[{relPath:file.relPath,label:'甲',paraIndex:0}],
    sourceFingerprints:buildFileFingerprintMap([file]),
  } as DeliverableItem;
  const stale = findStaleCitationsForDeliverable(item,[replacement]);
  expect(stale.map(n=>n.reason)).toEqual(['modified']);
  for (const saved of ['9','9:10']) {
    expect(findStaleCitationsForDeliverable({...item,sourceFingerprints:{[file.relPath]:saved}},[file])).toEqual([]);
  }
});
