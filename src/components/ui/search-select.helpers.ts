import { Children, Fragment, isValidElement, type ReactNode } from 'react';

export type SelectOption = { value: string; label: string; disabled: boolean };

function text(node: ReactNode): string {
  return Children.toArray(node)
    .map((n) => {
      if (typeof n === 'string' || typeof n === 'number') return String(n);
      return isValidElement<{ children?: ReactNode }>(n) ? text(n.props.children) : '';
    })
    .join('');
}

/** Read `<option>` children into data, looking through arrays and fragments. */
export function readOptions(children: ReactNode): SelectOption[] {
  return Children.toArray(children).flatMap((n): SelectOption[] => {
    if (!isValidElement<{ value?: unknown; disabled?: boolean; children?: ReactNode }>(n))
      return [];
    if (n.type === Fragment) return readOptions(n.props.children);
    if (n.type !== 'option') return [];
    const label = text(n.props.children);
    return [{ value: String(n.props.value ?? label), label, disabled: Boolean(n.props.disabled) }];
  });
}

const norm = (s: string) => s.normalize('NFC').toLowerCase().trim();

/** Options whose label contains every word typed, in any order. The empty
 *  "— เลือก —" row is a prompt, not a result, so it hides once you type. */
export function matchOptions(options: readonly SelectOption[], query: string): SelectOption[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...options];
  return options.filter((o) => {
    const label = norm(o.label);
    return o.value !== '' && words.every((w) => label.includes(w));
  });
}
