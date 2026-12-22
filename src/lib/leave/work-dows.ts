import { prisma } from '@/lib/db/prisma';

/** Days of the week (0=Sun … 6=Sat) on a schedule; null without a schedule. */
export async function loadWorkDows(workScheduleId: string | null): Promise<number[] | null> {
  if (!workScheduleId) return null;
  const days = await prisma.workScheduleDay.findMany({
    where: { workScheduleId },
    select: { dayOfWeek: true },
  });
  return days.map((d) => d.dayOfWeek);
}
