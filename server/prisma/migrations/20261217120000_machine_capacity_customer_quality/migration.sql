-- Machine capacity (Check In warns when a job does not fit) and customer quality requirements.
ALTER TABLE `machines` ADD COLUMN `max_web_width_mm` INTEGER NULL,
    ADD COLUMN `colour_stations` INTEGER NULL,
    ADD COLUMN `min_repeat_mm` DECIMAL(10, 3) NULL,
    ADD COLUMN `max_repeat_mm` DECIMAL(10, 3) NULL;

ALTER TABLE `customers` ADD COLUMN `over_delivery_pct` DECIMAL(5, 2) NULL,
    ADD COLUMN `under_delivery_pct` DECIMAL(5, 2) NULL,
    ADD COLUMN `aql` VARCHAR(40) NULL,
    ADD COLUMN `coa_required` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `labels_per_roll` INTEGER NULL,
    ADD COLUMN `core_mm` INTEGER NULL,
    ADD COLUMN `winding` VARCHAR(20) NULL,
    ADD COLUMN `max_splices_per_roll` INTEGER NULL;
