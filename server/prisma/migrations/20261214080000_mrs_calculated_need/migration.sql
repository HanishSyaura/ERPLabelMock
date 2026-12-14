-- AlterTable
ALTER TABLE `mrs_lines` ADD COLUMN `calc_net_qty` DECIMAL(18, 4) NULL,
    ADD COLUMN `calc_running_qty` DECIMAL(18, 4) NULL,
    ADD COLUMN `calc_setup_qty` DECIMAL(18, 4) NULL;
