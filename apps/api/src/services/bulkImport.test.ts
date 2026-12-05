// Session 64 — bulk upload: reading the CSV and checking each row.
import { describe, expect, it } from 'vitest';
import { TASK_TEMPLATE_HEADERS, TASK_TEMPLATE_SAMPLE, deadlineValue, detectDelimiter, findPerson, matchTaskHeadings, parseCsv, parseDateOnly, parseTaskCsv, toCsv, MAX_IMPORT_ROWS, type Person } from './bulkImport.js';

const PEOPLE: Person[] = [
  { id: 'u1', name: 'Ada Obi', email: 'ada@x.test' },
  { id: 'u2', name: 'Femi Cole', email: 'femi@x.test' },
  { id: 'u3', name: 'Sam Twin', email: 'sam1@x.test' },
  { id: 'u4', name: 'Sam Twin', email: 'sam2@x.test' },
];

describe('parseCsv', () => {
  it('reads quotes, doubled quotes, commas and line breaks inside a cell', () => {
    const t = 'a,b\r\n"x, y","say ""hi"""\r\n"two\nlines",z\r\n';
    expect(parseCsv(t)).toEqual([['a', 'b'], ['x, y', 'say "hi"'], ['two\nlines', 'z']]);
  });
  it('drops a byte-order mark and blank lines', () => {
    expect(parseCsv('\uFEFFa,b\n\n1,2\n\n')).toEqual([['a', 'b'], ['1', '2']]);
  });
  it('reads semicolon and tab files (Excel in some regions)', () => {
    expect(detectDelimiter('a;b;c\n1;2;3')).toBe(';');
    expect(detectDelimiter('a\tb\tc')).toBe('\t');
    expect(detectDelimiter('"a;b",c')).toBe(',');
    expect(parseCsv('title;status\nX;done')).toEqual([['title', 'status'], ['X', 'done']]);
  });
  it('keeps a last row with no final newline', () => {
    expect(parseCsv('a,b\n1,2')).toEqual([['a', 'b'], ['1', '2']]);
  });
});

describe('headings and values', () => {
  it('matches headings however they are typed', () => {
    const m = matchTaskHeadings(['  Task Name ', 'Due_Date', 'Assigned To', 'Dept', 'Favourite colour']);
    expect(m.columns).toEqual({ title: 0, deadline: 1, assignee: 2, department: 3 });
    expect(m.ignored).toEqual(['Favourite colour']);
  });
  it('reads dates day-first and rejects impossible ones', () => {
    expect(parseDateOnly('2026-12-31')).toBe('2026-12-31');
    expect(parseDateOnly('31/12/2026')).toBe('2026-12-31');
    expect(parseDateOnly('5-3-2026')).toBe('2026-03-05');
    expect(parseDateOnly('31/02/2026')).toBeNull();
    expect(parseDateOnly('12/31/2026')).toBeNull();
    expect(parseDateOnly('tomorrow')).toBeNull();
  });
  it('a bare deadline date means 17:00 in Abuja; a time is kept', () => {
    expect(deadlineValue('2026-12-10')).toBe('2026-12-10T17:00:00+01:00');
    expect(deadlineValue('10/12/2026')).toBe('2026-12-10T17:00:00+01:00');
    expect(deadlineValue('2026-12-10 15:30')).toBe('2026-12-10T15:30:00+01:00');
    expect(deadlineValue('2026-12-10T09:00:00Z')).toBe('2026-12-10T09:00:00Z');
    expect(deadlineValue('nope')).toBeNull();
  });
  it('finds people by email, then by a unique name', () => {
    expect(findPerson(PEOPLE, 'ADA@x.test').person?.id).toBe('u1');
    expect(findPerson(PEOPLE, 'femi cole').person?.id).toBe('u2');
    expect(findPerson(PEOPLE, 'Sam Twin').problem).toMatch(/matches 2 people/);
    expect(findPerson(PEOPLE, 'nobody@x.test').problem).toMatch(/isn't a member/);
    expect(findPerson(PEOPLE, '  ')).toEqual({});
  });
});

describe('parseTaskCsv', () => {
  const csv = [
    'ID,Title,Status,Priority,Assignee,Deadline,Time needed (minutes),Repeats,Checklist',
    'T-1,Send redline,in progress,HIGH,ada@x.test,10/12/2026,90,weekly,Read; Send; Confirm',
    ',Book venue,,,,,,,',
  ].join('\n');

  it('reads good rows and fills the fields', () => {
    const r = parseTaskCsv(csv, PEOPLE);
    expect(r.fileError).toBeUndefined();
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'ok']);
    expect(r.rows[0]!.line).toBe(2);
    expect(r.rows[0]!.parsed).toEqual({
      externalRef: 'T-1', title: 'Send redline', status: 'in_progress', priority: 'high', assignedToUserId: 'u1',
      deadline: '2026-12-10T17:00:00+01:00', estimateMinutes: 90, recurrence: 'weekly', checklist: ['Read', 'Send', 'Confirm'],
    });
    expect(r.rows[1]!.parsed).toEqual({ title: 'Book venue', checklist: [] });
  });

  it('reports each bad row with its line and reasons, and keeps the good ones', () => {
    const bad = [
      'Title,Status,Priority,Assignee,Deadline,Time needed',
      'Good one,done,low,,2026-12-01,15',
      ',done,,,,',
      'Odd status,maybe,whenever,ghost@x.test,32/13/2026,0',
    ].join('\n');
    const r = parseTaskCsv(bad, PEOPLE);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'error', 'error']);
    expect(r.rows[1]!.errors).toEqual(['Title is empty']);
    expect(r.rows[2]!.line).toBe(4);
    expect(r.rows[2]!.errors.join(' | ')).toMatch(/Status "maybe"/);
    expect(r.rows[2]!.errors.join(' | ')).toMatch(/Priority "whenever"/);
    expect(r.rows[2]!.errors.join(' | ')).toMatch(/isn't a member/);
    expect(r.rows[2]!.errors.join(' | ')).toMatch(/Deadline "32\/13\/2026"/);
    expect(r.rows[2]!.errors.join(' | ')).toMatch(/Time needed "0"/);
  });

  it('flags a deadline before the start date', () => {
    const r = parseTaskCsv('Title,Start date,Deadline\nX,2026-12-10,2026-12-01', PEOPLE);
    expect(r.rows[0]!.errors).toEqual(['Deadline is before the start date']);
  });

  it('flags the second of two rows with the same ID or title in one file', () => {
    const r = parseTaskCsv('ID,Title\nA,One\nA,Two\n,Same\n,same', PEOPLE);
    expect(r.rows.map((x) => x.outcome)).toEqual(['ok', 'error', 'ok', 'error']);
    expect(r.rows[1]!.errors).toEqual(['Same ID as line 2']);
    expect(r.rows[3]!.errors).toEqual(['Same title as line 4']);
  });

  it('refuses a file with no Title column, no rows, or too many rows', () => {
    expect(parseTaskCsv('Name2,Status\nX,done', PEOPLE).fileError).toMatch(/No Title column/);
    expect(parseTaskCsv('', PEOPLE).fileError).toMatch(/empty/);
    expect(parseTaskCsv('Title', PEOPLE).fileError).toMatch(/no rows/);
    const many = 'Title\n' + Array.from({ length: MAX_IMPORT_ROWS + 1 }, (_, i) => `T${i}`).join('\n');
    expect(parseTaskCsv(many, PEOPLE).fileError).toMatch(/limit is 500/);
    expect(parseTaskCsv('Title\n' + Array.from({ length: MAX_IMPORT_ROWS }, (_, i) => `T${i}`).join('\n'), PEOPLE).fileError).toBeUndefined();
  });

  it('keeps unknown columns out of the way and says which', () => {
    const r = parseTaskCsv('Title,Mood\nX,happy', PEOPLE);
    expect(r.rows[0]!.outcome).toBe('ok');
    expect(r.ignoredHeadings).toEqual(['Mood']);
  });

  it('gives back the original cells of a row, for the fix-and-retry file', () => {
    const r = parseTaskCsv('Title,Status\nX,maybe', PEOPLE);
    expect(r.rows[0]!.raw).toEqual(['X', 'maybe']);
    expect(r.headings).toEqual(['Title', 'Status']);
  });
});

describe('toCsv', () => {
  it('quotes what needs quoting and round-trips', () => {
    const rows = [['Title', 'Problem'], ['a, b', 'say "hi"'], ['line\nbreak', 'x']];
    expect(parseCsv(toCsv(rows))).toEqual(rows);
  });
});

describe('the downloadable template', () => {
  it('has a column the importer recognises for every heading, and its sample row is valid', () => {
    const m = matchTaskHeadings(TASK_TEMPLATE_HEADERS);
    expect(m.ignored).toEqual([]);
    expect(Object.keys(m.columns)).toHaveLength(TASK_TEMPLATE_HEADERS.length);
    const csv = toCsv([TASK_TEMPLATE_HEADERS, TASK_TEMPLATE_SAMPLE]);
    const r = parseTaskCsv(csv, [{ id: 'u1', name: 'Ada', email: 'ada@example.com' }]);
    expect(r.rows[0]!.errors).toEqual([]);
    expect(r.rows[0]!.parsed?.checklist).toHaveLength(3);
  });
});
