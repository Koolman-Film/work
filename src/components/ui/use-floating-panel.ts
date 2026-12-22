'use client';

import { type RefObject, useEffect, useLayoutEffect } from 'react';

const GAP = 4;
const EDGE = 8;

/**
 * Drives a dropdown panel shown in the browser's top layer (`popover="manual"`),
 * so a dialog or a scrolling table can never clip it. While open it stays pinned
 * to its trigger, flips above when there is more room there, and closes on an
 * outside press or Esc. Esc is swallowed: it closes this panel, not the dialog
 * the field sits in.
 *
 * The panel element must be rendered only while `open`.
 */
export function useFloatingPanel(
  open: boolean,
  onClose: () => void,
  anchorRef: RefObject<HTMLElement | null>,
  panelRef: RefObject<HTMLElement | null>,
) {
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    const panel = panelRef.current;
    if (!open || !anchor || !panel) return;
    panel.showPopover?.();

    function place() {
      if (!anchor || !panel) return;
      const a = anchor.getBoundingClientRect();
      const width = Math.min(Math.max(a.width, 224), window.innerWidth - EDGE * 2);
      panel.style.width = `${width}px`;
      const height = panel.offsetHeight;
      const below = window.innerHeight - a.bottom - EDGE;
      const flip = height > below && a.top > below;
      panel.style.top = `${flip ? Math.max(EDGE, a.top - GAP - height) : a.bottom + GAP}px`;
      panel.style.left = `${Math.max(EDGE, Math.min(a.left, window.innerWidth - width - EDGE))}px`;
    }
    place();
    // The list shrinks as you type, which moves a panel opened upwards.
    const resize = new ResizeObserver(place);
    resize.observe(panel);
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    return () => {
      resize.disconnect();
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
    };
  }, [open, anchorRef, panelRef]);

  useEffect(() => {
    if (!open) return;
    function onDown(e: MouseEvent) {
      const t = e.target as Node;
      if (!anchorRef.current?.contains(t) && !panelRef.current?.contains(t)) onClose();
    }
    function onKey(e: KeyboardEvent) {
      if (e.key !== 'Escape') return;
      e.stopPropagation();
      onClose();
      anchorRef.current?.focus();
    }
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open, onClose, anchorRef, panelRef]);
}

/** Classes that undo the browser's default `[popover]` box. */
export const FLOATING_PANEL_CLASS =
  'fixed inset-auto m-0 rounded-xl border border-line bg-surface p-1.5 text-ink-1 shadow-lg';
