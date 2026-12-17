-- Photo evidence of quality findings (append-only).
CREATE TABLE `quality_photos` (
  `id` CHAR(36) NOT NULL,
  `file_id` CHAR(36) NOT NULL,
  `inspection_id` CHAR(36) NULL,
  `process_inspection_id` CHAR(36) NULL,
  `ncr_id` CHAR(36) NULL,
  `note` VARCHAR(300) NULL,
  `created_at` DATETIME(3) NOT NULL,
  `created_by` CHAR(36) NOT NULL,
  INDEX `quality_photos_inspection_id_idx`(`inspection_id`),
  INDEX `quality_photos_process_inspection_id_idx`(`process_inspection_id`),
  INDEX `quality_photos_ncr_id_idx`(`ncr_id`),
  PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
ALTER TABLE `quality_photos` ADD CONSTRAINT `quality_photos_file_id_fkey` FOREIGN KEY (`file_id`) REFERENCES `stored_files`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE TRIGGER quality_photos_no_update BEFORE UPDATE ON quality_photos
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'quality_photos is append-only';
CREATE TRIGGER quality_photos_no_delete BEFORE DELETE ON quality_photos
FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'quality_photos is append-only';
