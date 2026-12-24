-- AlterTable
ALTER TABLE `shipping_labels` ADD COLUMN `delivery_order_id` CHAR(36) NULL,
    ADD COLUMN `destination` ENUM('STOCK', 'DELIVERY') NULL;

-- CreateTable
CREATE TABLE `delivery_orders` (
    `id` CHAR(36) NOT NULL,
    `do_no` VARCHAR(30) NOT NULL,
    `status` ENUM('DRAFT', 'ISSUED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
    `sales_order_id` CHAR(36) NULL,
    `pjo_id` CHAR(36) NULL,
    `customer_name` VARCHAR(200) NULL,
    `customer_po_no` VARCHAR(60) NULL,
    `delivery_date` DATE NULL,
    `address` VARCHAR(500) NULL,
    `attn` VARCHAR(120) NULL,
    `tel` VARCHAR(40) NULL,
    `remarks` VARCHAR(500) NULL,
    `issued_at` DATETIME(3) NULL,
    `issued_by` CHAR(36) NULL,
    `cancel_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `delivery_orders_do_no_key`(`do_no`),
    INDEX `delivery_orders_sales_order_id_idx`(`sales_order_id`),
    INDEX `delivery_orders_pjo_id_idx`(`pjo_id`),
    INDEX `delivery_orders_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `shipping_labels_delivery_order_id_idx` ON `shipping_labels`(`delivery_order_id`);

-- CreateIndex
CREATE INDEX `shipping_labels_destination_status_idx` ON `shipping_labels`(`destination`, `status`);

-- AddForeignKey
ALTER TABLE `shipping_labels` ADD CONSTRAINT `shipping_labels_delivery_order_id_fkey` FOREIGN KEY (`delivery_order_id`) REFERENCES `delivery_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_orders` ADD CONSTRAINT `delivery_orders_sales_order_id_fkey` FOREIGN KEY (`sales_order_id`) REFERENCES `sales_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `delivery_orders` ADD CONSTRAINT `delivery_orders_pjo_id_fkey` FOREIGN KEY (`pjo_id`) REFERENCES `production_job_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

