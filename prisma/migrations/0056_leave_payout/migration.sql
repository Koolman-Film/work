-- Unused leave paid out as money on the December payslip.
--
-- Additive and off: "payoutUnused" is false on every leave type until an admin
-- ticks it, so no computed pay changes on deploy.

ALTER TABLE "LeaveType" ADD COLUMN "payoutUnused" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "Payroll" ADD COLUMN "incomeLeavePayout" DECIMAL(12,2) NOT NULL DEFAULT 0;

-- One row per person, leave type and year, written when the payslip is
-- published. The unique key is what stops the same days being paid twice.
CREATE TABLE "LeavePayout" (
  "id" UUID NOT NULL,
  "payrollId" UUID NOT NULL,
  "employeeId" UUID NOT NULL,
  "leaveTypeId" UUID NOT NULL,
  "periodYear" INTEGER NOT NULL,
  "minutes" INTEGER NOT NULL,
  "amount" DECIMAL(12,2) NOT NULL,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "LeavePayout_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "LeavePayout_minutes_check" CHECK ("minutes" > 0),
  CONSTRAINT "LeavePayout_payrollId_fkey" FOREIGN KEY ("payrollId")
    REFERENCES "Payroll"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "LeavePayout_employeeId_fkey" FOREIGN KEY ("employeeId")
    REFERENCES "Employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "LeavePayout_leaveTypeId_fkey" FOREIGN KEY ("leaveTypeId")
    REFERENCES "LeaveType"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "LeavePayout_employeeId_leaveTypeId_periodYear_key"
  ON "LeavePayout"("employeeId", "leaveTypeId", "periodYear");
CREATE INDEX "LeavePayout_payrollId_idx" ON "LeavePayout"("payrollId");
-- Same backstop as every other table (0002, 0019).
ALTER TABLE "LeavePayout" ENABLE ROW LEVEL SECURITY;

-- The row-adds-up rule (0045, 0054), widened by the new income component.
ALTER TABLE "Payroll" DROP CONSTRAINT "payroll_net_reconciles";
ALTER TABLE "Payroll" ADD CONSTRAINT "payroll_net_reconciles" CHECK (
  "netPay" = "incomeBase" + "incomeAllowance" + "incomeOt" + "incomeLeavePayout" + "incomeOther"
           - "deductSso" - "deductAdvance" - "deductAttendance"
           - "deductLeave" - "deductDebt" - "deductOther"
);
