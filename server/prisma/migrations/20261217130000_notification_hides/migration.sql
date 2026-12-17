-- Notifications a user put away (dismissed until they change, or snoozed).
CREATE TABLE `notification_hides` (
    `user_id` CHAR(36) NOT NULL,
    `key` VARCHAR(255) NOT NULL,
    `until` DATETIME(3) NULL,
    `created_at` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (`user_id`, `key`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
