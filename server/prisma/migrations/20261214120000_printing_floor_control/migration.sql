-- AlterTable
ALTER TABLE `processes` ADD COLUMN `require_first_article` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `reason_codes` MODIFY `category` ENUM('ADDITIONAL_ISSUE', 'REJECT', 'SCRAP', 'DOWNTIME') NOT NULL;

-- AlterTable
ALTER TABLE `inspection_templates` MODIFY `type` ENUM('IQC', 'OQC', 'IPQC') NOT NULL;

-- CreateTable
CREATE TABLE `machine_downtimes` (
    `id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `session_id` CHAR(36) NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `reason_code_id` CHAR(36) NOT NULL,
    `remarks` VARCHAR(500) NULL,
    `started_at` DATETIME(3) NOT NULL,
    `started_by` CHAR(36) NOT NULL,
    `ended_at` DATETIME(3) NULL,
    `ended_by` CHAR(36) NULL,
    `ended_by_check_out` BOOLEAN NOT NULL DEFAULT false,

    INDEX `machine_downtimes_machine_id_started_at_idx`(`machine_id`, `started_at`),
    INDEX `machine_downtimes_started_at_idx`(`started_at`),
    INDEX `machine_downtimes_work_order_id_idx`(`work_order_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `process_inspections` (
    `id` CHAR(36) NOT NULL,
    `insp_no` VARCHAR(30) NOT NULL,
    `kind` ENUM('FIRST_ARTICLE', 'IN_PROCESS') NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `session_id` CHAR(36) NULL,
    `template_id` CHAR(36) NULL,
    `checks` JSON NOT NULL,
    `result` ENUM('PASS', 'FAIL') NOT NULL,
    `remarks` VARCHAR(500) NULL,
    `inspected_at` DATETIME(3) NOT NULL,
    `inspected_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `process_inspections_insp_no_key`(`insp_no`),
    INDEX `process_inspections_wo_process_id_machine_id_kind_inspected__idx`(`wo_process_id`, `machine_id`, `kind`, `inspected_at`),
    INDEX `process_inspections_inspected_at_idx`(`inspected_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `colour_readings` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `process_inspection_id` CHAR(36) NULL,
    `ink_batch_id` CHAR(36) NULL,
    `standard_revision_id` CHAR(36) NOT NULL,
    `lab_l` DECIMAL(5, 2) NOT NULL,
    `lab_a` DECIMAL(5, 2) NOT NULL,
    `lab_b` DECIMAL(5, 2) NOT NULL,
    `delta_e` DECIMAL(6, 2) NOT NULL,
    `tolerance` DECIMAL(4, 2) NULL,
    `pass` BOOLEAN NULL,
    `read_at` DATETIME(3) NOT NULL,
    `read_by` CHAR(36) NOT NULL,

    INDEX `colour_readings_read_at_idx`(`read_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ncrs` (
    `id` CHAR(36) NOT NULL,
    `ncr_no` VARCHAR(30) NOT NULL,
    `source` ENUM('INCOMING', 'IN_PROCESS', 'FINAL', 'CUSTOMER', 'OTHER') NOT NULL,
    `status` ENUM('OPEN', 'ACTION', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `severity` ENUM('MINOR', 'MAJOR', 'CRITICAL') NOT NULL DEFAULT 'MAJOR',
    `title` VARCHAR(160) NOT NULL,
    `description` VARCHAR(2000) NOT NULL,
    `qty` DECIMAL(18, 4) NULL,
    `uom` VARCHAR(10) NULL,
    `customer_name` VARCHAR(200) NULL,
    `customer_ref` VARCHAR(120) NULL,
    `work_order_id` CHAR(36) NULL,
    `qc_inspection_id` CHAR(36) NULL,
    `process_inspection_id` CHAR(36) NULL,
    `containment` VARCHAR(1000) NULL,
    `root_cause` VARCHAR(2000) NULL,
    `raised_at` DATETIME(3) NOT NULL,
    `raised_by` CHAR(36) NOT NULL,
    `closed_at` DATETIME(3) NULL,
    `closed_by` CHAR(36) NULL,
    `closure_note` VARCHAR(1000) NULL,

    UNIQUE INDEX `ncrs_ncr_no_key`(`ncr_no`),
    INDEX `ncrs_status_raised_at_idx`(`status`, `raised_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ncr_actions` (
    `id` CHAR(36) NOT NULL,
    `ncr_id` CHAR(36) NOT NULL,
    `kind` ENUM('CORRECTIVE', 'PREVENTIVE') NOT NULL,
    `description` VARCHAR(1000) NOT NULL,
    `owner_id` CHAR(36) NOT NULL,
    `due_date` DATE NOT NULL,
    `completed_at` DATETIME(3) NULL,
    `completed_by` CHAR(36) NULL,
    `completion_note` VARCHAR(1000) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    INDEX `ncr_actions_ncr_id_idx`(`ncr_id`),
    INDEX `ncr_actions_completed_at_due_date_idx`(`completed_at`, `due_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `print_tools` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `tool_type` ENUM('PLATE', 'CYLINDER', 'SCREEN', 'ANILOX') NOT NULL,
    `description` VARCHAR(255) NOT NULL,
    `bom_id` CHAR(36) NULL,
    `artwork_revision_id` CHAR(36) NULL,
    `colour_name` VARCHAR(60) NULL,
    `colour_revision_id` CHAR(36) NULL,
    `line_count` INTEGER NULL,
    `cell_volume` DECIMAL(6, 2) NULL,
    `repeat_mm` DECIMAL(8, 3) NULL,
    `thickness_mm` DECIMAL(6, 3) NULL,
    `condition` ENUM('GOOD', 'WORN', 'DAMAGED') NOT NULL DEFAULT 'GOOD',
    `location` VARCHAR(60) NULL,
    `supplier_name` VARCHAR(120) NULL,
    `verified_at` DATETIME(3) NULL,
    `verified_by` CHAR(36) NULL,
    `verification_note` VARCHAR(500) NULL,
    `remarks` VARCHAR(500) NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `print_tools_code_key`(`code`),
    INDEX `print_tools_tool_type_status_idx`(`tool_type`, `status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ink_batches` (
    `id` CHAR(36) NOT NULL,
    `batch_no` VARCHAR(30) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `colour_revision_id` CHAR(36) NULL,
    `uom` VARCHAR(10) NOT NULL,
    `mixed_qty` DECIMAL(18, 4) NOT NULL,
    `balance_qty` DECIMAL(18, 4) NOT NULL,
    `mixed_at` DATETIME(3) NOT NULL,
    `mixed_by` CHAR(36) NOT NULL,
    `expiry_date` DATE NULL,
    `location` VARCHAR(60) NULL,
    `remarks` VARCHAR(500) NULL,

    UNIQUE INDEX `ink_batches_batch_no_key`(`batch_no`),
    INDEX `ink_batches_mixed_at_idx`(`mixed_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ink_batch_components` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `batch_id` CHAR(36) NOT NULL,
    `line_no` INTEGER NOT NULL,
    `material_id` CHAR(36) NOT NULL,
    `material_code` VARCHAR(40) NOT NULL,
    `material_description` VARCHAR(255) NOT NULL,
    `lot_ref` VARCHAR(80) NULL,
    `qty` DECIMAL(18, 4) NOT NULL,

    INDEX `ink_batch_components_lot_ref_idx`(`lot_ref`),
    UNIQUE INDEX `ink_batch_components_batch_id_line_no_key`(`batch_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ink_batch_transactions` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `batch_id` CHAR(36) NOT NULL,
    `type` ENUM('ISSUE', 'RETURN', 'SCRAP') NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `work_order_id` CHAR(36) NULL,
    `remarks` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    INDEX `ink_batch_transactions_batch_id_idx`(`batch_id`),
    INDEX `ink_batch_transactions_work_order_id_idx`(`work_order_id`),
    INDEX `ink_batch_transactions_created_at_idx`(`created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `maintenance_plans` (
    `id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `title` VARCHAR(160) NOT NULL,
    `interval_days` INTEGER NOT NULL,
    `checklist` JSON NOT NULL,
    `next_due_date` DATE NOT NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    INDEX `maintenance_plans_status_next_due_date_idx`(`status`, `next_due_date`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `maintenance_orders` (
    `id` CHAR(36) NOT NULL,
    `order_no` VARCHAR(30) NOT NULL,
    `kind` ENUM('PREVENTIVE', 'CORRECTIVE') NOT NULL,
    `status` ENUM('OPEN', 'IN_PROGRESS', 'DONE', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `machine_id` CHAR(36) NOT NULL,
    `plan_id` CHAR(36) NULL,
    `title` VARCHAR(160) NOT NULL,
    `description` VARCHAR(1000) NULL,
    `due_date` DATE NOT NULL,
    `assignee_id` CHAR(36) NULL,
    `checklist` JSON NOT NULL,
    `stops_machine` BOOLEAN NOT NULL DEFAULT false,
    `started_at` DATETIME(3) NULL,
    `started_by` CHAR(36) NULL,
    `finished_at` DATETIME(3) NULL,
    `finished_by` CHAR(36) NULL,
    `work_done` VARCHAR(1000) NULL,
    `parts_used` VARCHAR(1000) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `maintenance_orders_order_no_key`(`order_no`),
    INDEX `maintenance_orders_status_due_date_idx`(`status`, `due_date`),
    INDEX `maintenance_orders_machine_id_idx`(`machine_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `machine_downtimes` ADD CONSTRAINT `machine_downtimes_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `machine_downtimes` ADD CONSTRAINT `machine_downtimes_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `production_sessions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `machine_downtimes` ADD CONSTRAINT `machine_downtimes_reason_code_id_fkey` FOREIGN KEY (`reason_code_id`) REFERENCES `reason_codes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `process_inspections` ADD CONSTRAINT `process_inspections_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `process_inspections` ADD CONSTRAINT `process_inspections_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `process_inspections` ADD CONSTRAINT `process_inspections_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `process_inspections` ADD CONSTRAINT `process_inspections_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `inspection_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `colour_readings` ADD CONSTRAINT `colour_readings_process_inspection_id_fkey` FOREIGN KEY (`process_inspection_id`) REFERENCES `process_inspections`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `colour_readings` ADD CONSTRAINT `colour_readings_ink_batch_id_fkey` FOREIGN KEY (`ink_batch_id`) REFERENCES `ink_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `colour_readings` ADD CONSTRAINT `colour_readings_standard_revision_id_fkey` FOREIGN KEY (`standard_revision_id`) REFERENCES `colour_standard_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ncrs` ADD CONSTRAINT `ncrs_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ncrs` ADD CONSTRAINT `ncrs_qc_inspection_id_fkey` FOREIGN KEY (`qc_inspection_id`) REFERENCES `qc_inspections`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ncrs` ADD CONSTRAINT `ncrs_process_inspection_id_fkey` FOREIGN KEY (`process_inspection_id`) REFERENCES `process_inspections`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ncr_actions` ADD CONSTRAINT `ncr_actions_ncr_id_fkey` FOREIGN KEY (`ncr_id`) REFERENCES `ncrs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `print_tools` ADD CONSTRAINT `print_tools_bom_id_fkey` FOREIGN KEY (`bom_id`) REFERENCES `boms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `print_tools` ADD CONSTRAINT `print_tools_artwork_revision_id_fkey` FOREIGN KEY (`artwork_revision_id`) REFERENCES `bom_artwork_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `print_tools` ADD CONSTRAINT `print_tools_colour_revision_id_fkey` FOREIGN KEY (`colour_revision_id`) REFERENCES `colour_standard_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batches` ADD CONSTRAINT `ink_batches_colour_revision_id_fkey` FOREIGN KEY (`colour_revision_id`) REFERENCES `colour_standard_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batch_components` ADD CONSTRAINT `ink_batch_components_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `ink_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batch_components` ADD CONSTRAINT `ink_batch_components_material_id_fkey` FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batch_transactions` ADD CONSTRAINT `ink_batch_transactions_batch_id_fkey` FOREIGN KEY (`batch_id`) REFERENCES `ink_batches`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batch_transactions` ADD CONSTRAINT `ink_batch_transactions_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `maintenance_plans` ADD CONSTRAINT `maintenance_plans_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `maintenance_orders` ADD CONSTRAINT `maintenance_orders_plan_id_fkey` FOREIGN KEY (`plan_id`) REFERENCES `maintenance_plans`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Append-only: a failed inspection is answered by a new one; ink movements are never edited.
CREATE TRIGGER process_inspections_no_update BEFORE UPDATE ON process_inspections
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'process_inspections is append-only';

CREATE TRIGGER process_inspections_no_delete BEFORE DELETE ON process_inspections
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'process_inspections is append-only';

CREATE TRIGGER colour_readings_no_update BEFORE UPDATE ON colour_readings
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'colour_readings is append-only';

CREATE TRIGGER colour_readings_no_delete BEFORE DELETE ON colour_readings
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'colour_readings is append-only';

CREATE TRIGGER ink_batch_components_no_update BEFORE UPDATE ON ink_batch_components
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ink_batch_components is append-only';

CREATE TRIGGER ink_batch_components_no_delete BEFORE DELETE ON ink_batch_components
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ink_batch_components is append-only';

CREATE TRIGGER ink_batch_transactions_no_update BEFORE UPDATE ON ink_batch_transactions
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ink_batch_transactions is append-only';

CREATE TRIGGER ink_batch_transactions_no_delete BEFORE DELETE ON ink_batch_transactions
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'ink_batch_transactions is append-only';
