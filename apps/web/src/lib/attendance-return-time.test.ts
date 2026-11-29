import { expect, it } from 'vitest';
import { formatAttendanceReturnLocal, parseAttendanceReturnLocal } from './attendance-return-time';
it('interpreta o retorno no fuso comercial e não no navegador', () => {
 expect(parseAttendanceReturnLocal('2026-11-30T08:00','America/Sao_Paulo')).toBe('2026-11-30T11:00:00.000Z');
 expect(formatAttendanceReturnLocal('2026-11-30T11:00:00Z','America/Sao_Paulo')).toBe('2026-11-30T08:00');
 expect(parseAttendanceReturnLocal('2026-02-30T08:00','America/Sao_Paulo')).toBeNull();
});
