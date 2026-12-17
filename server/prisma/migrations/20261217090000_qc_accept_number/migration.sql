-- IQC / OQC accept number (template, frozen on each inspection at Check In)
ALTER TABLE `inspection_templates` ADD COLUMN `accept_reject_qty` DECIMAL(18, 4) NULL;

ALTER TABLE `qc_inspections` ADD COLUMN `accept_reject_qty` DECIMAL(18, 4) NULL;
