-- A supervisor allows a Job Order to start before its planned day.
ALTER TABLE `work_orders` ADD COLUMN `early_start_at` DATETIME(3) NULL,
    ADD COLUMN `early_start_by` CHAR(36) NULL,
    ADD COLUMN `early_start_note` VARCHAR(500) NULL;
