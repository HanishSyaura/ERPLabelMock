-- Rolls put on hold by a failed OQC lot (released by the QC decision only).
ALTER TABLE `production_rolls` ADD COLUMN `held_by_inspection_id` CHAR(36) NULL;
CREATE INDEX `production_rolls_held_by_inspection_id_idx` ON `production_rolls`(`held_by_inspection_id`);

