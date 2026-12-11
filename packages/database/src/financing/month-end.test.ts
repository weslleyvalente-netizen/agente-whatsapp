import {afterEach,expect,it,vi} from 'vitest';
import {monthEndPlan} from './month-end.js';
afterEach(()=>vi.unstubAllEnvs());
function config(days=0,minDays=0){
 vi.stubEnv('CREDPRO_MONTH_END_POLICIES',JSON.stringify({org:{banks:[{bank:'BV',minDays}],businessDaysBeforeClose:days,calendar:{years:[2026,2027],holidays:['2026-12-31','2026-12-25']}}}));
}
it('uses the holiday-adjusted close and defers first submissions on that date',()=>{
 config();expect(monthEndPlan('org','2026-12-01T12:00:00Z',['BV'])?.due).toBe('2026-12-30');
 expect(monthEndPlan('org','2026-12-30T12:00:00Z',['BV'])?.due).toBe('2027-01-29');
});
it('supports earlier business days without repeating a missed run',()=>{
 config(2);expect(monthEndPlan('org','2026-12-01T12:00:00Z',['BV'])?.due).toBe('2026-12-28');
 expect(monthEndPlan('org','2026-12-28T12:00:00Z',['BV'])?.due).toBe('2027-01-27');
});
it('blocks unknown banks, agreements, years and insufficient intervals',()=>{
 config(0,10);
 for(const [org,first,banks] of [['other','2026-12-01',['BV']],['org','2026-12-01',['BV','C6']],['org','2028-01-01',['BV']],['org','2026-12-27',['BV']]] as const)
  expect(monthEndPlan(org,first+'T12:00:00Z',[...banks])).toBeNull();
});
