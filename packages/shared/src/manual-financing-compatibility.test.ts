import {describe,it,expect} from 'vitest';
import {manualFinancingCompatibility} from './manual-financing.js';
describe('CredPro motorcycle compatibility guard',()=>{
 it('rejects PAN without a plate, including mixed bank requests',()=>{
  expect(manualFinancingCompatibility({tipo:'moto'},['PAN','BV'])).toContain('PAN');
  expect(manualFinancingCompatibility({tipo:'moto',placa:' '},['PAN'])).toContain('PAN');
 });
 it('applies the documented zero-km coverage for individual applicants',()=>{
  const novo={tipo:'carro',condicao:'novo'};
  expect(manualFinancingCompatibility(novo,['PAN'])).toContain('PAN');
  expect(manualFinancingCompatibility(novo,['Bradesco Turbo','Omni'])).toBeNull();
  expect(manualFinancingCompatibility({...novo,tipo:'moto'},['Omni'])).toContain('Omni');
  expect(manualFinancingCompatibility({...novo,placa:'ABC1D23'},['Safra'])).toContain('placa');
  expect(manualFinancingCompatibility(novo,['BV','Safra'])).toContain('BV');
 });
 it('does not generalize the observed PAN motorcycle limitation to other flows',()=>{
  expect(manualFinancingCompatibility({tipo:'moto',placa:'ABC1D23'},['PAN'])).toBeNull();
  expect(manualFinancingCompatibility({tipo:'moto'},['BV','C6'])).toBeNull();
  expect(manualFinancingCompatibility({tipo:'carro'},['PAN'])).toBeNull();
 });
});
