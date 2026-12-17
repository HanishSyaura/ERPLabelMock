-- References keyed in from Sales, Purchase and the WMS (no integration).
ALTER TABLE `production_job_orders`
  ADD COLUMN `sales_order_ref` VARCHAR(60) NULL,
  ADD COLUMN `customer_po_ref` VARCHAR(60) NULL,
  ADD COLUMN `wms_receipt_ref` VARCHAR(60) NULL;
ALTER TABLE `qc_inspections` ADD COLUMN `purchase_order_ref` VARCHAR(60) NULL;
ALTER TABLE `material_transactions` ADD COLUMN `wms_ref` VARCHAR(60) NULL;

-- Reconciliation: optional warning % of unaccounted quantity per process.
ALTER TABLE `processes` ADD COLUMN `unaccounted_warn_pct` DECIMAL(5, 2) NULL;

-- Process parameters recorded during the run (template type PARAMETERS on the process).
ALTER TABLE `inspection_templates` MODIFY `type` ENUM('IQC', 'OQC', 'IPQC', 'SETUP', 'PARAMETERS') NOT NULL;
ALTER TABLE `processes` ADD COLUMN `parameter_template_id` CHAR(36) NULL;
ALTER TABLE `processes` ADD CONSTRAINT `processes_parameter_template_id_fkey` FOREIGN KEY (`parameter_template_id`) REFERENCES `inspection_templates`(`id`) ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE `setup_records` ADD COLUMN `kind` ENUM('SETUP', 'PARAMETERS') NOT NULL DEFAULT 'SETUP';
