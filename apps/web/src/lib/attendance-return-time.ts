export function formatAttendanceReturnLocal(iso: string, timeZone: string): string {
 const parts = new Intl.DateTimeFormat('sv-SE', { timeZone, year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23' }).formatToParts(new Date(iso));
 const get = (name: string) => parts.find(p => p.type === name)?.value;
 return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}
export function parseAttendanceReturnLocal(value: string, timeZone: string): string | null {
 if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return null;
 const desired = Date.parse(`${value}Z`); if (!Number.isFinite(desired)) return null;
 let instant = desired;
 for (let i=0; i<3; i++) { const shown = Date.parse(`${formatAttendanceReturnLocal(new Date(instant).toISOString(),timeZone)}Z`); instant += desired - shown; }
 const result = new Date(instant).toISOString();
 return formatAttendanceReturnLocal(result,timeZone) === value ? result : null;
}
