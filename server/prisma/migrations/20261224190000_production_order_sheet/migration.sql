-- Production Order sheet (user request 2026-12-24): entries of the customer's form that had no place yet.
ALTER TABLE `production_job_orders`
  ADD COLUMN `so_item_remark` VARCHAR(500) NULL,
  ADD COLUMN `order_type` VARCHAR(30) NULL;
ALTER TABLE `customers` ADD COLUMN `area` VARCHAR(60) NULL;
