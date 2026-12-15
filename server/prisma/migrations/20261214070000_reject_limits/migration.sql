-- AlterTable
ALTER TABLE `processes` ADD COLUMN `reject_approval_pct` DECIMAL(5, 2) NULL,
    ADD COLUMN `reject_warn_pct` DECIMAL(5, 2) NULL;

-- AlterTable
ALTER TABLE `work_order_processes` ADD COLUMN `approved_reject_pct` DECIMAL(5, 2) NULL;

-- CreateTable
CREATE TABLE `reject_approvals` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `good_qty` DECIMAL(18, 4) NOT NULL,
    `reject_qty` DECIMAL(18, 4) NOT NULL,
    `rate_pct` DECIMAL(5, 2) NOT NULL,
    `limit_pct` DECIMAL(5, 2) NOT NULL,
    `max_pct` DECIMAL(5, 2) NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `approved_by` CHAR(36) NOT NULL,
    `approved_at` DATETIME(3) NOT NULL,

    INDEX `reject_approvals_work_order_id_idx`(`work_order_id`),
    INDEX `reject_approvals_approved_at_idx`(`approved_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `reject_approvals` ADD CONSTRAINT `reject_approvals_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only: a later approval replaces an earlier one.
CREATE TRIGGER reject_approvals_no_update BEFORE UPDATE ON reject_approvals
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'reject_approvals is append-only';

CREATE TRIGGER reject_approvals_no_delete BEFORE DELETE ON reject_approvals
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'reject_approvals is append-only';
