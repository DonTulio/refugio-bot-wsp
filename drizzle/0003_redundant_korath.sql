CREATE TABLE `transfer_settings` (
	`id` int NOT NULL,
	`instructions` text NOT NULL,
	`updated_at` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `transfer_settings_id` PRIMARY KEY(`id`)
);
