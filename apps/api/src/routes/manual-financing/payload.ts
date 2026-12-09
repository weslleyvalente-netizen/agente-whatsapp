import {providerModel} from '@aula-agente/database';
export {providerPayload} from '@aula-agente/database';
export function sandboxApplication(scenario:'approved'|'rejected'|'mixed',banks:string[]){
 // Official synthetic CPFs select outcomes; no real customer fields accepted.
 const cpf=scenario==='approved'?'11111111119':scenario==='rejected'?'11111111110':'11111111111';
 return {customer:{name:'Cliente fictício sandbox',cpf,phone:'11999999999',birthDate:'1990-01-01',hasDriverLicense:true},vehicle:{source:'external',tipo:'moto',marca:'Honda',modelo:'CG 160',ano:2024,preco:18000},banks};
}
export function publicCase(row:any,application:any){
 const v=application.vehicle,c=application.customer;
 return {id:row.id,mode:row.mode,state:row.state,createdAt:row.created_at,banks:row.banks,results:row.revoked_at?[]:row.results,
  customer:{name:c.name,cpf:'***.***.***-'+String(c.cpf).slice(-2)},vehicle:{source:v.source,marca:v.marca,modelo:providerModel(v.modelo,v.versao),ano:v.ano,preco:v.preco,condicao:v.condicao??null,hasPlate:!!v.placa},desiredCredit:application.desiredCredit??null,consentExpiresAt:row.consent_expires_at,
  errorCode:row.error_code,providerId:row.provider_id??null};
}
