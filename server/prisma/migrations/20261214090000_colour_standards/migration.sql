-- CreateTable
CREATE TABLE `colour_standards` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(40) NOT NULL,
    `name` VARCHAR(120) NOT NULL,
    `reference` VARCHAR(120) NULL,
    `customer_name` VARCHAR(120) NULL,
    `remarks` VARCHAR(500) NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `current_rev_no` INTEGER NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `colour_standards_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `colour_standard_revisions` (
    `id` CHAR(36) NOT NULL,
    `standard_id` CHAR(36) NOT NULL,
    `revision_no` INTEGER NOT NULL,
    `lab_l` DECIMAL(5, 2) NOT NULL,
    `lab_a` DECIMAL(5, 2) NOT NULL,
    `lab_b` DECIMAL(5, 2) NOT NULL,
    `tolerance` DECIMAL(4, 2) NULL,
    `illuminant` VARCHAR(10) NOT NULL,
    `observer` VARCHAR(2) NOT NULL,
    `geometry` VARCHAR(20) NULL,
    `measure_mode` VARCHAR(2) NULL,
    `backing` VARCHAR(10) NULL,
    `instrument` VARCHAR(120) NULL,
    `target_source` VARCHAR(160) NULL,
    `substrate_id` CHAR(36) NULL,
    `substrate_code` VARCHAR(40) NULL,
    `substrate_description` VARCHAR(255) NULL,
    `change_note` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `colour_standard_revisions_standard_id_revision_no_key`(`standard_id`, `revision_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `colour_standard_revisions` ADD CONSTRAINT `colour_standard_revisions_standard_id_fkey` FOREIGN KEY (`standard_id`) REFERENCES `colour_standards`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `colour_standard_revisions` ADD CONSTRAINT `colour_standard_revisions_substrate_id_fkey` FOREIGN KEY (`substrate_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Append-only: a new target is a new revision.
CREATE TRIGGER colour_standard_revisions_no_update BEFORE UPDATE ON colour_standard_revisions
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'colour_standard_revisions is append-only';

CREATE TRIGGER colour_standard_revisions_no_delete BEFORE DELETE ON colour_standard_revisions
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'colour_standard_revisions is append-only';
