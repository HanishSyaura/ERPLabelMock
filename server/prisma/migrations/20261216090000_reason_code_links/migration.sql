-- AlterTable
ALTER TABLE `work_orders` ADD COLUMN `hold_reason_code_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `machine_changes` ADD COLUMN `reason_code_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `reason_codes` MODIFY `category` ENUM('ADDITIONAL_ISSUE', 'REJECT', 'SCRAP', 'DOWNTIME', 'BREAKDOWN', 'MACHINE_CHANGE', 'HOLD') NOT NULL,
    MODIFY `created_by` CHAR(36) NULL,
    MODIFY `updated_by` CHAR(36) NULL;

-- AddForeignKey
ALTER TABLE `work_orders` ADD CONSTRAINT `work_orders_hold_reason_code_id_fkey` FOREIGN KEY (`hold_reason_code_id`) REFERENCES `reason_codes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `machine_changes` ADD CONSTRAINT `machine_changes_reason_code_id_fkey` FOREIGN KEY (`reason_code_id`) REFERENCES `reason_codes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

