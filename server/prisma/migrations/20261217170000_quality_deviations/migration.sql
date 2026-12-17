-- Deviations / customer concessions approved by QC.
CREATE TABLE `quality_deviations` (
  `id` CHAR(36) NOT NULL,
  `dev_no` VARCHAR(30) NOT NULL,
  `status` ENUM('REQUESTED', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'REQUESTED',
  `work_order_id` CHAR(36) NULL,
  `inspection_id` CHAR(36) NULL,
  `ncr_id` CHAR(36) NULL,
  `description` VARCHAR(1000) NOT NULL,
  `customer_ref` VARCHAR(80) NULL,
  `qty_limit` DECIMAL(18, 4) NULL,
  `uom` VARCHAR(10) NULL,
  `valid_until` DATE NULL,
  `requested_at` DATETIME(3) NOT NULL,
  `requested_by` CHAR(36) NOT NULL,
  `decided_at` DATETIME(3) NULL,
  `decided_by` CHAR(36) NULL,
  `decision_note` VARCHAR(500) NULL,
  UNIQUE INDEX `quality_deviations_dev_no_key`(`dev_no`),
  INDEX `quality_deviations_status_idx`(`status`),
  INDEX `quality_deviations_work_order_id_idx`(`work_order_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `qc_inspections` ADD COLUMN `deviation_id` CHAR(36) NULL;
