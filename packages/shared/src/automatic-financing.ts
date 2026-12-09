import { bankSchema, manualFinancingCompatibility, type ManualBank } from './manual-financing.js';

type Vehicle = {tipo:string; condicao:string; placa?:string};
export type BankAvailability = {bank:string;available:boolean;zeroKm?:boolean};
export function automaticFinancingBanks(configured:readonly string[], directory:readonly BankAvailability[], vehicle:Vehicle): ManualBank[] {
  return [...new Set(configured)].flatMap(name=>{
    const bank=bankSchema.safeParse(name);
    const entry=directory.find(row=>row.bank===name);
    if(!bank.success || !entry?.available || vehicle.condicao==='novo' && entry.zeroKm!==true) return [];
    return manualFinancingCompatibility(vehicle,[name]) ? [] : [bank.data];
  });
}
export function financingConsentQuestion(model:string, year:number, down:number, banks:readonly string[], details:{price:number;condicao:string}) {
  const money=down.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
  const price=details.price.toLocaleString('pt-BR',{style:'currency',currency:'BRL'}).replace(/\u00a0/g,' ');
  return `Para financiar ${model} (${year}, ${details.condicao==='novo'?'0 km':'usado'}) por ${price}, com entrada de ${money}, você autoriza a Moto e Trilha a compartilhar seus dados com a CredPro e consultar seu crédito uma vez nos bancos ${banks.join(', ')}? Responda AUTORIZO para continuar.`;
}
