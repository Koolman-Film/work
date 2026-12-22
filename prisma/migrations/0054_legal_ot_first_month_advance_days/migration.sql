-- Board "ปรับระบบ 5/12/2026": OT per law on the payslip, first-month proration,
-- and advance requests only between two days of the month.
--
-- Additive, and it changes no computed money by itself: `incomeOt` is 0 on every
-- existing row, and the three new switches are NULL (= off) until an admin
-- fills them in at /admin/settings/payroll, which writes an audit entry.

-- OT priced by the legal rates below instead of a hand-typed one.
-- Not used in this migration: Postgres refuses a new enum value in the same
-- transaction that adds it.
ALTER TYPE "OtRateType" ADD VALUE 'Legal';

ALTER TABLE "OvertimeEntry"
  ADD COLUMN "isHoliday" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "holidayWorkMinutes" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "OvertimeEntry_holidayWorkMinutes_check"
    CHECK ("holidayWorkMinutes" >= 0 AND "holidayWorkMinutes" <= "minutes");

ALTER TABLE "PayrollConfig"
  ADD COLUMN "otHolidayWorkMultiplier" DECIMAL(3,2) NOT NULL DEFAULT 1,
  ADD COLUMN "otHolidayOtMultiplier" DECIMAL(3,2) NOT NULL DEFAULT 3,
  ADD COLUMN "firstMonthProrationFrom" DATE,
  ADD COLUMN "advanceFromDay" INTEGER,
  ADD COLUMN "advanceToDay" INTEGER,
  ADD CONSTRAINT "PayrollConfig_advanceDays_check" CHECK (
    ("advanceFromDay" IS NULL AND "advanceToDay" IS NULL)
    OR ("advanceFromDay" IS NOT NULL AND "advanceToDay" IS NOT NULL
        AND "advanceFromDay" BETWEEN 1 AND 31
        AND "advanceToDay" BETWEEN "advanceFromDay" AND 31)
  );

ALTER TABLE "Payroll" ADD COLUMN "incomeOt" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- The row-adds-up rule from 0045, widened by the new income component. Without
-- this the first payslip carrying OT could not be written.
ALTER TABLE "Payroll" DROP CONSTRAINT "payroll_net_reconciles";
ALTER TABLE "Payroll" ADD CONSTRAINT "payroll_net_reconciles" CHECK (
  "netPay" = "incomeBase" + "incomeAllowance" + "incomeOt" + "incomeOther"
           - "deductSso" - "deductAdvance" - "deductAttendance"
           - "deductLeave" - "deductDebt" - "deductOther"
);
