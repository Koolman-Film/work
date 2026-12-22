import { describe, expect, it } from 'vitest';
import { matchOptions, readOptions } from './search-select.helpers';

const people = [{ id: '1', name: 'สมชาย ใจดี (ต้น)' }];

describe('readOptions', () => {
  it('reads mapped, nested and mixed-text options', () => {
    const got = readOptions(
      <>
        <option value="">— เลือก —</option>
        {people.map((p) => (
          <option key={p.id} value={p.id} disabled>
            {p.name} · {3} วัน
          </option>
        ))}
        {false}
      </>,
    );
    expect(got).toEqual([
      { value: '', label: '— เลือก —', disabled: false },
      { value: '1', label: 'สมชาย ใจดี (ต้น) · 3 วัน', disabled: true },
    ]);
  });
});

describe('matchOptions', () => {
  const options = [
    { value: '', label: 'สาขาทั้งหมด', disabled: false },
    { value: 'a', label: 'สมชาย ใจดี (ต้น)', disabled: false },
    { value: 'b', label: 'Aung Min (Min)', disabled: false },
  ];
  const ids = (q: string) => matchOptions(options, q).map((o) => o.value);

  it('returns everything for an empty query', () => expect(ids('  ')).toEqual(['', 'a', 'b']));
  it('finds by nickname', () => expect(ids('ต้น')).toEqual(['a']));
  it('ignores case', () => expect(ids('aung')).toEqual(['b']));
  it('matches words in any order', () => expect(ids('ใจดี สมชาย')).toEqual(['a']));
  it('never returns the "all" row as a match', () => expect(ids('สาขา')).toEqual([]));
});
