import type { CaseDeadlineItem } from '../types';
import { parseIsoDate } from './legalCalculators';

// RFC 5545 §§3.1, 3.3.11 and 3.6.1. Escape text before folding, and
// count encoded bytes so a continuation never splits a Chinese character.
function escapeText(value: string) {
  return value.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/[,;]/g, '\\$&');
}

function fold(line: string) {
  let result = '';
  let bytes = 0;
  const encoder = new TextEncoder();
  for (const c of line) {
    const size = encoder.encode(c).length;
    if (bytes + size > 75) {
      result += '\r\n ';
      bytes = 1;
    }
    result += c;
    bytes += size;
  }
  return result;
}

export function deadlineCalendar(caseName: string, items: CaseDeadlineItem[], now = new Date()) {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  const lines = ['BEGIN:VCALENDAR','VERSION:2.0','PRODID:-//Folion//Legal Deadlines//ZH'];
  for (const item of items) {
    if (!parseIsoDate(item.dueDate)) throw new Error('期限日期无效');
    lines.push('BEGIN:VEVENT', 'UID:' + escapeText(item.id) + '@folion', 'DTSTAMP:' + stamp,
      'DTSTART;VALUE=DATE:' + item.dueDate.replace(/-/g, ''),
      'SUMMARY:' + escapeText('[' + caseName + '] ' + item.title),
      'DESCRIPTION:' + escapeText(item.note ?? ''), 'END:VEVENT');
  }
  return [...lines, 'END:VCALENDAR'].map(fold).join('\r\n') + '\r\n';
}
