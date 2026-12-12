CREATE TABLE `cashier_balance` (
	`id` int NOT NULL,
	`balance` bigint,
	`read_at` timestamp,
	`source` enum('operation','scheduled','manual'),
	`dirty` boolean NOT NULL DEFAULT false,
	`requested_at` timestamp,
	`panel_seen_at` timestamp,
	`attempt_at` timestamp,
	`error` varchar(80),
	CONSTRAINT `cashier_balance_id` PRIMARY KEY(`id`)
);
--> statement-breakpoint
INSERT INTO `cashier_balance` (`id`) VALUES (1);
