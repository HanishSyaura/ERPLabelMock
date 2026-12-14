-- Label templates for every printed label: shipping (cartons), machine and Job Order.
ALTER TABLE `label_templates` ADD COLUMN `is_default` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `options` JSON NULL,
    ADD COLUMN `type` ENUM('SHIPPING', 'MACHINE', 'JOB_ORDER') NOT NULL DEFAULT 'SHIPPING',
    MODIFY `barcode` ENUM('CODE128', 'QR', 'NONE') NOT NULL DEFAULT 'CODE128';

CREATE INDEX `label_templates_type_status_idx` ON `label_templates`(`type`, `status`);

-- The first active shipping template becomes the default one.
UPDATE `label_templates` SET `is_default` = true WHERE `type` = 'SHIPPING' AND `status` = 'ACTIVE' ORDER BY `code` LIMIT 1;

-- Machine and Job Order labels printed a fixed layout before; they get a default template like it.
INSERT INTO `label_templates` (`id`, `code`, `name`, `width_mm`, `height_mm`, `type`, `fields`, `barcode`, `barcode_field`, `is_default`, `status`, `created_at`, `updated_at`)
SELECT UUID(), 'MC-STD', 'Machine label 100 × 50', 100, 50, 'MACHINE', JSON_ARRAY('machineCode', 'machineName', 'category'), 'QR', 'machineCode', true, 'ACTIVE', NOW(3), NOW(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `label_templates` WHERE `code` = 'MC-STD');
INSERT INTO `label_templates` (`id`, `code`, `name`, `width_mm`, `height_mm`, `type`, `fields`, `barcode`, `barcode_field`, `is_default`, `status`, `created_at`, `updated_at`)
SELECT UUID(), 'JO-STD', 'Job Order label 100 × 75', 100, 75, 'JOB_ORDER', JSON_ARRAY('woNo', 'labelDescription', 'qty', 'plannedDate', 'customerRef', 'fatherCode', 'route'), 'QR', 'woNo', true, 'ACTIVE', NOW(3), NOW(3)
FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `label_templates` WHERE `code` = 'JO-STD');
