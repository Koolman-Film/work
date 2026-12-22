'use client';

/**
 * SearchSelect — a drop-in for `<select>` that you can type into.
 *
 *   <SearchSelect name="branchId" defaultValue="" required>
 *     <option value="">— เลือกสาขา —</option>
 *     {branches.map(...)}
 *   </SearchSelect>
 *
 * A real `<select>` stays in the DOM, visually hidden, and remains the form
 * field: it carries `name`, `required` and `form`, so submitting, validation,
 * form reset and an enclosing form's `onChange` all behave as before. Picking an
 * option sets it and fires a native change event.
 *
 * For short fixed lists (a unit, a language) keep a plain `<select>`.
 */

import {
  type ComponentPropsWithoutRef,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '@/lib/utils';
import { matchOptions, readOptions } from './search-select.helpers';
import { FLOATING_PANEL_CLASS, useFloatingPanel } from './use-floating-panel';

type Props = Omit<ComponentPropsWithoutRef<'select'>, 'multiple' | 'size'>;

export function SearchSelect({
  id,
  className,
  children,
  value,
  defaultValue,
  onChange,
  disabled,
  'aria-label': ariaLabel,
  ...selectProps
}: Props) {
  const options = useMemo(() => readOptions(children), [children]);
  const controlled = value !== undefined;
  const [inner, setInner] = useState(String(defaultValue ?? options[0]?.value ?? ''));
  const current = controlled ? String(value) : inner;
  const selected = options.find((o) => o.value === current);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const selectRef = useRef<HTMLSelectElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const listId = useId();
  const matches = matchOptions(options, query);

  const close = useCallback(() => setOpen(false), []);
  useFloatingPanel(open, close, triggerRef, panelRef);

  // React resets an uncontrolled form after its action succeeds; follow it.
  useEffect(() => {
    const form = selectRef.current?.form;
    if (!form) return;
    const onReset = () => setTimeout(() => setInner(selectRef.current?.value ?? ''));
    form.addEventListener('reset', onReset);
    return () => form.removeEventListener('reset', onReset);
  }, []);

  useEffect(() => {
    if (open) document.getElementById(`${listId}-${active}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, active, listId]);

  function show() {
    setQuery('');
    setActive(
      Math.max(
        0,
        options.findIndex((o) => o.value === current),
      ),
    );
    setOpen(true);
  }

  function pick(next: string) {
    const el = selectRef.current;
    if (el && next !== current) {
      // Through the prototype setter, so React sees a user change, not its own.
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set?.call(el, next);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
    setOpen(false);
    triggerRef.current?.focus();
  }

  function onSearchKey(e: React.KeyboardEvent) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const step = e.key === 'ArrowDown' ? 1 : -1;
      setActive((i) => Math.max(0, Math.min(i + step, matches.length - 1)));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const o = matches[active];
      if (o && !o.disabled) pick(o.value);
    } else if (e.key === 'Tab') {
      setOpen(false);
    }
  }

  return (
    <span className={cn('relative block w-full', className)}>
      <button
        ref={triggerRef}
        type="button"
        id={id}
        disabled={disabled}
        aria-label={ariaLabel ? `${ariaLabel}: ${selected?.label ?? ''}` : undefined}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => (open ? close() : show())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
            e.preventDefault();
            show();
          }
        }}
        className="flex min-h-[38px] w-full items-center justify-between gap-2 rounded-md border border-line-strong bg-surface px-3 py-2 text-left text-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500/30 disabled:cursor-not-allowed disabled:opacity-60"
      >
        <span className={cn('truncate', current === '' ? 'text-ink-3' : 'text-ink-1')}>
          {selected?.label ?? ' '}
        </span>
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
          className={cn('shrink-0 text-ink-4 transition', open && 'rotate-180')}
        >
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>

      {/* The form field. Behind the trigger rather than display:none, so the
          browser can still anchor its "please select" message here. */}
      <select
        {...selectProps}
        ref={selectRef}
        value={current}
        disabled={disabled}
        tabIndex={-1}
        aria-hidden="true"
        onFocus={() => triggerRef.current?.focus()}
        onChange={(e) => {
          if (!controlled) setInner(e.target.value);
          onChange?.(e);
        }}
        className="pointer-events-none absolute inset-0 -z-10 size-full opacity-0"
      >
        {children}
      </select>

      {open && (
        // biome-ignore lint/a11y/noStaticElementInteractions: not a control — only stops a surrounding <label> from re-clicking the trigger.
        // biome-ignore lint/a11y/useKeyWithClickEvents: see above; keys are handled by the search box.
        <div
          ref={panelRef}
          popover="manual"
          onClick={(e) => e.preventDefault()}
          className={FLOATING_PANEL_CLASS}
        >
          <input
            autoFocus
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={matches[active] ? `${listId}-${active}` : undefined}
            aria-label="ค้นหา"
            autoComplete="off"
            value={query}
            // The search text is not part of the form it sits in.
            onChange={(e) => {
              e.stopPropagation();
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onSearchKey}
            placeholder="พิมพ์เพื่อค้นหา…"
            className="mb-1.5 block w-full rounded-md border border-line-strong bg-surface px-2.5 py-1.5 text-sm focus:border-primary-500 focus:outline-none focus:ring-2 focus:ring-primary-500/30"
          />
          <div role="listbox" id={listId} className="max-h-60 overflow-auto">
            {matches.map((o, i) => (
              <button
                key={o.value}
                id={`${listId}-${i}`}
                type="button"
                role="option"
                aria-selected={o.value === current}
                tabIndex={-1}
                disabled={o.disabled}
                onClick={() => pick(o.value)}
                onMouseEnter={() => setActive(i)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-sm disabled:cursor-not-allowed disabled:opacity-50',
                  i === active ? 'bg-primary-50 text-primary-700' : 'text-ink-2',
                  o.value === current && 'font-semibold',
                )}
              >
                <span>{o.label}</span>
                {o.value === current && <span className="shrink-0 text-primary-600">✓</span>}
              </button>
            ))}
            {matches.length === 0 && (
              <p className="px-2.5 py-2 text-center text-sm text-ink-4">ไม่พบรายการ</p>
            )}
          </div>
        </div>
      )}
    </span>
  );
}
