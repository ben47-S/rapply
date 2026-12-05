-- AlterTable
ALTER TABLE "ScheduleEvent" ADD COLUMN     "notifiedFor" TIMESTAMP(3),
ADD COLUMN     "notifyBeforeStart" BOOLEAN NOT NULL DEFAULT false;
