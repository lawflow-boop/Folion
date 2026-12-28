import {expect,it} from 'vitest';
import {computeFileSignature} from '../../src/lib/fileSignature';
import {buildFileFingerprintMap} from '../../src/lib/pendingReview';
import type {TreeNode} from '../../src/types';

const file=(relPath:string,size:number,modifiedMs?:number):TreeNode=>({
  id:relPath,kind:'file',name:relPath.split('/').at(-1)!,relPath,path:'/demo/'+relPath,
  size,modifiedMs,readonly:false,ext:'txt',children:[],
});
it('R18 same path and size with a later edit still invalidates generated results',()=>{
  const a=file('甲.txt',9,400);
  expect(computeFileSignature([a])).not.toBe(computeFileSignature([{...a,modifiedMs:401}]));
});
it('R18 filenames cannot imitate extra rows in the file signature',()=>{
  const a=[file('a',1),file('b|2\nc',3)];
  const b=[file('a|1\nb',2),file('c',3)];
  expect(computeFileSignature(a)).not.toBe(computeFileSignature(b));
});
it('R18 signature ignores enumeration order but retains index revision and path',()=>{
  const files=[file('甲.txt',9,2),file('乙.txt',3,4)];
  expect(computeFileSignature(files)).toBe(computeFileSignature([...files].reverse()));
  expect(computeFileSignature(files,'x')).not.toBe(computeFileSignature(files,'y'));
  expect(computeFileSignature(files)).not.toBe(computeFileSignature([files[0],file('丙.txt',3,4)]));
});
it('R18 ordinary file names colliding with object properties retain a fingerprint',()=>{
  const map=buildFileFingerprintMap([file('__proto__',33,88),file('constructor',19,70)]);
  expect(JSON.parse(JSON.stringify(map))).toEqual(JSON.parse('{"__proto__":"33:88","constructor":"19:70"}'));
});
