import {describe,it,expect} from 'vitest';
import {automaticFinancingBanks} from './automatic-financing.js';
const configured=['PAN','Bradesco Turbo','C6','BV'];
const directory=[{bank:'PAN',available:true,zeroKm:false},{bank:'C6',available:false},{bank:'BV',available:true,zeroKm:false},{bank:'Bradesco Turbo',available:true,zeroKm:true},{bank:'Safra',available:true,zeroKm:true}];
describe('configured lenders for automatic individual vehicle financing',()=>{
 it('uses all compatible configured banks for a plated used motorcycle',()=>expect(automaticFinancingBanks(configured,directory,{tipo:'moto',condicao:'usado',placa:'ABC1D23'})).toEqual(['PAN','Bradesco Turbo','BV']));
 it('excludes PAN without a plate and unknown lenders',()=>expect(automaticFinancingBanks([...configured,'unknown'],directory,{tipo:'moto',condicao:'usado'})).toEqual(['Bradesco Turbo','BV']));
 it('requires confirmed 0 km capability and never invents a fallback',()=>{
  expect(automaticFinancingBanks(configured,directory,{tipo:'moto',condicao:'novo'})).toEqual(['Bradesco Turbo']);
  expect(automaticFinancingBanks(configured,[{bank:'Bradesco Turbo',available:true}],{tipo:'moto',condicao:'novo'})).toEqual([]);
 });
});
