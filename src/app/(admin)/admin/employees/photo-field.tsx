'use client';

/**
 * Employee photo field — preview + upload + remove.
 *
 * Belongs to the employee <form>: inside it on create, or beside it on edit,
 * tied by `formId`. It compresses the picked image with the
 * shared selfie compressor, uploads it via the admin's browser Supabase
 * session, and writes the resulting storage key into a hidden `photoKey`
 * input that the server action persists.
 *
 * The hidden input is seeded with the EXISTING key on edit, so submitting
 * an unchanged form re-persists the same key (no accidental wipe). "ลบรูป"
 * sets it to '' → the action stores null and deletes the old object.
 */

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { compressToJpeg, uploadEmployeePhoto } from '@/lib/storage/upload-selfie';
import { createClient } from '@/lib/supabase/browser';
import { Portrait } from './portrait';

type Props = {
  /** Employee id on edit; null on the create form. */
  employeeId: string | null;
  /** Whose photo — titles the full-size view and supplies fallback initials. */
  name?: string;
  /** Existing storage key (edit) so an unchanged save keeps the photo. */
  initialKey: string | null;
  /** Signed URL for the existing photo (edit) for the preview. */
  initialUrl: string | null;
  /** Id of the form to submit with, when rendered outside it. */
  formId?: string;
};

function errMessage(err: unknown): string {
  if (typeof err === 'object' && err !== null && 'message' in err) {
    return String((err as { message: unknown }).message);
  }
  return 'อัปโหลดรูปไม่สำเร็จ';
}

export function PhotoField({ employeeId, name = '', initialKey, initialUrl, formId }: Props) {
  const [key, setKey] = useState<string>(initialKey ?? '');
  const [preview, setPreview] = useState<string | null>(initialUrl);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoomed, setZoomed] = useState(false);
  const unsaved = key !== (initialKey ?? '');
  // The key is per admin + employee, so an admin replacing a photo they uploaded
  // overwrites it in place: the change is live before the form is saved.
  const [replacedInPlace, setReplacedInPlace] = useState(false);

  async function onPick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const supabase = createClient();
      const { data: authData } = await supabase.auth.getUser();
      if (!authData.user) throw { kind: 'upload-failed', message: 'ไม่พบเซสชันผู้ดูแล กรุณาเข้าสู่ระบบใหม่' };
      const blob = await compressToJpeg(file);
      const { key: newKey } = await uploadEmployeePhoto(
        supabase,
        blob,
        authData.user.id,
        employeeId,
      );
      setKey(newKey);
      setReplacedInPlace(newKey === initialKey);
      setPreview(URL.createObjectURL(blob));
    } catch (err) {
      setError(errMessage(err));
    } finally {
      setBusy(false);
    }
  }

  function onRemove() {
    setKey('');
    setPreview(null);
    setError(null);
  }

  return (
    <div className="w-44 shrink-0 space-y-3 sm:w-48">
      <input type="hidden" name="photoKey" value={key} form={formId} />
      {preview ? (
        <button
          type="button"
          aria-label="ดูรูปขนาดใหญ่"
          onClick={() => setZoomed(true)}
          className="block w-full cursor-zoom-in rounded-2xl focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary-400"
        >
          <Portrait name={name} src={preview} className="aspect-[4/5] w-full rounded-2xl" />
        </button>
      ) : (
        <div className="grid aspect-[4/5] w-full place-items-center rounded-2xl border border-dashed border-line-strong bg-surface-sunken text-sm text-ink-3">
          ไม่มีรูป
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <label className="inline-flex cursor-pointer items-center rounded-md border border-line-strong bg-surface px-3 py-1.5 text-sm focus-within:ring-2 focus-within:ring-primary-500/30 hover:bg-surface-hover">
          <input
            id="employee-photo-file"
            type="file"
            accept="image/*"
            className="sr-only"
            onChange={(e) => void onPick(e)}
            disabled={busy}
          />
          {busy ? 'กำลังอัปโหลด...' : preview ? 'เปลี่ยนรูป' : 'อัปโหลดรูป'}
        </label>
        {preview && (
          <Button type="button" variant="ghost" size="sm" onClick={onRemove} disabled={busy}>
            ลบรูป
          </Button>
        )}
      </div>
      {!busy && (unsaved || replacedInPlace) && (
        <p role="status" className="text-xs text-ink-3">
          {unsaved ? 'ยังไม่ได้บันทึก — กดบันทึกด้านล่างเพื่อใช้การเปลี่ยนแปลงนี้' : 'เปลี่ยนรูปแล้ว'}
        </p>
      )}
      {error && (
        <p role="alert" className="text-xs text-red-600">
          {error}
        </p>
      )}
      <Dialog open={zoomed} onClose={() => setZoomed(false)} title={name || 'รูปพนักงาน'}>
        {preview && (
          // biome-ignore lint/performance/noImgElement: object URL / signed URL that next/image can't optimize
          <img
            src={preview}
            alt={name || 'รูปพนักงาน'}
            className="mx-auto mt-3 max-h-[75vh] rounded-xl object-contain"
          />
        )}
      </Dialog>
    </div>
  );
}
