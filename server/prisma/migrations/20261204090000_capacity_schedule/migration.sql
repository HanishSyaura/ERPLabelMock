-- CreateTable
CREATE TABLE `machine_process_rates` (
    `machine_id` CHAR(36) NOT NULL,
    `process_id` CHAR(36) NOT NULL,
    `rate` DECIMAL(18, 4) NOT NULL,
    `rate_uom` VARCHAR(10) NOT NULL,
    `rate_per` ENUM('MINUTE', 'HOUR') NOT NULL,
    `setup_minutes` INTEGER NOT NULL DEFAULT 0,
    `efficiency_pct` INTEGER NOT NULL DEFAULT 100,
    `updated_at` DATETIME(3) NOT NULL,
    `updated_by` CHAR(36) NULL,

    INDEX `machine_process_rates_process_id_idx`(`process_id`),
    PRIMARY KEY (`machine_id`, `process_id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `shifts` (
    `id` CHAR(36) NOT NULL,
    `code` VARCHAR(30) NOT NULL,
    `name` VARCHAR(80) NOT NULL,
    `start_time` VARCHAR(5) NOT NULL,
    `end_time` VARCHAR(5) NOT NULL,
    `break_minutes` INTEGER NOT NULL DEFAULT 0,
    `weekdays` JSON NOT NULL,
    `status` ENUM('ACTIVE', 'INACTIVE') NOT NULL DEFAULT 'ACTIVE',
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `shifts_code_key`(`code`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `plant_calendar_days` (
    `id` CHAR(36) NOT NULL,
    `day` DATE NOT NULL,
    `kind` ENUM('CLOSED', 'WORKING') NOT NULL,
    `shift_ids` JSON NULL,
    `note` VARCHAR(255) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updated_at` DATETIME(3) NOT NULL,
    `created_by` CHAR(36) NULL,
    `updated_by` CHAR(36) NULL,

    UNIQUE INDEX `plant_calendar_days_day_key`(`day`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_runs` (
    `id` CHAR(36) NOT NULL,
    `run_no` VARCHAR(30) NOT NULL,
    `kind` ENUM('AUTO', 'URGENT_INSERT') NOT NULL,
    `status` ENUM('DRAFT', 'APPLIED', 'SUPERSEDED', 'DISCARDED') NOT NULL DEFAULT 'DRAFT',
    `from_at` DATETIME(3) NOT NULL,
    `horizon_end` DATETIME(3) NOT NULL,
    `frozen_until` DATETIME(3) NOT NULL,
    `urgent_work_order_id` CHAR(36) NULL,
    `reason` VARCHAR(500) NULL,
    `summary` JSON NOT NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `created_by` CHAR(36) NOT NULL,
    `decided_at` DATETIME(3) NULL,
    `decided_by` CHAR(36) NULL,

    UNIQUE INDEX `schedule_runs_run_no_key`(`run_no`),
    INDEX `schedule_runs_status_created_at_idx`(`status`, `created_at`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `schedule_operations` (
    `id` CHAR(36) NOT NULL,
    `run_id` CHAR(36) NOT NULL,
    `work_order_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `machine_id` CHAR(36) NOT NULL,
    `seq` INTEGER NOT NULL,
    `planned_start` DATETIME(3) NOT NULL,
    `planned_end` DATETIME(3) NOT NULL,
    `setup_minutes` INTEGER NOT NULL,
    `run_minutes` INTEGER NOT NULL,
    `qty` DECIMAL(18, 4) NOT NULL,
    `uom` VARCHAR(10) NOT NULL,
    `frozen` BOOLEAN NOT NULL DEFAULT false,

    INDEX `schedule_operations_run_id_machine_id_seq_idx`(`run_id`, `machine_id`, `seq`),
    INDEX `schedule_operations_wo_process_id_idx`(`wo_process_id`),
    UNIQUE INDEX `schedule_operations_run_id_wo_process_id_key`(`run_id`, `wo_process_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `machine_process_rates` ADD CONSTRAINT `machine_process_rates_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `machine_process_rates` ADD CONSTRAINT `machine_process_rates_process_id_fkey` FOREIGN KEY (`process_id`) REFERENCES `processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_operations` ADD CONSTRAINT `schedule_operations_run_id_fkey` FOREIGN KEY (`run_id`) REFERENCES `schedule_runs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_operations` ADD CONSTRAINT `schedule_operations_work_order_id_fkey` FOREIGN KEY (`work_order_id`) REFERENCES `work_orders`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_operations` ADD CONSTRAINT `schedule_operations_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `schedule_operations` ADD CONSTRAINT `schedule_operations_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;


-- Schedule operations belong to one immutable run (only the run status changes).
CREATE TRIGGER schedule_operations_no_update BEFORE UPDATE ON schedule_operations
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'schedule_operations is append-only';

CREATE TRIGGER schedule_operations_no_delete BEFORE DELETE ON schedule_operations
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'schedule_operations is append-only';
