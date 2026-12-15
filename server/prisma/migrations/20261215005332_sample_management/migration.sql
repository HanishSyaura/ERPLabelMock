-- AlterTable
ALTER TABLE `master_card_revisions` MODIFY `status` ENUM('DRAFT', 'SAMPLE', 'RELEASED', 'SUPERSEDED') NOT NULL DEFAULT 'DRAFT';

-- AlterTable
ALTER TABLE `production_job_orders` ADD COLUMN `kind` ENUM('PRODUCTION', 'SAMPLE') NOT NULL DEFAULT 'PRODUCTION';

-- AlterTable
ALTER TABLE `products` ADD COLUMN `require_sample` BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE `sample_requests` (
    `id` CHAR(36) NOT NULL,
    `request_no` VARCHAR(30) NOT NULL,
    `source` ENUM('CUSTOMER', 'INTERNAL') NOT NULL,
    `reason` ENUM('NEW_PRODUCT', 'ARTWORK_REVISION', 'COLOUR_MATCHING', 'MATERIAL_CHANGE', 'RFID', 'OTHER') NOT NULL,
    `sample_type` ENUM('ARTWORK', 'COLOUR_PROOF', 'MATERIAL', 'PRINTING', 'FINISHING', 'DIE_CUT', 'ADHESIVE', 'PRE_PRODUCTION', 'RFID_FUNCTION', 'RFID_ENCODING') NOT NULL,
    `product_id` CHAR(36) NULL,
    `description` VARCHAR(300) NOT NULL,
    `customer_name` VARCHAR(200) NULL,
    `customer_ref` VARCHAR(120) NULL,
    `quantity` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `required_date` DATE NULL,
    `priority` ENUM('LOW', 'NORMAL', 'HIGH', 'URGENT') NOT NULL DEFAULT 'NORMAL',
    `requirements` VARCHAR(2000) NULL,
    `status` ENUM('REQUESTED', 'ACCEPTED', 'DECLINED', 'APPROVED', 'CANCELLED') NOT NULL DEFAULT 'REQUESTED',
    `decided_at` DATETIME(3) NULL,
    `decided_by` CHAR(36) NULL,
    `decision_note` VARCHAR(1000) NULL,
    `closed_at` DATETIME(3) NULL,
    `closed_by` CHAR(36) NULL,
    `close_reason` VARCHAR(1000) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `sample_requests_request_no_key`(`request_no`),
    INDEX `sample_requests_status_required_date_idx`(`status`, `required_date`),
    INDEX `sample_requests_product_id_idx`(`product_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sample_rounds` (
    `id` CHAR(36) NOT NULL,
    `request_id` CHAR(36) NOT NULL,
    `round_no` INTEGER NOT NULL,
    `card_revision_id` CHAR(36) NOT NULL,
    `pjo_id` CHAR(36) NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `quantity` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `status` ENUM('IN_PRODUCTION', 'INTERNAL_PASSED', 'INTERNAL_FAILED', 'SENT', 'APPROVED', 'REJECTED', 'CANCELLED') NOT NULL DEFAULT 'IN_PRODUCTION',
    `note` VARCHAR(1000) NULL,
    `started_at` DATETIME(3) NOT NULL,
    `started_by` CHAR(36) NOT NULL,
    `internal_at` DATETIME(3) NULL,
    `internal_by` CHAR(36) NULL,
    `internal_note` VARCHAR(1000) NULL,
    `sent_at` DATETIME(3) NULL,
    `sent_by` CHAR(36) NULL,
    `sent_qty` DECIMAL(18, 4) NULL,
    `sent_via` VARCHAR(120) NULL,
    `tracking_no` VARCHAR(120) NULL,
    `sent_note` VARCHAR(500) NULL,
    `received_on` DATE NULL,
    `received_by` VARCHAR(120) NULL,
    `decided_by` VARCHAR(120) NULL,
    `decided_on` DATE NULL,
    `reference` VARCHAR(120) NULL,
    `feedback` VARCHAR(2000) NULL,
    `evaluation` JSON NULL,
    `recorded_at` DATETIME(3) NULL,
    `recorded_by` CHAR(36) NULL,
    `golden` BOOLEAN NOT NULL DEFAULT false,
    `cancelled_at` DATETIME(3) NULL,
    `cancel_reason` VARCHAR(500) NULL,

    UNIQUE INDEX `sample_rounds_pjo_id_key`(`pjo_id`),
    UNIQUE INDEX `sample_rounds_work_order_id_key`(`work_order_id`),
    INDEX `sample_rounds_card_revision_id_status_idx`(`card_revision_id`, `status`),
    INDEX `sample_rounds_status_idx`(`status`),
    UNIQUE INDEX `sample_rounds_request_id_round_no_key`(`request_id`, `round_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `sample_requests` ADD CONSTRAINT `sample_requests_product_id_fkey` FOREIGN KEY (`product_id`) REFERENCES `products`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_rounds` ADD CONSTRAINT `sample_rounds_request_id_fkey` FOREIGN KEY (`request_id`) REFERENCES `sample_requests`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_rounds` ADD CONSTRAINT `sample_rounds_card_revision_id_fkey` FOREIGN KEY (`card_revision_id`) REFERENCES `master_card_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_rounds` ADD CONSTRAINT `sample_rounds_pjo_id_fkey` FOREIGN KEY (`pjo_id`) REFERENCES `production_job_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sample_rounds` ADD CONSTRAINT `sample_rounds_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- A revision frozen for a sample (SAMPLE) never changes and never goes back to DRAFT;
-- it may still be released or superseded.
DROP TRIGGER IF EXISTS master_card_revisions_frozen;
CREATE TRIGGER master_card_revisions_frozen BEFORE UPDATE ON master_card_revisions
FOR EACH ROW
BEGIN
  IF OLD.status <> 'DRAFT' AND (
       NOT (OLD.artwork_revision_id <=> NEW.artwork_revision_id)
    OR NOT (OLD.component_revision_id <=> NEW.component_revision_id)
    OR NOT (OLD.routine_id <=> NEW.routine_id)
    OR NOT (OLD.spec <=> NEW.spec)
    OR NOT (OLD.revision_no <=> NEW.revision_no)
    OR NOT (OLD.product_id <=> NEW.product_id)
    OR NOT (OLD.change_note <=> NEW.change_note)
    OR (OLD.status = 'SUPERSEDED' AND NOT (NEW.status <=> 'SUPERSEDED'))
    OR (OLD.status IN ('RELEASED', 'SAMPLE') AND NEW.status = 'DRAFT')
    OR (OLD.status = 'RELEASED' AND NEW.status = 'SAMPLE')
  ) THEN
    SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'released Master Card revisions are immutable';
  END IF;
END;

-- Sample requests and rounds are records: closed or cancelled, never deleted.
CREATE TRIGGER sample_requests_no_delete BEFORE DELETE ON sample_requests
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample requests are never deleted';

CREATE TRIGGER sample_rounds_no_delete BEFORE DELETE ON sample_rounds
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'sample rounds are never deleted';
