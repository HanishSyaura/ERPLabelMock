-- Product Master (user request 2026-12-23): the Material Code of a finished good, the code the
-- WMS tracks it by. Every other item already has its Material Code in `code`.
ALTER TABLE `materials` ADD COLUMN `material_code` VARCHAR(40) NULL;
CREATE UNIQUE INDEX `materials_material_code_key` ON `materials`(`material_code`);
