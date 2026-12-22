import type { PermittedBranches } from '@/lib/auth/branch-scope';
import { type EmployeeFilter, type ReportPerson, reportPeople } from '@/lib/reports/queries';
import { signAttendancePhotoUrls } from '@/lib/storage/signed-urls';

/** Who a report row is about, ready for the client: the storage key is swapped
 *  for a short-lived signed URL. */
export type PersonView = Omit<ReportPerson, 'photoKey'> & { photoUrl: string | null };

export async function loadReportPeople(
  filter: EmployeeFilter,
  permitted: PermittedBranches,
): Promise<PersonView[]> {
  const people = await reportPeople(filter, permitted);
  const urls = await signAttendancePhotoUrls(
    people.map((p) => p.photoKey).filter((k): k is string => Boolean(k)),
  );
  return people.map(({ photoKey, ...p }) => ({
    ...p,
    photoUrl: (photoKey && urls.get(photoKey)) || null,
  }));
}
