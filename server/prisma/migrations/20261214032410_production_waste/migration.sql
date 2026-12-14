-- AlterTable
ALTER TABLE `defect_codes` ADD COLUMN `applies_production` BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE `production_waste` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `output_id` BIGINT NOT NULL,
    `session_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `waste_type` ENUM('SETUP', 'RUNNING', 'SPLICE', 'ROLL_END', 'MATRIX', 'TRIM') NOT NULL,
    `defect_code_id` CHAR(36) NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `unit` VARCHAR(10) NOT NULL,
    `reject_qty` DECIMAL(18, 4) NOT NULL,
    `formula` VARCHAR(500) NULL,
    `remark` VARCHAR(255) NULL,
    `recorded_at` DATETIME(3) NOT NULL,

    INDEX `production_waste_output_id_idx`(`output_id`),
    INDEX `production_waste_session_id_idx`(`session_id`),
    INDEX `production_waste_wo_process_id_idx`(`wo_process_id`),
    INDEX `production_waste_machine_id_recorded_at_idx`(`machine_id`, `recorded_at`),
    INDEX `production_waste_waste_type_recorded_at_idx`(`waste_type`, `recorded_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `production_waste` ADD CONSTRAINT `production_waste_output_id_fkey` FOREIGN KEY (`output_id`) REFERENCES `production_outputs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `production_waste` ADD CONSTRAINT `production_waste_defect_code_id_fkey` FOREIGN KEY (`defect_code_id`) REFERENCES `defect_codes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Existing defects: the ones used on finished labels are the ones seen in production.
UPDATE `defect_codes` SET `applies_production` = `applies_oqc`;

-- Append-only, like production_outputs (corrections are reversing rows).
CREATE TRIGGER production_waste_no_update BEFORE UPDATE ON production_waste
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'production_waste is append-only';

CREATE TRIGGER production_waste_no_delete BEFORE DELETE ON production_waste
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'production_waste is append-only';
