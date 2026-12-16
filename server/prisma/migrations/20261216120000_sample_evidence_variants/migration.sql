-- AlterTable
ALTER TABLE `sample_rounds` ADD COLUMN `approver_type` ENUM('CUSTOMER', 'SALES_ON_BEHALF') NULL,
    ADD COLUMN `authority_ref` VARCHAR(200) NULL,
    ADD COLUMN `chosen_variant` VARCHAR(10) NULL,
    ADD COLUMN `sales_user_id` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `sample_files` (
    `id` CHAR(36) NOT NULL,
    `request_id` CHAR(36) NOT NULL,
    `round_id` CHAR(36) NULL,
    `file_id` CHAR(36) NOT NULL,
    `kind` ENUM('CUSTOMER_ARTWORK', 'CUSTOMER_SAMPLE', 'EVIDENCE', 'OTHER') NOT NULL,
    `note` VARCHAR(300) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,

    INDEX `sample_files_request_id_idx`(`request_id`),
    INDEX `sample_files_round_id_idx`(`round_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sample_variants` (
    `id` CHAR(36) NOT NULL,
    `round_id` CHAR(36) NOT NULL,
    `code` VARCHAR(10) NOT NULL,
    `description` VARCHAR(300) NULL,
    `readings` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `sample_variants_round_id_code_key`(`round_id`, `code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sample_files` ADD CONSTRAINT `sample_files_request_id_fkey` FOREIGN KEY (`request_id`) REFERENCES `sample_requests`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_files` ADD CONSTRAINT `sample_files_round_id_fkey` FOREIGN KEY (`round_id`) REFERENCES `sample_rounds`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_files` ADD CONSTRAINT `sample_files_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `stored_files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_variants` ADD CONSTRAINT `sample_variants_round_id_fkey` FOREIGN KEY (`round_id`) REFERENCES `sample_rounds`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Append-only: files kept with a sample and colour variants are never changed or deleted.
CREATE TRIGGER sample_files_no_update BEFORE UPDATE ON sample_files
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample files are append-only';

CREATE TRIGGER sample_files_no_delete BEFORE DELETE ON sample_files
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample files are append-only';

CREATE TRIGGER sample_variants_no_update BEFORE UPDATE ON sample_variants
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample variants are append-only';

CREATE TRIGGER sample_variants_no_delete BEFORE DELETE ON sample_variants
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample variants are append-only';
