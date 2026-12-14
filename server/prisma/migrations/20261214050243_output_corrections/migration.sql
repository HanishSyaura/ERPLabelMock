-- AlterTable
ALTER TABLE `production_outputs` ADD COLUMN `correction_id` BIGINT NULL;

-- CreateTable
CREATE TABLE `production_corrections` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `output_id` BIGINT NOT NULL,
    `reason` VARCHAR(500) NOT NULL,
    `corrected_by` CHAR(36) NOT NULL,
    `corrected_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `production_corrections_output_id_key`(`output_id`),
    INDEX `production_corrections_corrected_at_idx`(`corrected_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `production_outputs` ADD CONSTRAINT `production_outputs_correction_id_fkey` FOREIGN KEY (`correction_id`) REFERENCES `production_corrections`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `production_corrections` ADD CONSTRAINT `production_corrections_output_id_fkey` FOREIGN KEY (`output_id`) REFERENCES `production_outputs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- Append-only, like the output entries it corrects.
CREATE TRIGGER production_corrections_no_update BEFORE UPDATE ON production_corrections
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'production_corrections is append-only';

CREATE TRIGGER production_corrections_no_delete BEFORE DELETE ON production_corrections
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'production_corrections is append-only';
