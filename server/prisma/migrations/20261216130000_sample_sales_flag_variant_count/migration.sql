-- Customer lets sales confirm samples; colour variants planned on a sample round.
ALTER TABLE `sample_rounds` ADD COLUMN `planned_variants` INTEGER NULL;

ALTER TABLE `customers` ADD COLUMN `sales_may_approve_sample` BOOLEAN NOT NULL DEFAULT false;
