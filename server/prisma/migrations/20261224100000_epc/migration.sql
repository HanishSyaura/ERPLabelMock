-- AlterTable
ALTER TABLE `label_templates` MODIFY `type` ENUM('SHIPPING', 'MACHINE', 'JOB_ORDER', 'ROLL', 'EPC') NOT NULL DEFAULT 'SHIPPING';

-- AlterTable
ALTER TABLE `material_transactions` ADD COLUMN `epc_id` CHAR(36) NULL;

-- CreateTable
CREATE TABLE `epc_tags` (
    `id` CHAR(36) NOT NULL,
    `epc_no` VARCHAR(60) NOT NULL,
    `material_id` CHAR(36) NOT NULL,
    `serial_no` INTEGER NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `remaining_qty` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `lot_ref` VARCHAR(60) NULL,
    `supplier_name` VARCHAR(120) NULL,
    `wms_receipt_ref` VARCHAR(60) NULL,
    `remarks` VARCHAR(500) NULL,
    `status` ENUM('AVAILABLE', 'ISSUED', 'VOID') NOT NULL DEFAULT 'AVAILABLE',
    `void_reason` VARCHAR(500) NULL,
    `voided_at` DATETIME(3) NULL,
    `voided_by` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,

    UNIQUE INDEX `epc_tags_epc_no_key`(`epc_no`),
    INDEX `epc_tags_status_created_at_idx`(`status`, `created_at`),
    INDEX `epc_tags_lot_ref_idx`(`lot_ref`),
    INDEX `epc_tags_wms_receipt_ref_idx`(`wms_receipt_ref`),
    UNIQUE INDEX `epc_tags_material_id_serial_no_key`(`material_id`, `serial_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `material_transactions_epc_id_idx` ON `material_transactions`(`epc_id`);

-- AddForeignKey
ALTER TABLE `material_transactions` ADD CONSTRAINT `material_transactions_epc_id_fkey` FOREIGN KEY (`epc_id`) REFERENCES `epc_tags`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `epc_tags` ADD CONSTRAINT `epc_tags_material_id_fkey` FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- An EPC is never deleted: its number is on a label.
CREATE TRIGGER epc_tags_no_delete BEFORE DELETE ON epc_tags
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'epc_tags are voided, never deleted';

-- EPC labels start with a default template.
INSERT INTO `label_templates` (`id`, `code`, `name`, `width_mm`, `height_mm`, `type`, `fields`, `barcode`, `barcode_field`, `is_default`, `status`, `created_at`, `updated_at`)
SELECT UUID(), 'EPC-STD', 'EPC label 100 × 50', 100, 50, 'EPC', JSON_ARRAY('materialCode', 'description', 'qty', 'lotNo', 'wmsReceiptRef', 'receivedAt'), 'QR', 'epcNo', true, 'ACTIVE', NOW(3), NOW(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `label_templates` WHERE `code` = 'EPC-STD');
