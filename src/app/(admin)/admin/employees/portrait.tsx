'use client';

import { useState } from 'react';
import { initials } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * A person's photo, large enough to recognise them by. The parent sets the box
 * size; the image fills it.
 *
 * Portrait box, cropped from the top: these are phone photos, often taller than
 * wide, and a centred crop of a standing person cuts the head off first.
 *
 * Falls back to initials when there is no photo, or when the short-lived signed
 * URL has expired in a tab left open.
 */
export function Portrait({
  name,
  src,
  className,
}: {
  name: string;
  src: string | null;
  className?: string;
}) {
  // Remember WHICH url failed, so picking a new photo is tried again.
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  return (
    <span
      className={cn(
        'grid place-items-center overflow-hidden bg-primary-50 font-display text-4xl font-bold text-primary-700',
        className,
      )}
    >
      {src && src !== failedSrc ? (
        // biome-ignore lint/performance/noImgElement: signed storage URL or local object URL; next/image can't optimize either
        <img
          src={src}
          alt=""
          loading="lazy"
          className="size-full object-cover object-[50%_20%]"
          onError={() => setFailedSrc(src)}
        />
      ) : (
        <span aria-hidden="true">{initials(name)}</span>
      )}
    </span>
  );
}
