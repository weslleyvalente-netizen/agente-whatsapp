import {monthEndPolicySchema} from '@aula-agente/shared';
import {requeryDate,saoPauloDate} from './policy.js';
export function monthEndPolicy(org:string){
 try{return monthEndPolicySchema.parse(JSON.parse(process.env.CREDPRO_MONTH_END_POLICIES??'{}')[org]);}
 catch{return null;}
}
export function monthEndPlan(org:string,submitted:string,banks:string[]){
 const policy=monthEndPolicy(org);
 if(!policy||!submitted||!banks.length)return null;
 const rules=banks.map(bank=>policy.banks.find(rule=>rule.bank===bank));
 if(rules.some(rule=>!rule))return null;
 try{
  const first=saoPauloDate(new Date(submitted));
  const {businessDaysBeforeClose,calendar}=policy;
  function scheduledDay(last:string){
   const day=new Date(last+'T12:00:00Z');
   for(let left=businessDaysBeforeClose;left>0;){
    day.setUTCDate(day.getUTCDate()-1);
    if(![0,6].includes(day.getUTCDay())&&!calendar.holidays.includes(day.toISOString().slice(0,10)))left--;
   }
   return day.toISOString().slice(0,10);
  }
  const last=requeryDate(first,policy.calendar);
  const current=scheduledDay(last);
  const due=first<current?current:scheduledDay(requeryDate(last,policy.calendar));
  const minDays=Math.max(...rules.map(rule=>rule!.minDays));
  if((Date.parse(due)-Date.parse(first))/86400000<minDays)return null;
  return {due,minDays,banks};
 }catch{return null;}
}
