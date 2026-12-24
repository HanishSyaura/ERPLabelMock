-- AlterTable
ALTER TABLE `material_requisitions` ADD COLUMN `wms_status` ENUM('REQUESTED', 'SHORT', 'WAITING', 'READY', 'RELEASED') NULL;

-- CreateTable
CREATE TABLE `demo_stock_lots` (
    `id` CHAR(36) NOT NULL,
    `material_id` CHAR(36) NOT NULL,
    `lot_ref` VARCHAR(60) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `status` ENUM('QC_HOLD', 'AVAILABLE', 'REJECTED') NOT NULL,
    `received_qty` DECIMAL(18, 4) NOT NULL,
    `on_hand_qty` DECIMAL(18, 4) NOT NULL,
    `booked_qty` DECIMAL(18, 4) NOT NULL DEFAULT 0,
    `pr_line_id` CHAR(36) NULL,
    `received_at` DATETIME(3) NOT NULL,
    `received_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `demo_stock_lots_material_id_lot_ref_key`(`material_id`, `lot_ref`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `demo_bookings` (
    `id` CHAR(36) NOT NULL,
    `lot_id` CHAR(36) NOT NULL,
    `mrs_line_id` CHAR(36) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `demo_bookings_mrs_line_id_idx`(`mrs_line_id`),
    UNIQUE INDEX `demo_bookings_lot_id_mrs_line_id_key`(`lot_id`, `mrs_line_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_requests` (
    `id` CHAR(36) NOT NULL,
    `pr_no` VARCHAR(30) NOT NULL,
    `mrs_id` CHAR(36) NOT NULL,
    `status` ENUM('OPEN', 'PARTIALLY_RECEIVED', 'RECEIVED', 'CANCELLED') NOT NULL DEFAULT 'OPEN',
    `cancel_reason` VARCHAR(500) NULL,
    `created_at` DATETIME(3) NOT NULL,
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NOT NULL,
    `updated_by` CHAR(36) NOT NULL,

    UNIQUE INDEX `purchase_requests_pr_no_key`(`pr_no`),
    INDEX `purchase_requests_mrs_id_idx`(`mrs_id`),
    INDEX `purchase_requests_status_idx`(`status`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `purchase_request_lines` (
    `id` CHAR(36) NOT NULL,
    `pr_id` CHAR(36) NOT NULL,
    `line_no` INTEGER NOT NULL,
    `mrs_line_id` CHAR(36) NOT NULL,
    `material_id` CHAR(36) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `received_qty` DECIMAL(18, 4) NOT NULL DEFAULT 0,

    INDEX `purchase_request_lines_mrs_line_id_idx`(`mrs_line_id`),
    UNIQUE INDEX `purchase_request_lines_pr_id_line_no_key`(`pr_id`, `line_no`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateIndex
CREATE INDEX `material_requisitions_wms_status_idx` ON `material_requisitions`(`wms_status`);

-- AddForeignKey
ALTER TABLE `demo_stock_lots` ADD CONSTRAINT `demo_stock_lots_material_id_fkey` FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `demo_stock_lots` ADD CONSTRAINT `demo_stock_lots_pr_line_id_fkey` FOREIGN KEY (`pr_line_id`) REFERENCES `purchase_request_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `demo_bookings` ADD CONSTRAINT `demo_bookings_lot_id_fkey` FOREIGN KEY (`lot_id`) REFERENCES `demo_stock_lots`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `demo_bookings` ADD CONSTRAINT `demo_bookings_mrs_line_id_fkey` FOREIGN KEY (`mrs_line_id`) REFERENCES `mrs_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_requests` ADD CONSTRAINT `purchase_requests_mrs_id_fkey` FOREIGN KEY (`mrs_id`) REFERENCES `material_requisitions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_pr_id_fkey` FOREIGN KEY (`pr_id`) REFERENCES `purchase_requests`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_mrs_line_id_fkey` FOREIGN KEY (`mrs_line_id`) REFERENCES `mrs_lines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `purchase_request_lines` ADD CONSTRAINT `purchase_request_lines_material_id_fkey` FOREIGN KEY (`material_id`) REFERENCES `materials`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

