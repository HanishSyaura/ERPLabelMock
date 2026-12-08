-- CreateTable
CREATE TABLE `queue_interruptions` (
    `id` CHAR(36) NOT NULL,
    `run_id` CHAR(36) NOT NULL,
    `action` ENUM('PAUSE', 'MOVE') NOT NULL,
    `status` ENUM('REQUESTED', 'WAITING', 'RESUMED', 'CLOSED', 'CANCELLED') NOT NULL DEFAULT 'REQUESTED',
    `machine_id` CHAR(36) NOT NULL,
    `resume_machine_id` CHAR(36) NOT NULL,
    `session_id` CHAR(36) NOT NULL,
    `wo_process_id` CHAR(36) NOT NULL,
    `urgent_wo_process_id` CHAR(36) NOT NULL,
    `reason` VARCHAR(500) NULL,
    `move_approved` BOOLEAN NOT NULL DEFAULT false,
    `requested_at` DATETIME(3) NOT NULL,
    `requested_by` CHAR(36) NOT NULL,
    `stopped_at` DATETIME(3) NULL,
    `resumed_at` DATETIME(3) NULL,
    `closed_at` DATETIME(3) NULL,

    INDEX `queue_interruptions_status_machine_id_idx`(`status`, `machine_id`),
    INDEX `queue_interruptions_run_id_idx`(`run_id`),
    INDEX `queue_interruptions_machine_id_idx`(`machine_id`),
    INDEX `queue_interruptions_resume_machine_id_idx`(`resume_machine_id`),
    INDEX `queue_interruptions_session_id_idx`(`session_id`),
    INDEX `queue_interruptions_wo_process_id_idx`(`wo_process_id`),
    INDEX `queue_interruptions_urgent_wo_process_id_idx`(`urgent_wo_process_id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `queue_interruptions`
    ADD CONSTRAINT `queue_interruptions_run_id_fkey` FOREIGN KEY (`run_id`) REFERENCES `schedule_runs`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `queue_interruptions_machine_id_fkey` FOREIGN KEY (`machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `queue_interruptions_resume_machine_id_fkey` FOREIGN KEY (`resume_machine_id`) REFERENCES `machines`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `queue_interruptions_session_id_fkey` FOREIGN KEY (`session_id`) REFERENCES `production_sessions`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `queue_interruptions_wo_process_id_fkey` FOREIGN KEY (`wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT `queue_interruptions_urgent_wo_process_id_fkey` FOREIGN KEY (`urgent_wo_process_id`) REFERENCES `work_order_processes`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
