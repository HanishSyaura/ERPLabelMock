-- AlterTable
ALTER TABLE `bom_artwork_revisions` ADD COLUMN `label_round` BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE `production_job_orders` ADD COLUMN `estimate_note` VARCHAR(500) NULL,
    ADD COLUMN `estimated_at` DATETIME(3) NULL,
    ADD COLUMN `estimated_end` DATETIME(3) NULL,
    ADD COLUMN `estimated_start` DATETIME(3) NULL,
    ADD COLUMN `split_jobs` BOOLEAN NOT NULL DEFAULT true;

-- CreateTable
CREATE TABLE `quotations` (
    `id` CHAR(36) NOT NULL,
    `quotation_no` VARCHAR(30) NOT NULL,
    `revision_no` INTEGER NOT NULL DEFAULT 0,
    `status` ENUM('DRAFT', 'ISSUED', 'SUPERSEDED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `quote_date` DATE NOT NULL,
    `customer_id` CHAR(36) NOT NULL,
    `customer_name` VARCHAR(200) NOT NULL,
    `address` VARCHAR(500) NULL,
    `attn` VARCHAR(120) NULL,
    `tel` VARCHAR(40) NULL,
    `mobile` VARCHAR(40) NULL,
    `email` VARCHAR(120) NULL,
    `prepared_by` VARCHAR(120) NULL,
    `sales_person` VARCHAR(120) NULL,
    `sales_mobile` VARCHAR(40) NULL,
    `sales_email` VARCHAR(120) NULL,
    `remarks` VARCHAR(1000) NULL,
    `issued_at` DATETIME(3) NULL,
    `issued_by` CHAR(36) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    INDEX `quotations_customer_id_status_idx`(`customer_id`, `status`),
    UNIQUE INDEX `quotations_quotation_no_revision_no_key`(`quotation_no`, `revision_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quotation_items` (
    `id` CHAR(36) NOT NULL,
    `quotation_id` CHAR(36) NOT NULL,
    `line_no` INTEGER NOT NULL,
    `bom_id` CHAR(36) NOT NULL,
    `artwork_revision_id` CHAR(36) NOT NULL,
    `form` ENUM('ROLL', 'SHEET') NOT NULL DEFAULT 'ROLL',
    `uom` VARCHAR(10) NOT NULL,
    `remarks` VARCHAR(500) NULL,

    INDEX `quotation_items_bom_id_idx`(`bom_id`),
    UNIQUE INDEX `quotation_items_quotation_id_line_no_key`(`quotation_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `quotation_prices` (
    `id` CHAR(36) NOT NULL,
    `item_id` CHAR(36) NOT NULL,
    `moq` DECIMAL(18, 4) NOT NULL,
    `unit_price` DECIMAL(18, 6) NOT NULL,

    UNIQUE INDEX `quotation_prices_item_id_moq_key`(`item_id`, `moq`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_orders` (
    `id` CHAR(36) NOT NULL,
    `so_no` VARCHAR(30) NOT NULL,
    `status` ENUM('DRAFT', 'CONFIRMED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `order_date` DATE NOT NULL,
    `customer_id` CHAR(36) NOT NULL,
    `customer_po_no` VARCHAR(60) NULL,
    `remarks` VARCHAR(500) NULL,
    `confirmed_at` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `sales_orders_so_no_key`(`so_no`),
    INDEX `sales_orders_customer_id_idx`(`customer_id`),
    INDEX `sales_orders_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `sales_order_lines` (
    `id` CHAR(36) NOT NULL,
    `sales_order_id` CHAR(36) NOT NULL,
    `line_no` INTEGER NOT NULL,
    `bom_id` CHAR(36) NOT NULL,
    `quantity` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `delivery_date` DATE NOT NULL,
    `unit_price` DECIMAL(18, 6) NOT NULL,
    `price_source` VARCHAR(120) NULL,
    `pjo_id` CHAR(36) NULL,

    UNIQUE INDEX `sales_order_lines_pjo_id_key`(`pjo_id`),
    INDEX `sales_order_lines_bom_id_idx`(`bom_id`),
    UNIQUE INDEX `sales_order_lines_sales_order_id_line_no_key`(`sales_order_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `demo_transfers` (
    `id` BIGINT NOT NULL AUTO_INCREMENT,
    `from_module` VARCHAR(20) NOT NULL,
    `to_module` VARCHAR(20) NOT NULL,
    `message` VARCHAR(60) NOT NULL,
    `source_type` VARCHAR(40) NOT NULL,
    `source_id` CHAR(36) NOT NULL,
    `source_ref` VARCHAR(60) NOT NULL,
    `target_type` VARCHAR(40) NULL,
    `target_id` CHAR(36) NULL,
    `target_ref` VARCHAR(60) NULL,
    `detail` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `user_id` CHAR(36) NOT NULL,

    INDEX `demo_transfers_source_type_source_id_idx`(`source_type`, `source_id`),
    INDEX `demo_transfers_target_type_target_id_idx`(`target_type`, `target_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `quotations` ADD CONSTRAINT `quotations_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `quotation_items` ADD CONSTRAINT `quotation_items_quotation_id_fkey` FOREIGN KEY (`quotation_id`) REFERENCES `quotations`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `quotation_items` ADD CONSTRAINT `quotation_items_bom_id_fkey` FOREIGN KEY (`bom_id`) REFERENCES `boms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `quotation_items` ADD CONSTRAINT `quotation_items_artwork_revision_id_fkey` FOREIGN KEY (`artwork_revision_id`) REFERENCES `bom_artwork_revisions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `quotation_prices` ADD CONSTRAINT `quotation_prices_item_id_fkey` FOREIGN KEY (`item_id`) REFERENCES `quotation_items`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_orders` ADD CONSTRAINT `sales_orders_customer_id_fkey` FOREIGN KEY (`customer_id`) REFERENCES `customers`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_sales_order_id_fkey` FOREIGN KEY (`sales_order_id`) REFERENCES `sales_orders`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_bom_id_fkey` FOREIGN KEY (`bom_id`) REFERENCES `boms`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `sales_order_lines` ADD CONSTRAINT `sales_order_lines_pjo_id_fkey` FOREIGN KEY (`pjo_id`) REFERENCES `production_job_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
