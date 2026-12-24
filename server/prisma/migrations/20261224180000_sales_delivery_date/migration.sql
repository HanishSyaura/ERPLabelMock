-- The delivery date of a sales order line comes from production, unless the customer is urgent.
ALTER TABLE `sales_order_lines` ADD COLUMN `suggested_date` DATE NULL,
    ADD COLUMN `urgent` BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN `urgent_reason` VARCHAR(500) NULL;
