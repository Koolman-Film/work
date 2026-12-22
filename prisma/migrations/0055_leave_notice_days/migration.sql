-- How many days ahead employees must request this leave type. NULL = no rule,
-- so nothing changes until an admin fills it in.
ALTER TABLE "LeaveType" ADD COLUMN "minNoticeDays" INTEGER;
ALTER TABLE "LeaveType" ADD CONSTRAINT "leave_type_notice_days_range"
  CHECK ("minNoticeDays" IS NULL OR "minNoticeDays" BETWEEN 1 AND 60);
