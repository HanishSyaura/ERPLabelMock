-- What the artwork says about the label (user request 2026-12-23): material code or
-- specification, number of colours and measurement. Empty on revisions made before.
ALTER TABLE `bom_artwork_revisions`
  ADD COLUMN `material_spec` VARCHAR(200) NULL,
  ADD COLUMN `colour_count` INTEGER NULL,
  ADD COLUMN `label_height_mm` DECIMAL(10, 3) NULL,
  ADD COLUMN `label_width_mm` DECIMAL(10, 3) NULL;
