-- An artwork can name several materials (user request 2026-12-23): one per line.
ALTER TABLE `bom_artwork_revisions` MODIFY COLUMN `material_spec` VARCHAR(2100) NULL;
