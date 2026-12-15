-- AlterTable
ALTER TABLE `ink_batches` ADD COLUMN `formula_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `inspection_templates` MODIFY `type` ENUM('IQC', 'OQC', 'IPQC', 'SETUP') NOT NULL;

-- AlterTable
ALTER TABLE `label_templates` MODIFY `type` ENUM('SHIPPING', 'MACHINE', 'JOB_ORDER', 'ROLL') NOT NULL DEFAULT 'SHIPPING';

-- AlterTable
ALTER TABLE `maintenance_plans` ADD COLUMN `hours_from` DATETIME(3) NULL,
    ADD COLUMN `interval_hours` INTEGER NULL;

-- AlterTable
ALTER TABLE `print_tools` ADD COLUMN `max_impressions` INTEGER NULL,
    ADD COLUMN `used_impressions` INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE `processes` ADD COLUMN `setup_template_id` CHAR(36) NULL;

-- AlterTable
ALTER TABLE `products` ADD COLUMN `require_approval` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `customer_approvals` (
    `id` CHAR(36) NOT NULL,
    `approval_no` VARCHAR(30) NOT NULL,
    `kind` ENUM('DIGITAL_PROOF', 'PHYSICAL_PROOF', 'COLOUR') NOT NULL,
    `status` ENUM('WAITING', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'WAITING',
    `product_id` CHAR(36) NOT NULL,
    `artwork_revision_id` CHAR(36) NULL,
    `colour_revision_id` CHAR(36) NULL,
    `customer_name` VARCHAR(200) NOT NULL,
    `sent_at` DATETIME(3) NOT NULL,
    `sent_by` CHAR(36) NOT NULL,
    `sent_note` VARCHAR(500) NULL,
    `decided_by` VARCHAR(120) NULL,
    `decided_on` DATE NULL,
    `reference` VARCHAR(120) NULL,
    `decision_note` VARCHAR(1000) NULL,
    `recorded_at` DATETIME(3) NULL,
    `recorded_by` CHAR(36) NULL,

    UNIQUE INDEX `customer_approvals_approval_no_key`(`approval_no`),
    INDEX `customer_approvals_product_id_status_idx`(`product_id`, `status`),
    INDEX `customer_approvals_status_sent_at_idx`(`status`, `sent_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `setup_records` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `session_id` CHAR(36) NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `template_id` CHAR(36) NOT NULL,
    `checks` JSON NOT NULL,
    `ok` BOOLEAN NOT NULL,
    `remarks` VARCHAR(500) NULL,
    `recorded_at` DATETIME(3) NOT NULL,
    `recorded_by` CHAR(36) NOT NULL,

    INDEX `setup_records_machine_id_recorded_at_idx`(`machine_id`, `recorded_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shift_handovers` (
    `id` CHAR(36) NOT NULL,
    `day` DATE NOT NULL,
    `shift_id` CHAR(36) NOT NULL,
    `area` VARCHAR(80) NULL,
    `notes` VARCHAR(2000) NOT NULL,
    `floor` JSON NOT NULL,
    `given_at` DATETIME(3) NOT NULL,
    `given_by` CHAR(36) NOT NULL,
    `received_at` DATETIME(3) NULL,
    `received_by` CHAR(36) NULL,
    `received_note` VARCHAR(500) NULL,

    INDEX `shift_handovers_day_idx`(`day`),
    INDEX `shift_handovers_received_at_idx`(`received_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `production_rolls` (
    `id` CHAR(36) NOT NULL,
    `roll_no` VARCHAR(30) NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `location` VARCHAR(60) NULL,
    `status` ENUM('OPEN', 'HOLD', 'SPLIT', 'MERGED', 'USED') NOT NULL DEFAULT 'OPEN',
    `remarks` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `production_rolls_roll_no_key`(`roll_no`),
    INDEX `production_rolls_status_location_idx`(`status`, `location`),
    INDEX `production_rolls_work_order_id_idx`(`work_order_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `roll_links` (
    `parent_id` CHAR(36) NOT NULL,
    `child_id` CHAR(36) NOT NULL,

    PRIMARY KEY (`parent_id`, `child_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `roll_events` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `roll_id` CHAR(36) NOT NULL,
    `type` ENUM('CREATED', 'MOVED', 'HELD', 'RELEASED', 'SPLIT', 'MERGED', 'USED') NOT NULL,
    `location` VARCHAR(60) NULL,
    `note` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    INDEX `roll_events_roll_id_idx`(`roll_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `print_tool_usages` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `tool_id` CHAR(36) NOT NULL,
    `work_order_id` CHAR(36) NULL,
    `impressions` INTEGER NOT NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,

    INDEX `print_tool_usages_tool_id_idx`(`tool_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ink_formulas` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `colour_standard_id` CHAR(36) NULL,
    `remarks` VARCHAR(500) NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `ink_formulas_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `ink_formula_lines` (
    `formula_id` CHAR(36) NOT NULL,
    `line_no` INTEGER NOT NULL,
    `material_id` CHAR(36) NOT NULL,
    `share_pct` DECIMAL(7, 4) NOT NULL,

    PRIMARY KEY (`formula_id`, `line_no`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `processes` ADD CONSTRAINT `processes_setup_template_id_fkey` FOREIGN KEY (`setup_template_id`) REFERENCES `inspection_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_batches` ADD CONSTRAINT `ink_batches_formula_id_fkey` FOREIGN KEY (`formula_id`) REFERENCES `ink_formulas`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_approvals` ADD CONSTRAINT `customer_approvals_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_approvals` ADD CONSTRAINT `customer_approvals_artwork_revision_id_fkey` FOREIGN KEY (`artwork_revision_id`) REFERENCES `bom_artwork_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `customer_approvals` ADD CONSTRAINT `customer_approvals_colour_revision_id_fkey` FOREIGN KEY (`colour_revision_id`) REFERENCES `colour_standard_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `setup_records` ADD CONSTRAINT `setup_records_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `production_sessions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `setup_records` ADD CONSTRAINT `setup_records_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `setup_records` ADD CONSTRAINT `setup_records_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `setup_records` ADD CONSTRAINT `setup_records_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `setup_records` ADD CONSTRAINT `setup_records_template_id_fkey` FOREIGN KEY (`template_id`) REFERENCES `inspection_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `shift_handovers` ADD CONSTRAINT `shift_handovers_shift_id_fkey` FOREIGN KEY (`shift_id`) REFERENCES `shifts`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `production_rolls` ADD CONSTRAINT `production_rolls_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `production_rolls` ADD CONSTRAINT `production_rolls_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `roll_links` ADD CONSTRAINT `roll_links_parent_id_fkey` FOREIGN KEY (`parent_id`) REFERENCES `production_rolls`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `roll_links` ADD CONSTRAINT `roll_links_child_id_fkey` FOREIGN KEY (`child_id`) REFERENCES `production_rolls`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `roll_events` ADD CONSTRAINT `roll_events_roll_id_fkey` FOREIGN KEY (`roll_id`) REFERENCES `production_rolls`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `print_tool_usages` ADD CONSTRAINT `print_tool_usages_tool_id_fkey` FOREIGN KEY (`tool_id`) REFERENCES `print_tools`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `print_tool_usages` ADD CONSTRAINT `print_tool_usages_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_formulas` ADD CONSTRAINT `ink_formulas_colour_standard_id_fkey` FOREIGN KEY (`colour_standard_id`) REFERENCES `colour_standards`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_formula_lines` ADD CONSTRAINT `ink_formula_lines_formula_id_fkey` FOREIGN KEY (`formula_id`) REFERENCES `ink_formulas`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `ink_formula_lines` ADD CONSTRAINT `ink_formula_lines_material_id_fkey` FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only
CREATE TRIGGER setup_records_no_update BEFORE UPDATE ON setup_records
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'setup_records is append-only';

CREATE TRIGGER setup_records_no_delete BEFORE DELETE ON setup_records
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'setup_records is append-only';

CREATE TRIGGER roll_links_no_update BEFORE UPDATE ON roll_links
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'roll_links is append-only';

CREATE TRIGGER roll_links_no_delete BEFORE DELETE ON roll_links
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'roll_links is append-only';

CREATE TRIGGER roll_events_no_update BEFORE UPDATE ON roll_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'roll_events is append-only';

CREATE TRIGGER roll_events_no_delete BEFORE DELETE ON roll_events
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'roll_events is append-only';

CREATE TRIGGER print_tool_usages_no_update BEFORE UPDATE ON print_tool_usages
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'print_tool_usages is append-only';

CREATE TRIGGER print_tool_usages_no_delete BEFORE DELETE ON print_tool_usages
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'print_tool_usages is append-only';

-- Roll labels start with a default template.
INSERT INTO `label_templates` (`id`, `code`, `name`, `width_mm`, `height_mm`, `type`, `fields`, `barcode`, `barcode_field`, `is_default`, `status`, `created_at`, `updated_at`)
SELECT UUID(), 'ROLL-STD', 'Roll label 100 × 50', 100, 50, 'ROLL', JSON_ARRAY('rollNo', 'woNo', 'process', 'qty', 'labelDescription'), 'QR', 'rollNo', true, 'ACTIVE', NOW(3), NOW(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `label_templates` WHERE `code` = 'ROLL-STD');
