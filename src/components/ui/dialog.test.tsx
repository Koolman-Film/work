import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Dialog } from './dialog';

/**
 * <Dialog> renders inline, so inheritable text styles leak in from wherever its
 * trigger sits. Row actions sit in a table cell, which is right-aligned and
 * `white-space: nowrap` (globals.css): without the resets a long message runs
 * straight out of the panel instead of wrapping.
 */
describe('Dialog panel', () => {
  it('resets the text styles it would inherit from a table cell', () => {
    const html = renderToStaticMarkup(
      <Dialog open onClose={() => {}} title="t">
        body
      </Dialog>,
    );
    const panel = /role="dialog"[^>]*class="([^"]*)"/.exec(html)?.[1]?.split(' ') ?? [];
    expect(panel).toContain('whitespace-normal');
    expect(panel).toContain('text-left');
  });
});
